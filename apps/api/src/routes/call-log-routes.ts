import type { FastifyPluginAsync } from 'fastify'
import { callLogQuerySchema, languageSchema, type CallLogDetail, type CallLogPage, type CallLogRow } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireRole } from '../auth/guards.js'
import { BeverlyError, phoneTail } from '../beverly/beverly-api.js'
import { beverlyData } from '../beverly/beverly-data.js'
import { staffNames } from '../beverly/staff-directory.js'
import { customerByNumber } from '../beverly/by-number.js'
import { callerNames, likeText, searchDigits, tailsNamed, SQL_TAIL, type Caller } from '../beverly/caller-names.js'

interface Row {
  id: string; started_at: Date; answered_at: Date | null; ended_at: Date | null; direction: 'inbound' | 'outbound'; caller_number: string; language: string
  agent_crm_id: string | null; disposition: string | null; notes: string | null; cost_ngn: string | null; rating: number | null
  customer_ref: string | null; customer_name: string | null; meter_number: string | null
  recording_id: string | null; recording_seconds: number | null; callback_status: string | null; times: string
}

/** An incoming call nobody talked to: they hung up, found nobody free, did not get picked up, or left a message. */
const MISSED = `(c.direction = 'inbound' and c.ended_at is not null and (c.disposition in ('no_agent','voicemail','missed') or (c.disposition is null and c.agent_crm_id is null)))`
const isMissed = (x: Row): boolean => x.direction === 'inbound' && !!x.ended_at && (['no_agent', 'voicemail', 'missed'].includes(x.disposition ?? '') || (!x.disposition && !x.agent_crm_id))

/** `lead` and `me` are the parameter numbers for "is a lead" and "my id". */
const visible = (alias: string, lead: number, me: number): string => `($${lead}::boolean or ${alias}.agent_crm_id = $${me} or ${alias}.agent_crm_id is null)`

/** $1 is "is a lead", $2 my id: the count of calls with a number covers only the calls this person may see. A withheld number counts alone. */
const SELECT = `
  select c.id, c.started_at, c.answered_at, c.ended_at, c.direction, c.caller_number, c.language, c.agent_crm_id, c.disposition, c.notes, c.cost_ngn, c.rating,
         c.customer_ref, c.customer_name, c.meter_number, r.id as recording_id, r.duration_seconds as recording_seconds,
         (select b.status from call_centre.callbacks b where b.call_id = c.id order by b.created_at desc limit 1) as callback_status,
         (select count(*) from call_centre.calls o where (o.id = c.id or (length(${SQL_TAIL('c.caller_number')}) >= 7 and ${SQL_TAIL('o.caller_number')} = ${SQL_TAIL('c.caller_number')})) and ${visible('o', 1, 2)}) as times
  from call_centre.calls c
  left join lateral (select id, duration_seconds from call_centre.recordings where call_id = c.id and deleted_at is null limit 1) r on true`

/** What happened to the call, in words. A wrap-up outcome wins over what the record implies. */
function outcomeOf(x: Row): string {
  if (!x.ended_at) return 'In progress'
  if (x.disposition === 'no_agent') return 'No agent free'
  if (x.disposition === 'voicemail') return 'Voicemail'
  if (x.disposition === 'missed') return 'Missed'
  if (x.disposition) return x.disposition === 'escalated' ? 'Escalated' : x.disposition
  if (!x.agent_crm_id) return x.direction === 'outbound' ? 'Not connected' : 'Left at the menu'
  return 'Not wrapped up'
}

/**
 * How long people actually talked (or the length of a voicemail), not how long the record stayed open. The recording
 * knows it best. Without one, only an answered incoming call can be timed: an outgoing record stays open until wrap-up.
 */
function talkSeconds(x: Row): number | null {
  if (x.recording_seconds) return x.recording_seconds
  if (x.direction !== 'inbound' || !x.agent_crm_id || !x.answered_at || !x.ended_at) return null
  if (x.disposition === 'missed' || x.disposition === 'no_agent' || x.disposition === 'voicemail') return null
  return Math.max(0, Math.round((x.ended_at.getTime() - x.answered_at.getTime()) / 1000))
}

/**
 * Every call in and out. Supervisors and admins see all of them. Agents see their own, plus calls that never reached
 * anyone, so a missed caller can be rung back.
 */
