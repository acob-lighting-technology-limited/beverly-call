import { callerNames } from '../beverly/caller-names.js'
import { phoneTail } from '../beverly/beverly-api.js'
import type { FastifyPluginAsync } from 'fastify'
import { DEFAULT_ALERT_LIMITS, alertLimitsSchema, auditQuerySchema, type AuditPage, type DataCheck, metricKeySchema, metricPeriodSchema, reportRangeSchema, type LanguageCode, type Metric, type Recording, type Report, type ReportExtras, type Timings, type WallSnapshot } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireRole } from '../auth/guards.js'
import { auditAs } from '../audit/audit-request.js'
import { staffNames } from '../beverly/staff-directory.js'
import { TZ } from '../time.js'
import { KPI_SQL, KPI_SQL_C, bucketGrid, change, metricValue, pct, toKpis, windowSql, type Days, type KpiRow } from '../analytics/windows.js'
import { isMissingColumn } from '../analytics/timings.js'
import { LINE_CLOSED } from '../telephony/carrier.js'
import { StorageUnavailable } from '../storage/recording-storage.js'
import { recordingStorage } from '../storage/index.js'

const SL_SECONDS = 20   // service level: answered within this many seconds
/**
 * A call still going on. An open record alone is not enough: a browser call stays open until the agent wraps it up, and
 * one whose end was never reported would otherwise be counted, and shown as a waiting caller, for ever.
 */
const LIVE = `c.ended_at is null and c.started_at > now() - interval '3 hours'
  and not exists (select 1 from call_centre.call_notes n where n.call_id = c.id and n.author_crm_id = 'system' and n.body = $1)`

