import type { FastifyPluginAsync } from 'fastify'
import { callLogQuerySchema, languageSchema, type CallLogDetail, type CallLogRow } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireRole } from '../auth/guards.js'
import { BeverlyError, phoneTail } from '../beverly/beverly-api.js'
import { beverlyData } from '../beverly/beverly-data.js'
import { staffNames } from '../beverly/staff-directory.js'
import { contactNames } from './contact-routes.js'

interface Row {
  id: string; started_at: Date; ended_at: Date | null; direction: 'inbound' | 'outbound'; caller_number: string; language: string
  agent_crm_id: string | null; disposition: string | null; notes: string | null; cost_ngn: string | null; rating: number | null
  customer_ref: string | null; customer_name: string | null; meter_number: string | null
  recording_id: string | null; recording_seconds: number | null; callback_status: string | null; times: string
}

const SELECT = `
  select c.id, c.started_at, c.ended_at, c.direction, c.caller_number, c.language, c.agent_crm_id, c.disposition, c.notes, c.cost_ngn, c.rating,
         c.customer_ref, c.customer_name, c.meter_number, r.id as recording_id, r.duration_seconds as recording_seconds,
         (select b.status from call_centre.callbacks b where b.call_id = c.id order by b.created_at desc limit 1) as callback_status,
         (select count(*) from call_centre.calls o where o.caller_number = c.caller_number) as times
  from call_centre.calls c
  left join lateral (select id, duration_seconds from call_centre.recordings where call_id = c.id and deleted_at is null limit 1) r on true`

/** What happened to the call, in words. A wrap-up outcome wins over what the record implies. */
function outcomeOf(x: Row): string {
  if (!x.ended_at) return 'In progress'
  if (x.disposition === 'no_agent') return 'No agent free'
  if (x.disposition === 'voicemail') return 'Voicemail'
  if (x.disposition === 'missed') return 'Missed'
  if (x.disposition) return x.disposition === 'escalated' ? 'Escalated' : x.disposition
  if (!x.agent_crm_id) return 'Left at the menu'
  return 'Not wrapped up'
}

/**
 * Every call in and out. Supervisors and admins see all of them. Agents see their own, plus calls that never reached
 * anyone, so a missed caller can be rung back.
 */
export const callLogRoutes = ({ env, pool, fetchImpl }: AppDeps): FastifyPluginAsync => async (app) => {
  const staff = requireRole('agent', 'supervisor', 'admin')

  const toRow = (x: Row, names: Map<string, string>, lead: boolean): CallLogRow => ({
    id: x.id, startedAt: x.started_at.toISOString(), direction: x.direction, number: x.caller_number,
    language: languageSchema.catch('en').parse(x.language), agentName: x.agent_crm_id ? names.get(x.agent_crm_id) ?? x.agent_crm_id.slice(0, 8) : null,
    outcome: outcomeOf(x), seconds: x.ended_at ? Math.max(0, Math.round((x.ended_at.getTime() - x.started_at.getTime()) / 1000)) : null,
    customerName: x.customer_name, callsFromNumber: Number(x.times),
    // Cost and recordings are for leads, as elsewhere.
    costNgn: lead && x.cost_ngn !== null ? Number(x.cost_ngn) : null, recordingId: lead ? x.recording_id : null,
    callbackStatus: x.callback_status,
  })

  app.get('/calls/log', { preHandler: staff }, async (req, reply): Promise<CallLogRow[] | void> => {
    const query = callLogQuerySchema.safeParse(req.query)
    if (!query.success) return reply.code(400).send({ error: 'Invalid filter' })
    const me = req.session!.user, lead = me.role !== 'agent'
    const { days, q } = query.data
    const digits = q.replace(/\D/g, '').replace(/^0/, '')
    const r = await pool.query<Row>(
      `${SELECT}
       where ($1::boolean or c.agent_crm_id = $2 or c.agent_crm_id is null)
         and ($3::int = 0 or c.started_at > now() - make_interval(days => $3::int))
         and ($4 = '' or c.customer_name ilike '%' || $4 || '%' or ($5 <> '' and c.caller_number like '%' || $5 || '%'))
       order by c.started_at desc limit 500`, [lead, me.id, days, q, digits])
    const names = await staffNames(env, req.session!.beverlyToken, fetchImpl, pool)
    const saved = await contactNames(pool, r.rows.map((x) => x.caller_number))
    return r.rows.map((x) => toRow({ ...x, customer_name: x.customer_name ?? saved.get(phoneTail(x.caller_number)) ?? null }, names, lead))
  })

  app.get<{ Params: { id: string } }>('/calls/log/:id', { preHandler: staff }, async (req, reply): Promise<CallLogDetail | void> => {
    const me = req.session!.user, lead = me.role !== 'agent'
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: 'Call not found' })
    const found = await pool.query<Row>(`${SELECT} where c.id = $1 and ($2::boolean or c.agent_crm_id = $3 or c.agent_crm_id is null)`, [req.params.id, lead, me.id])
    const x = found.rows[0]
    if (!x) return reply.code(404).send({ error: 'Call not found' })

    const [history, notes, names] = await Promise.all([
      pool.query<Row>(`${SELECT} where c.caller_number = $1 and c.id <> $2 and ($3::boolean or c.agent_crm_id = $4 or c.agent_crm_id is null) order by c.started_at desc limit 20`, [x.caller_number, x.id, lead, me.id]),
      pool.query<{ author_name: string; body: string; created_at: Date }>('select author_name, body, created_at from call_centre.call_notes where call_id = $1 order by created_at', [x.id]),
      staffNames(env, req.session!.beverlyToken, fetchImpl, pool),
    ])
    let customer = x.customer_ref ? { id: x.customer_ref, name: x.customer_name ?? '', meter: x.meter_number ?? '' } : null
    if (!customer && phoneTail(x.caller_number).length >= 7) {
      try {
        const hit = (await beverlyData({ env, pool, fetchImpl }, req.session!).customers(phoneTail(x.caller_number), 5)).find((c) => phoneTail(c.phone) === phoneTail(x.caller_number))
        if (hit) customer = { id: hit.id, name: hit.name, meter: hit.meter ?? '' }
      } catch (e) { if (!(e instanceof BeverlyError)) throw e }
    }
    return {
      ...toRow({ ...x, customer_name: x.customer_name ?? (await contactNames(pool, [x.caller_number])).get(phoneTail(x.caller_number)) ?? null }, names, lead), customer, wrapNotes: x.notes, rating: x.rating,
      notes: notes.rows.map((n) => ({ author: n.author_name, body: n.body, at: n.created_at.toISOString() })),
      history: history.rows.map((h) => toRow(h, names, lead)),
    }
  })
}
