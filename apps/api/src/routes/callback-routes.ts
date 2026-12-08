import type { FastifyPluginAsync } from 'fastify'
import { createCallbackSchema, rescheduleSchema, type CallbackFull } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireCallTaker, requireRole } from '../auth/guards.js'
import { auditAs } from '../audit/audit-request.js'
import { ProviderUnavailable, toE164 } from '../telephony/provider.js'
import { phoneTail } from '../beverly/beverly-api.js'
import { contactNames } from './contact-routes.js'
import { createCarrier } from '../telephony/index.js'
import { TZ, hm, lagosDate } from '../time.js'

interface CallbackRow { callback_ref: string; phone_number: string; language: string; scheduled_for: Date; reason: string | null; attempts: number; status: string; last_outcome: string | null; note: string | null }

const LANG: Record<string, string> = { en: 'English', ha: 'Hausa', yo: 'Yoruba', ig: 'Igbo', pcm: 'Pidgin' }
const statusOf = (due: Date): CallbackFull['status'] => {
  const mins = (due.getTime() - Date.now()) / 60000
  return mins < 0 ? 'Overdue' : mins < 60 ? 'Due' : 'Later'
}
const toCallback = (r: CallbackRow): CallbackFull => ({
  id: r.callback_ref, time: hm(r.scheduled_for), name: r.phone_number, phone: r.phone_number,
  language: LANG[r.language] ?? r.language, status: statusOf(r.scheduled_for), reason: r.reason, attempts: r.attempts, scheduledFor: r.scheduled_for.toISOString(),
  lastOutcome: r.last_outcome, note: r.note,
})
const COLS = 'callback_ref, phone_number, language, scheduled_for, reason, attempts, status, last_outcome, note'
/** Agents may only work their own callbacks and unclaimed ones; leads may work any. `$n` and `$n+1`: is a lead, my id. */
const mine = (n: number): string => `($${n}::boolean or assigned_to_crm_id is null or assigned_to_crm_id = $${n + 1})`