/** Read-only monitoring, review, metrics and audit endpoints for supervisors and admins. */
export const monitorRoutes = ({ env, pool, fetchImpl, storage }: AppDeps): FastifyPluginAsync => async (app) => {
  const lead = requireRole('supervisor', 'admin')

  app.get('/wall', { preHandler: lead }, async (req): Promise<WallSnapshot> => {
    const names = await staffNames(env, req.session!.beverlyToken, fetchImpl, pool)
    const [calls, cb, cases, today, hourly, limitsRow] = await Promise.all([
      pool.query<{ id: string; agent_crm_id: string | null; caller_number: string; secs: string }>(
        `select c.id, c.agent_crm_id, c.caller_number, extract(epoch from now() - c.started_at)::int as secs
         from call_centre.calls c where ${LIVE} order by c.started_at limit 100`, [LINE_CLOSED]),
      pool.query<{ n: string }>(`select count(*) n from call_centre.callbacks where status in ('pending','assigned')`),
      pool.query<{ open: string; overdue: string }>(
        `select count(*) filter (where status in ('OPEN','INVESTIGATING')) open,
                count(*) filter (where status in ('OPEN','INVESTIGATING') and sla_due_at < now()) overdue from call_centre.tickets`),
      pool.query<{ total: string; abandoned: string; sl: string }>(
        `select count(*) total,
                count(*) filter (where answered_at is null and ended_at is not null) abandoned,
                count(*) filter (where answered_at is not null and answered_at - started_at <= ($1 || ' seconds')::interval) sl
         from call_centre.calls where direction = 'inbound' and started_at >= (date_trunc('day', now() at time zone '${TZ}') at time zone '${TZ}')`, [SL_SECONDS]),
      pool.query<{ h: number; n: string }>(`select extract(hour from started_at at time zone '${TZ}')::int h, count(*) n from call_centre.calls where started_at >= (date_trunc('day', now() at time zone '${TZ}') at time zone '${TZ}') group by 1`),
      pool.query<{ value: unknown }>(`select value from call_centre.settings where key = 'alert_limits'`),
    ])
    const limits = alertLimitsSchema.safeParse(limitsRow.rows[0]?.value).data ?? DEFAULT_ALERT_LIMITS
    const callers = await callerNames(env, pool, calls.rows.map((r) => r.caller_number))
    const total = Number(today.rows[0]?.total ?? 0)
    const abandonedPct = total ? Math.round((Number(today.rows[0]?.abandoned ?? 0) / total) * 1000) / 10 : 0
    const serviceLevelPct = total ? Math.round((Number(today.rows[0]?.sl ?? 0) / total) * 100) : 100
    // Only someone ringing in can be waiting for us.
    const waits = await pool.query<{ w: number | null }>(`select max(extract(epoch from now() - c.started_at))::int w from call_centre.calls c where c.direction = 'inbound' and c.answered_at is null and ${LIVE}`, [LINE_CLOSED])
    const longestWaitSeconds = waits.rows[0]?.w ?? 0
    const overdue = Number(cases.rows[0]?.overdue ?? 0)
    const alerts: string[] = []
    if (longestWaitSeconds > limits.longestWaitSeconds) alerts.push(`A caller has waited ${longestWaitSeconds}s (limit ${limits.longestWaitSeconds}s)`)
    if (abandonedPct > limits.abandonRatePct) alerts.push(`Abandon rate ${abandonedPct}% is above ${limits.abandonRatePct}%`)
    if (overdue) alerts.push(`${overdue} case${overdue > 1 ? 's' : ''} past SLA`)
    const hours = Array<number>(24).fill(0)
    for (const h of hourly.rows) hours[h.h] = Number(h.n)
    return {
      activeCalls: calls.rows.length, waitingCallbacks: Number(cb.rows[0]?.n ?? 0), openCases: Number(cases.rows[0]?.open ?? 0), overdueCases: overdue,
      longestWaitSeconds, abandonedPct, serviceLevelPct, hourly: hours, alerts,
      calls: calls.rows.map((r) => ({ id: r.id, agentId: r.agent_crm_id ?? '', agentName: r.agent_crm_id ? names.get(r.agent_crm_id) ?? r.agent_crm_id : 'Unassigned', caller: r.caller_number, callerName: callers.get(phoneTail(r.caller_number))?.name ?? null, seconds: Number(r.secs) })),
    }
  })

  app.get('/recordings', { preHandler: lead }, async (req): Promise<Recording[]> => {
    const r = await pool.query<{ id: string; started_at: Date; caller_number: string; agent_crm_id: string | null; duration_seconds: number; expires_at: Date | null; legal_hold: boolean; saved: boolean; voicemail: boolean }>(
      `select r.id, c.started_at, c.caller_number, c.agent_crm_id, r.duration_seconds, case when r.expires_at = 'infinity' then null else r.expires_at end as expires_at, r.legal_hold, r.ingested_at is not null as saved, coalesce(c.disposition = 'voicemail', false) as voicemail
       from call_centre.recordings r join call_centre.calls c on c.id = r.call_id
       where r.deleted_at is null order by c.started_at desc limit 200`)
    await auditAs(pool, req, 'recording.list', 'recording', 'list')
    const names = await staffNames(env, req.session!.beverlyToken, fetchImpl, pool)
    const callers = await callerNames(env, pool, r.rows.map((x) => x.caller_number))
    return r.rows.map((x) => ({ id: x.id, date: x.started_at.toISOString(), callerName: callers.get(phoneTail(x.caller_number))?.name ?? null, caller: x.caller_number, agentId: x.agent_crm_id ?? 'Unassigned', agentName: x.agent_crm_id ? names.get(x.agent_crm_id) ?? null : null, seconds: x.duration_seconds, expiresAt: x.expires_at ? x.expires_at.toISOString() : null, legalHold: x.legal_hold, saved: x.saved, voicemail: x.voicemail }))
  })

  /** Hold a recording for legal review (exempt from purge) or release the hold. */
  app.post<{ Params: { id: string }; Body: { hold?: boolean } }>('/recordings/:id/hold', { preHandler: lead }, async (req, reply) => {
    const hold = (req.body as { hold?: unknown } | null)?.hold
    if (typeof hold !== 'boolean') return reply.code(400).send({ error: 'hold must be true or false' })
    const r = await pool.query('update call_centre.recordings set legal_hold = $2 where id = $1 and deleted_at is null returning id', [req.params.id, hold])
    if (!r.rowCount) return reply.code(404).send({ error: 'Recording not found' })
    await auditAs(pool, req, hold ? 'recording.hold' : 'recording.release', 'recording', req.params.id)
    return reply.code(204).send()
  })

  /** Short-lived signed URL. Every playback is audited; the file never passes through this API. */
  app.get<{ Params: { id: string } }>('/recordings/:id/url', { preHandler: lead }, async (req, reply) => {
    const r = await pool.query<{ storage_bucket: string; storage_key: string; ingested_at: Date | null }>(
      'select storage_bucket, storage_key, ingested_at from call_centre.recordings where id = $1 and deleted_at is null', [req.params.id])
    const rec = r.rows[0]
    if (!rec) return reply.code(404).send({ error: 'Recording not found' })
    if (!rec.ingested_at) return reply.code(409).send({ error: 'This recording is still being saved' })
    try {
      const url = await (storage ?? recordingStorage(env)).signedUrl(rec.storage_bucket, rec.storage_key, 300)
      await auditAs(pool, req, 'recording.play', 'recording', req.params.id)
      return { url }
    } catch (e) {
      if (e instanceof StorageUnavailable) return reply.code(503).send({ error: 'Playback is unavailable' })
      throw e
    }
  })

  app.get<{ Querystring: { range?: string } }>('/reports', { preHandler: lead }, async (req, reply): Promise<Report | void> => {
    const range = reportRangeSchema.safeParse(req.query.range ?? '1')
    if (!range.success) return reply.code(400).send({ error: 'range must be 1, 7 or 30' })
    const days = Number(range.data) as Days
    const w = windowSql(days)
    const unit = days === 1 ? 'hour' : 'day'
    const label = days === 1 ? 'HH24' : 'Dy DD'
    const [tot, buckets, issues] = await Promise.all([
      pool.query<KpiRow>(`select ${KPI_SQL} from call_centre.calls where started_at >= ${w.from} and started_at < ${w.to}`),
      // Every hour of today so far, or every day of the window, zero-filled: a quiet hour is a bar of 0, not a missing bar.
      pool.query<{ label: string; n: string }>(
        `select to_char(b.bucket, '${label}') label, count(c.id) n
         from ${bucketGrid(days, unit)}
         left join call_centre.calls c on date_trunc('${unit}', c.started_at at time zone '${TZ}') = b.bucket and c.started_at >= ${w.from} and c.started_at < ${w.to}
         group by b.bucket order by b.bucket`),
      pool.query<{ category: string; n: string }>(
        `select category, count(*) n from call_centre.tickets where created_at >= ${w.from} and created_at < ${w.to}
         group by category order by n desc limit 5`),
    ])
    const k = toKpis(tot.rows[0])
    return {
      calls: k.total, avgHandleSeconds: k.handleSeconds,
      firstCallResolvedPct: pct(k.resolved, k.answered) ?? 0,
      buckets: buckets.rows.map((x) => ({ label: x.label, calls: Number(x.n) })),
      topIssues: issues.rows.map((i) => ({ issue: i.category.replaceAll('_', ' '), count: Number(i.n) })),
    }
  })

  /** How long incoming callers spent in the menu, on hold and ringing. */
  app.get<{ Querystring: { range?: string } }>('/reports/timings', { preHandler: lead }, async (req, reply): Promise<Timings | void> => {
    const range = reportRangeSchema.safeParse(req.query.range ?? '7')
    if (!range.success) return reply.code(400).send({ error: 'range must be 1, 7 or 30' })
    const w = windowSql(Number(range.data) as Days)
    const stage = (from: string, to: string): string => `count(${to} - ${from}) ${to}_n, round(avg(extract(epoch from ${to} - ${from}))) ${to}_avg`
    try {
      const r = await pool.query<Record<string, string | null>>(
        `select ${stage('started_at', 'menu_done_at')}, ${stage('queued_at', 'queue_left_at')}, ${stage('rang_at', 'connected_at')},
                count(queue_left_at) filter (where agent_crm_id is null) no_agent
         from call_centre.calls where direction = 'inbound' and started_at >= ${w.from} and started_at < ${w.to}`)
      const x = r.rows[0]!
      const of = (k: string) => ({ calls: Number(x[`${k}_n`] ?? 0), avgSeconds: x[`${k}_avg`] === null ? null : Number(x[`${k}_avg`]) })
      return { available: true, menu: of('menu_done_at'), hold: of('queue_left_at'), ringing: of('connected_at'), leftHoldWithoutAgent: Number(x.no_agent ?? 0) }
    } catch (e) {
      if (!isMissingColumn(e)) throw e
      const none = { calls: 0, avgSeconds: null }
      return { available: false, menu: none, hold: none, ringing: none, leftHoldWithoutAgent: 0 }
    }
  })

  /** Busy-hours heatmap, 7-day forecast, leaderboard, cost per call, service level and language mix. */
  app.get<{ Querystring: { range?: string } }>('/reports/extras', { preHandler: lead }, async (req, reply): Promise<ReportExtras | void> => {
    const range = reportRangeSchema.safeParse(req.query.range ?? '7')
    if (!range.success) return reply.code(400).send({ error: 'range must be 1, 7 or 30' })
    const days = Number(range.data) as Days
    const w = windowSql(days)
    const names = await staffNames(env, req.session!.beverlyToken, fetchImpl, pool)
    const [heat, kpi, board, langs] = await Promise.all([
      pool.query<{ dow: number; h: number; n: string }>(
        `select extract(isodow from started_at at time zone '${TZ}')::int dow, extract(hour from started_at at time zone '${TZ}')::int h, count(*) n from call_centre.calls
         where started_at > now() - interval '28 days' group by 1, 2`),
      pool.query<KpiRow>(`select ${KPI_SQL} from call_centre.calls where started_at >= ${w.from} and started_at < ${w.to}`),
      pool.query<{ agent: string; n: string; rating: string | null }>(
        `select agent_crm_id agent, count(*) n, avg(rating) rating from call_centre.calls
         where agent_crm_id is not null and started_at >= ${w.from} and started_at < ${w.to} group by 1 order by n desc limit 10`),
      pool.query<{ language: LanguageCode; n: string }>(
        `select language, count(*) n from call_centre.calls where started_at >= ${w.from} and started_at < ${w.to} group by 1 order by n desc`),
    ])
    const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
    for (const x of heat.rows) heatmap[x.dow - 1]![x.h] = Number(x.n)
    // Forecast: the average of the same weekday over the last four weeks, with weekdays taken in Lagos, not the server's own zone.
    const dayTotals = heatmap.map((row) => Math.round(row.reduce((a, b) => a + b, 0) / 4))
    const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    const todayIdx = WEEKDAYS.indexOf(new Date().toLocaleDateString('en-GB', { timeZone: TZ, weekday: 'short' }))
    const forecast = Array.from({ length: 7 }, (_, i) => { const idx = (todayIdx + i + 1) % 7; return { day: WEEKDAYS[idx]!, calls: dayTotals[idx] ?? 0 } })
    const k = toKpis(kpi.rows[0])
    return {
      heatmap, forecast,
      leaderboard: board.rows.map((b) => ({ agentId: b.agent, name: names.get(b.agent) ?? b.agent, calls: Number(b.n), avgRating: b.rating === null ? null : Math.round(Number(b.rating) * 10) / 10 })),
      avgCostNgn: k.cost === null ? null : Math.round(k.cost * 100) / 100,
      serviceLevelPct: pct(k.inSl, k.inbound) ?? 100,
      abandonedPct: pct(k.abandoned, k.inbound, 1) ?? 0,
      languages: langs.rows.map((l) => ({ language: l.language, count: Number(l.n) })),
    }
  })

  /**
   * Trend for one KPI tile. 24h is today so far, hour by hour; 7d and 30d are that many Lagos days, today included.
   * "current" is the value for the whole window and deltaPct is that window against the one before it, same elapsed length.
   */
  app.get<{ Params: { key: string }; Querystring: { period?: string } }>('/metrics/:key', { preHandler: lead }, async (req, reply): Promise<Metric | void> => {
    const key = metricKeySchema.safeParse(req.params.key)
    const period = metricPeriodSchema.safeParse(req.query.period ?? '24h')
    if (!key.success || !period.success) return reply.code(400).send({ error: 'Unknown metric or period' })
    const P = { '24h': { unit: 'hour' as const, days: 1 as Days, fmt: 'HH24' }, '7d': { unit: 'day' as const, days: 7 as Days, fmt: 'Dy' }, '30d': { unit: 'day' as const, days: 30 as Days, fmt: 'DD Mon' } }[period.data]
    const w = windowSql(P.days)
    const grid = bucketGrid(P.days, P.unit)
    const UNITS = { calls: 'calls', handle_time: 'seconds', abandoned: '%', service_level: '%', open_cases: 'cases', overdue_cases: 'cases' } as const

    let series: { label: string; value: number }[]
    let current: number
    let deltaPct = 0
    if (key.data === 'calls' || key.data === 'handle_time' || key.data === 'abandoned' || key.data === 'service_level') {
      const k = key.data
      const [per, now, before] = await Promise.all([
        pool.query<KpiRow & { label: string }>(
          `select to_char(b.bucket, '${P.fmt}') label, ${KPI_SQL_C}
           from ${grid}
           left join call_centre.calls c on date_trunc('${P.unit}', c.started_at at time zone '${TZ}') = b.bucket and c.started_at >= ${w.from} and c.started_at < ${w.to}
           group by b.bucket order by b.bucket`),
        pool.query<KpiRow>(`select ${KPI_SQL} from call_centre.calls where started_at >= ${w.from} and started_at < ${w.to}`),
        pool.query<KpiRow>(`select ${KPI_SQL} from call_centre.calls where started_at >= ${w.prevFrom} and started_at < ${w.prevTo}`),
      ])
      series = per.rows.map((r) => ({ label: r.label, value: metricValue(k, toKpis(r)) ?? 0 }))
      const cur = metricValue(k, toKpis(now.rows[0])); const prev = metricValue(k, toKpis(before.rows[0]))
      current = cur ?? 0
      deltaPct = cur !== null && prev !== null ? (change(cur, prev) ?? 0) : 0
    } else {
      // Case counts: current is how many are open (or overdue) right now; the series is how many of those were opened in each period.
      const open = "status in ('OPEN','INVESTIGATING')"
      const cond = key.data === 'open_cases' ? open : `${open} and sla_due_at < now()`
      const [per, live] = await Promise.all([
        pool.query<{ label: string; v: string }>(
          `select to_char(b.bucket, '${P.fmt}') label, count(t.id) v from ${grid}
           left join call_centre.tickets t on date_trunc('${P.unit}', t.created_at at time zone '${TZ}') = b.bucket and t.created_at >= ${w.from} and ${cond.replaceAll(/\b(status|sla_due_at)\b/g, 't.$1')}
           group by b.bucket order by b.bucket`),
        pool.query<{ v: string }>(`select count(*) v from call_centre.tickets where ${cond}`),
      ])
      series = per.rows.map((x) => ({ label: x.label, value: Number(x.v) }))
      current = Number(live.rows[0]?.v ?? 0)
    }
    const vals = series.map((s) => s.value)
    return {
      key: key.data, period: period.data, unit: UNITS[key.data], current, low: Math.min(...vals), high: Math.max(...vals),
      avg: Math.round((vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length)) * 10) / 10, deltaPct, series,
    }
  })

  /**
   * The footing under every number: the zone and start of "today", and a count of call records that would make a figure wrong
   * (unfinished for hours, ending before they start, dated in the future). An empty list means the numbers can be trusted.
   */
  app.get('/reports/check', { preHandler: lead }, async (): Promise<DataCheck> => {
    const w = windowSql(1)
    const r = await pool.query<{ ts: string; start: string; latest: Date | null; stale: string; backwards: string; future: string; noanswer: string }>(
      `select to_char(now() at time zone '${TZ}', 'YYYY-MM-DD"T"HH24:MI:SS') ts, to_char(${w.from} at time zone '${TZ}', 'YYYY-MM-DD"T"HH24:MI:SS') start,
              (select max(started_at) from call_centre.calls) latest,
              (select count(*) from call_centre.calls where ended_at is null and started_at < now() - interval '3 hours') stale,
              (select count(*) from call_centre.calls where (ended_at is not null and ended_at < started_at) or (answered_at is not null and answered_at < started_at)) backwards,
              (select count(*) from call_centre.calls where started_at > now() + interval '5 minutes') future,
              (select count(*) from call_centre.calls where answered_at is not null and agent_crm_id is null and direction = 'inbound' and started_at >= ${w.from}) noanswer`)
    const x = r.rows[0]!
    const issues = [
      { id: 'unfinished', label: 'Calls still open after 3 hours (left out of handle time)', count: Number(x.stale) },
      { id: 'backwards', label: 'Calls that end or are answered before they start', count: Number(x.backwards) },
      { id: 'future', label: 'Calls dated in the future', count: Number(x.future) },
      { id: 'unassigned', label: 'Answered calls today with no agent recorded', count: Number(x.noanswer) },
    ].filter((i) => i.count > 0)
    return { timezone: TZ, now: x.ts, periodStart: x.start, latestCallAt: x.latest ? x.latest.toISOString() : null, issues }
  })

  /** One page of the audit log, newest first, with an optional text filter. Offsets are validated integers; the filter is a bound parameter. */
  app.get('/audit', { preHandler: requireRole('admin') }, async (req, reply): Promise<AuditPage | void> => {
    const parsed = auditQuerySchema.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid paging or filter' })
    const { page, pageSize, q } = parsed.data
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null
    const where = like ? 'where action ilike $1 or entity ilike $1 or actor_role ilike $1 or entity_id ilike $1' : ''
    const filterArgs = like ? [like] : []
    const [count, rows] = await Promise.all([
      pool.query<{ n: string }>(`select count(*) n from call_centre.audit_log ${where}`, filterArgs),
      pool.query<{ seq: string; created_at: Date; actor_role: string; action: string; entity: string; entity_id: string }>(
        `select seq, created_at, actor_role, action, entity, entity_id from call_centre.audit_log ${where} order by seq desc limit $${filterArgs.length + 1} offset $${filterArgs.length + 2}`,
        [...filterArgs, pageSize, (page - 1) * pageSize]),
    ])
    return {
      total: Number(count.rows[0]?.n ?? 0), page, pageSize,
      rows: rows.rows.map((x) => ({ seq: Number(x.seq), at: x.created_at.toISOString(), actorRole: x.actor_role, action: x.action, entity: x.entity, entityId: x.entity_id })),
    }
  })
}