export const callLogRoutes = ({ env, pool, fetchImpl }: AppDeps): FastifyPluginAsync => async (app) => {
  const staff = requireRole('agent', 'supervisor', 'admin')

  const toRow = (x: Row, staffById: Map<string, string>, callers: Map<string, Caller>, lead: boolean): CallLogRow => {
    const who = callers.get(phoneTail(x.caller_number))
    return {
      id: x.id, startedAt: x.started_at.toISOString(), direction: x.direction, number: x.caller_number,
      language: languageSchema.catch('en').parse(x.language), agentName: x.agent_crm_id ? staffById.get(x.agent_crm_id) ?? x.agent_crm_id.slice(0, 8) : null,
      outcome: outcomeOf(x), seconds: talkSeconds(x),
      // A saved contact name wins; then the customer matched on this call; then whoever the number is known to be.
      name: (who?.contactId ? who.name : x.customer_name || who?.name) || null, contactId: who?.contactId ?? null, missed: isMissed(x),
      customerName: x.customer_name, callsFromNumber: Number(x.times),
      // Cost and recordings are for leads, as elsewhere.
      costNgn: lead && x.cost_ngn !== null ? Number(x.cost_ngn) : null, recordingId: lead ? x.recording_id : null,
      callbackStatus: x.callback_status,
    }
  }

  app.get('/calls/log', { preHandler: staff }, async (req, reply): Promise<CallLogPage | void> => {
    const query = callLogQuerySchema.safeParse(req.query)
    if (!query.success) return reply.code(400).send({ error: 'Invalid filter' })
    const me = req.session!.user, lead = me.role !== 'agent'
    const { days, q, filter, number, offset, limit } = query.data
    const tail = phoneTail(number)
    if (number && tail.length < 7) return { rows: [], total: 0, calls: 0, missed: 0, numbers: 0, offset, limit }
    const named = q ? await tailsNamed(env, pool, q) : []
    const where = `where ${visible('c', 1, 2)}
         and ($3::int = 0 or c.started_at > now() - make_interval(days => $3::int))
         and ($4 = '' or c.customer_name ilike $5 or ($6 <> '' and regexp_replace(c.caller_number, '\\D', '', 'g') like '%' || $6 || '%') or ${SQL_TAIL('c.caller_number')} = any($7::text[]))
         and ($8 = '' or ${SQL_TAIL('c.caller_number')} = $8)`
    const params = [lead, me.id, days, q, `%${likeText(q)}%`, searchDigits(q), named, tail]
    const only = { all: 'true', missed: MISSED, inbound: `c.direction = 'inbound'`, outbound: `c.direction = 'outbound'` }[filter]
    const [r, counts] = await Promise.all([
      pool.query<Row>(`${SELECT} ${where} and ${only} order by c.started_at desc, c.id limit $9 offset $10`, [...params, limit, offset]),
      pool.query<{ total: string; calls: string; missed: string; numbers: string }>(
        `select count(*) filter (where ${only}) as total, count(*) as calls, count(*) filter (where ${MISSED}) as missed,
                count(distinct ${SQL_TAIL('c.caller_number')}) as numbers from call_centre.calls c ${where}`, params),
    ])
    const [staffById, callers] = await Promise.all([staffNames(env, req.session!.beverlyToken, fetchImpl, pool), callerNames(env, pool, r.rows.map((x) => x.caller_number))])
    const n = counts.rows[0]
    return {
      rows: r.rows.map((x) => toRow(x, staffById, callers, lead)),
      total: Number(n?.total ?? 0), calls: Number(n?.calls ?? 0), missed: Number(n?.missed ?? 0), numbers: Number(n?.numbers ?? 0), offset, limit,
    }
  })

  app.get<{ Params: { id: string } }>('/calls/log/:id', { preHandler: staff }, async (req, reply): Promise<CallLogDetail | void> => {
    const me = req.session!.user, lead = me.role !== 'agent'
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: 'Call not found' })
    const found = await pool.query<Row>(`${SELECT} where c.id = $3 and ${visible('c', 1, 2)}`, [lead, me.id, req.params.id])
    const x = found.rows[0]
    if (!x) return reply.code(404).send({ error: 'Call not found' })
    const tail = phoneTail(x.caller_number)

    const [history, notes, staffById, callers] = await Promise.all([
      tail.length < 7 ? Promise.resolve({ rows: [] as Row[] })
        : pool.query<Row>(`${SELECT} where ${SQL_TAIL('c.caller_number')} = $3 and c.id <> $4 and ${visible('c', 1, 2)} order by c.started_at desc limit 20`, [lead, me.id, tail, x.id]),
      pool.query<{ author_name: string; body: string; created_at: Date }>('select author_name, body, created_at from call_centre.call_notes where call_id = $1 order by created_at', [x.id]),
      staffNames(env, req.session!.beverlyToken, fetchImpl, pool),
      callerNames(env, pool, [x.caller_number]),
    ])
    let customer = x.customer_ref ? { id: x.customer_ref, name: x.customer_name ?? '', meter: x.meter_number ?? '' } : null
    if (!customer && tail.length >= 7) {
      try {
        const hit = await customerByNumber(pool, beverlyData({ env, pool, fetchImpl }, req.session!), x.caller_number)
        if (hit) customer = { id: hit.id, name: hit.name, meter: hit.meter ?? '' }
      } catch (e) { if (!(e instanceof BeverlyError)) throw e }
    }
    const row = toRow(x, staffById, callers, lead)
    return {
      ...row, name: row.name ?? (customer?.name || null), customer, wrapNotes: x.notes, rating: x.rating,
      notes: notes.rows.map((n) => ({ author: n.author_name, body: n.body, at: n.created_at.toISOString() })),
      history: history.rows.map((h) => toRow(h, staffById, callers, lead)),
    }
  })
}