/** Callback queue: list, create, reschedule, dial (carrier call to the customer) and complete. */
export const callbackRoutes = ({ env, pool, fetchImpl, provider }: AppDeps): FastifyPluginAsync => async (app) => {
  const staff = requireCallTaker(pool)
  const carrier = provider ?? createCarrier(env, fetchImpl).provider

  // Admins may read the queue (the admin console shows it); they cannot change it.
  app.get('/callbacks', { preHandler: requireRole('agent', 'supervisor', 'admin') }, async (req): Promise<CallbackFull[]> => {
    // Agents see their own plus unassigned work; supervisors see everything.
    const r = await pool.query<CallbackRow>(
      `select ${COLS} from call_centre.callbacks
       where status in ('pending','assigned') and ($2 or assigned_to_crm_id is null or assigned_to_crm_id = $1)
       order by scheduled_for asc limit 200`, [req.session!.user.id, req.session!.user.role !== 'agent'])
    const saved = await contactNames(pool, r.rows.map((x) => x.phone_number))
    return r.rows.map((x) => ({ ...toCallback(x), name: saved.get(phoneTail(x.phone_number)) ?? x.phone_number }))
  })

  /** Month calendar data: callbacks on each day of the month. */
  app.get<{ Querystring: { month?: string } }>('/callbacks/calendar', { preHandler: staff }, async (req, reply) => {
    const m = /^\d{4}-\d{2}$/.exec(req.query.month ?? lagosDate().slice(0, 7))
    if (!m) return reply.code(400).send({ error: 'month must be YYYY-MM' })
    const r = await pool.query<{ day: number; status: string; n: string }>(
      `select extract(day from scheduled_for at time zone '${TZ}')::int as day, status, count(*) n from call_centre.callbacks
       where to_char(scheduled_for at time zone '${TZ}', 'YYYY-MM') = $1 group by 1, 2 order by 1`, [m[0]])
    return r.rows.map((x) => ({ day: x.day, status: x.status, count: Number(x.n) }))
  })

  app.post('/callbacks', { preHandler: staff }, async (req, reply) => {
    const body = createCallbackSchema.safeParse(req.body)
    if (!body.success || phoneTail(body.data.phone).length < 7) return reply.code(400).send({ error: 'Invalid callback' })
    const me = req.session!.user
    const d = body.data
    const r = await pool.query<CallbackRow>(
      `insert into call_centre.callbacks (callback_ref, phone_number, customer_ref, language, reason, assigned_to_crm_id, scheduled_for)
       values ('CB-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)), $1,$2,$3,$4,$5, now() + ($6 || ' minutes')::interval) returning ${COLS}`,
      [d.phone, d.customerRef ?? null, d.language, d.reason ?? null, me.id, d.minutes])
    await auditAs(pool, req, 'callback.create', 'callback', r.rows[0]!.callback_ref)
    return reply.code(201).send(toCallback(r.rows[0]!))
  })

  app.post<{ Params: { id: string } }>('/callbacks/:id/reschedule', { preHandler: staff }, async (req, reply) => {
    const body = rescheduleSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Invalid reschedule' })
    const d = body.data
    const me = req.session!.user, lead = me.role !== 'agent'
    const r = await pool.query<CallbackRow>(
      d.minutes === 1440
        ? `update call_centre.callbacks set scheduled_for = (date_trunc('day', now() at time zone '${TZ}') + interval '1 day 9 hours') at time zone '${TZ}', last_outcome = $2, note = $3, status = 'pending'
           where callback_ref = $1 and status in ('pending','assigned') and ${mine(4)} returning ${COLS}`
        : `update call_centre.callbacks set scheduled_for = greatest(scheduled_for, now()) + ($4 || ' minutes')::interval, last_outcome = $2, note = $3, status = 'pending'
           where callback_ref = $1 and status in ('pending','assigned') and ${mine(5)} returning ${COLS}`,
      d.minutes === 1440 ? [req.params.id, d.lastOutcome, d.note, lead, me.id] : [req.params.id, d.lastOutcome, d.note, d.minutes, lead, me.id])
    if (!r.rows[0]) return reply.code(404).send({ error: 'Callback not found' })
    await auditAs(pool, req, 'callback.reschedule', 'callback', req.params.id, { outcome: d.lastOutcome, minutes: d.minutes })
    return toCallback(r.rows[0])
  })

  /**
   * Starts a callback; the attempt is counted and the callback assigned to the caller. With `via: 'browser'` an outgoing
   * call is opened for the agent's browser phone to dial; otherwise the carrier rings the customer, then the agent.
   */
  app.post<{ Params: { id: string } }>('/callbacks/:id/start', { preHandler: staff }, async (req, reply) => {
    const me = req.session!.user
    if ((req.body as { via?: unknown } | null)?.via === 'browser') {
      const found = await pool.query<{ phone_number: string; customer_ref: string | null; language: string }>(
        `select phone_number, customer_ref, language from call_centre.callbacks where callback_ref = $1 and status in ('pending','assigned') and ${mine(2)}`, [req.params.id, me.role !== 'agent', me.id])
      const waiting = found.rows[0]
      if (!waiting) return reply.code(404).send({ error: 'Callback not found' })
      const phone = toE164(waiting.phone_number)
      if (!/^\+234\d{7,10}$/.test(phone)) return reply.code(422).send({ error: 'Enter a Nigerian phone number.' })
      const name = (await contactNames(pool, [phone])).get(phoneTail(phone)) ?? null
      const made = await pool.query<{ id: string }>(
        `insert into call_centre.calls (at_session_id, direction, caller_number, queue, language, agent_crm_id, customer_ref, customer_name, started_at, answered_at)
         select 'out-' || gen_random_uuid()::text, 'outbound', $2, 'outbound', $3, $1, $4, $5, now(), now()
         where not exists (select 1 from call_centre.calls where agent_crm_id = $1 and ended_at is null)
         returning id`, [me.id, phone, waiting.language, waiting.customer_ref, name])
      const call = made.rows[0]
      if (!call) return reply.code(409).send({ error: 'You are already on a call. Wrap it up first.' })
      await pool.query(`update call_centre.callbacks set status='assigned', assigned_to_crm_id=$2, attempts=attempts+1 where callback_ref=$1`, [req.params.id, me.id])
      await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1`, [me.id])
      await auditAs(pool, req, 'callback.start', 'callback', req.params.id, { via: 'browser' })
      return reply.code(201).send({ callId: call.id, phone, name: name ?? phone })
    }
    const cb = await pool.query<{ phone_number: string }>(
      `update call_centre.callbacks set status='assigned', assigned_to_crm_id=$2, attempts=attempts+1
       where callback_ref=$1 and status in ('pending','assigned') and ${mine(3)} returning phone_number`, [req.params.id, me.id, me.role !== 'agent', me.id])
    const row = cb.rows[0]
    if (!row) return reply.code(404).send({ error: 'Callback not found' })
    let dialled = false
    if (carrier.configured && env.AT_VIRTUAL_NUMBER) {
      try { await carrier.makeCall(env.AT_VIRTUAL_NUMBER, toE164(row.phone_number)); dialled = true }
      catch (e) { if (!(e instanceof ProviderUnavailable)) throw e }
    }
    await auditAs(pool, req, 'callback.start', 'callback', req.params.id, { dialled })
    return reply.code(200).send({ dialled })
  })

  app.post<{ Params: { id: string } }>('/callbacks/:id/complete', { preHandler: staff }, async (req, reply) => {
    const me = req.session!.user
    const r = await pool.query(
      `update call_centre.callbacks set status='completed', completed_at=now() where callback_ref=$1 and status in ('pending','assigned') and ${mine(2)} returning callback_ref`,
      [req.params.id, me.role !== 'agent', me.id])
    if (!r.rowCount) return reply.code(404).send({ error: 'Callback not found' })
    await auditAs(pool, req, 'callback.complete', 'callback', req.params.id)
    return reply.code(204).send()
  })
}
