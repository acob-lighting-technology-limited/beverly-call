import type { FastifyPluginAsync } from 'fastify'
import { stamp } from '../analytics/timings.js'
import { customerByNumber } from '../beverly/by-number.js'
import { CALL_ALERT, outagesSchema, transferSchema, noteSchema, wrapUpSchema, languageSchema, dialSchema, phoneReportSchema, type PendingWrapUp, type WaitingCallers, type ActiveCall, type CallNote, type PlacedCall } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireCallTaker } from '../auth/guards.js'
import { callerLabel, callerNames } from '../beverly/caller-names.js'
import { auditAs } from '../audit/audit-request.js'
import { BeverlyError, phoneTail } from '../beverly/beverly-api.js'
import { beverlyData } from '../beverly/beverly-data.js'
import { ProviderUnavailable, toE164 } from '../telephony/provider.js'
import { createCarrier } from '../telephony/index.js'
import { LINE_CLOSED } from '../telephony/carrier.js'
import { clientNameFor } from './presence-routes.js'
import { notify, webPushSender } from '../notify/notify.js'
import { hm } from '../time.js'

interface CustomerCtx { id: string; name: string; meter: string; area: string; balance: number | null }
const ctxCache = new Map<string, { at: number; found: CustomerCtx | null }>()

interface CallRow { id: string; caller_number: string; started_at: Date; language: string; customer_ref: string | null; meter_number: string | null; customer_name: string | null; agent_crm_id: string | null; direction?: 'inbound' | 'outbound'; queue?: string; answered_at?: Date | null; line_ended?: boolean }

/** Live call state, notes, transfer, wrap-up and the browser softphone token. Only the call's own agent may act on it. */
export const callRoutes = ({ env, pool, fetchImpl, provider, push }: AppDeps): FastifyPluginAsync => async (app) => {
  const agent = requireCallTaker(pool)
  const carrier = provider ?? createCarrier(env, fetchImpl).provider
  const send = push === undefined ? webPushSender(env) : push

  const owned = async (callId: string, userId: string): Promise<CallRow | null> => {
    const r = await pool.query<CallRow>(
      'select id, caller_number, started_at, language, customer_ref, meter_number, customer_name, agent_crm_id from call_centre.calls where id = $1 and agent_crm_id = $2', [callId, userId])
    return r.rows[0] ?? null
  }

  /** The live audio to move, when there is any: calls dialled on the agent's own phone have none. */
  const liveLeg = async (callId: string): Promise<{ sessionId: string; leg: 'caller' | 'callee' } | null> => {
    const r = await pool.query<{ at_session_id: string; direction: string; ended_at: Date | null }>('select at_session_id, direction, ended_at from call_centre.calls where id = $1', [callId])
    const x = r.rows[0]
    if (!x || x.ended_at || x.at_session_id.startsWith('out-')) return null
    return { sessionId: x.at_session_id, leg: x.direction === 'outbound' ? 'caller' : 'callee' }
  }

  const WAITING = `queue = 'waiting' and agent_crm_id is null and ended_at is null and started_at > now() - interval '5 minutes'
                   and language = any(select unnest(languages) from call_centre.agent_presence where agent_crm_id = $1)`

  /** Callers on hold who speak one of my languages. */
  app.get('/calls/waiting', { preHandler: agent }, async (req): Promise<WaitingCallers> => {
    const r = await pool.query<{ n: string; since: Date | null }>(`select count(*) n, min(started_at) since from call_centre.calls where ${WAITING}`, [req.session!.user.id])
    return { count: Number(r.rows[0]?.n ?? 0), since: r.rows[0]?.since?.toISOString() ?? null }
  })

  /** Claim the longest-waiting caller. The browser then rings our own number, which the carrier bridges to them. */
  app.post('/calls/next', { preHandler: agent }, async (req, reply) => {
    const me = req.session!.user.id
    if (!env.AT_VIRTUAL_NUMBER) return reply.code(503).send({ error: 'The phone line is not set up' })
    const r = await pool.query<{ id: string }>(
      `update call_centre.calls set agent_crm_id = $1, queue = 'dequeue', answered_at = now()
       where id = (select id from call_centre.calls where ${WAITING} order by started_at limit 1)
         and agent_crm_id is null and not exists (select 1 from call_centre.calls where agent_crm_id = $1 and ended_at is null)
       returning id`, [me])
    if (!r.rows[0]) return reply.code(409).send({ error: 'No caller is waiting, or you are already on a call.' })
    await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1`, [me])
    await stamp(pool, r.rows[0].id, 'queue_left_at')
    await auditAs(pool, req, 'call.take_waiting', 'call', r.rows[0].id)
    return { callId: r.rows[0].id, phone: env.AT_VIRTUAL_NUMBER }
  })

  /** Send the live caller on to an outside number, such as a field engineer. Nigerian numbers only. */
  app.post<{ Params: { id: string } }>('/calls/:id/transfer-number', { preHandler: agent, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = dialSchema.safeParse(req.body)
    const phone = body.success ? toE164(body.data.phone) : ''
    if (!/^\+234\d{7,10}$/.test(phone)) return reply.code(422).send({ error: 'Enter a Nigerian phone number.' })
    const me = req.session!.user
    if (!(await owned(req.params.id, me.id))) return reply.code(404).send({ error: 'Call not found' })
    const live = await liveLeg(req.params.id)
    if (!live || !carrier.transferCall) return reply.code(409).send({ error: 'There is no live call to transfer.' })
    try { await carrier.transferCall(live.sessionId, { number: phone }, live.leg) }
    catch (e) { if (e instanceof ProviderUnavailable) return reply.code(502).send({ error: 'The phone network refused the transfer.' }); throw e }
    await auditAs(pool, req, 'call.transfer_number', 'call', req.params.id)
    return reply.code(204).send()
  })

  /** In wrap-up with nothing open: an incoming call is closed by the phone network before its notes are written. */
  const heldInWrapUp = async (userId: string): Promise<boolean> =>
    Boolean((await pool.query(
      `select 1 from call_centre.agent_presence where agent_crm_id = $1 and status = 'acw'
         and not exists (select 1 from call_centre.calls where agent_crm_id = $1 and ended_at is null)`, [userId])).rowCount)

  /* A call that is ringing everyone belongs to nobody until one of them answers. */
  const RINGING = `queue = 'ringing' and agent_crm_id is null and ended_at is null and started_at > now() - interval '5 minutes'`

  /** Who is calling, for the incoming screen of everyone being rung. */
  app.get('/calls/ringing', { preHandler: agent }, async (): Promise<{ number: string; name: string | null } | null> => {
    const r = await pool.query<{ caller_number: string }>(`select caller_number from call_centre.calls where ${RINGING} order by started_at desc limit 1`)
    const number = r.rows[0]?.caller_number
    if (!number) return null
    return { number, name: (await callerNames(env, pool, [number])).get(phoneTail(number))?.name ?? null }
  })

  /** My browser answered: the call is mine. Does nothing for a call that was routed to one agent, or that someone else already has. */
  app.post('/calls/claim', { preHandler: agent }, async (req, reply) => {
    const me = req.session!.user.id
    const r = await pool.query<{ id: string }>(
      `update call_centre.calls set agent_crm_id = $1, queue = 'general', answered_at = now()
       where id = (select id from call_centre.calls where ${RINGING} order by started_at desc limit 1)
         and agent_crm_id is null and not exists (select 1 from call_centre.calls where agent_crm_id = $1 and ended_at is null)
       returning id`, [me])
    if (r.rows[0]) {
      await pool.query(`update call_centre.agent_presence set status = 'busy', idle_since = now() where agent_crm_id = $1`, [me])
      await auditAs(pool, req, 'call.answer', 'call', r.rows[0].id)
    }
    // The browser claims every incoming call as its line opens, so this is the real pick-up.
    const mine = await pool.query<{ id: string }>(`select id from call_centre.calls where agent_crm_id = $1 and direction = 'inbound' and ended_at is null order by started_at desc limit 1`, [me])
    if (mine.rows[0]) await stamp(pool, mine.rows[0].id, 'connected_at')
    return reply.code(204).send()
  })

  app.get('/calls/wrap-up', { preHandler: agent }, async (req): Promise<PendingWrapUp> => {
    const me = req.session!.user.id
    if (!(await heldInWrapUp(me))) return { pending: false, call: null }
    const r = await pool.query<{ id: string; caller_number: string }>(
      `select id, caller_number from call_centre.calls where agent_crm_id = $1 and (disposition is null or disposition = 'escalated')
         and started_at > now() - interval '24 hours' order by started_at desc limit 1`, [me])
    const last = r.rows[0]
    if (!last) return { pending: true, call: null }
    const who = (await callerNames(env, pool, [last.caller_number])).get(phoneTail(last.caller_number))
    return { pending: true, call: { id: last.id, number: last.caller_number, name: who?.name ?? null } }
  })

  /** Leave wrap-up without writing notes. */
  app.post('/calls/wrap-up/skip', { preHandler: agent }, async (req, reply) => {
    const me = req.session!.user.id
    if (!(await heldInWrapUp(me))) return reply.code(409).send({ error: 'You are not waiting on a wrap-up' })
    await pool.query(`update call_centre.agent_presence set status = 'available', idle_since = now() where agent_crm_id = $1 and status = 'acw'`, [me])
    await auditAs(pool, req, 'call.wrap_up_skipped', 'agent', me)
    return reply.code(204).send()
  })

  app.get('/calls/active', { preHandler: agent }, async (req): Promise<ActiveCall | null> => {
    const me = req.session!.user
    const r = await pool.query<CallRow>(
      `select id, caller_number, started_at, language, customer_ref, meter_number, customer_name, agent_crm_id, direction, queue, answered_at,
       exists (select 1 from call_centre.call_notes n where n.call_id = calls.id and n.author_crm_id = 'system' and n.body = $2) as line_ended
       from call_centre.calls where agent_crm_id = $1 and ended_at is null order by started_at desc limit 1`, [me.id, LINE_CLOSED])
    const call = r.rows[0]
    if (!call) return null

    // Match the caller to a Beverly customer, remember the match on the call, and keep balance and area fresh (cached 60 s per call
    // so the 5-second screen poll does not hit Beverly each time; a failed lookup is retried after 15 s).
    const cached = ctxCache.get(call.id)
    let ctx = cached && Date.now() - cached.at < (cached.found ? 60_000 : 15_000) ? cached : undefined
    if (!ctx) {
      let found: CustomerCtx | null = null
      try {
        const data = beverlyData({ env, pool, fetchImpl }, req.session!)
        const hit = await customerByNumber(pool, data, call.caller_number)
        if (hit) {
          const meter = hit.meter || (await data.meters(hit.id).catch(() => [] as string[]))[0] || ''
          found = { id: hit.id, name: hit.name, meter, area: hit.area, balance: hit.balance }
          await pool.query('update call_centre.calls set customer_ref = $2, meter_number = $3, customer_name = $4 where id = $1', [call.id, found.id, found.meter, found.name])
        }
      } catch (e) { if (!(e instanceof BeverlyError)) throw e }
      ctx = { at: Date.now(), found }
      ctxCache.set(call.id, ctx)
      if (ctxCache.size > 500) ctxCache.delete(ctxCache.keys().next().value as string)
    }
    const area = ctx.found?.area ?? ''
    const customer: ActiveCall['customer'] = ctx.found
      ? { id: ctx.found.id, name: ctx.found.name, meter: ctx.found.meter, balance: ctx.found.balance }
      : call.customer_ref && call.customer_name ? { id: call.customer_ref, name: call.customer_name, meter: call.meter_number ?? '', balance: null } : null
    if (customer) Object.assign(call, { customer_ref: customer.id, customer_name: customer.name })

    const tickets = call.customer_ref
      ? await pool.query<{ n: string }>(`select count(*) n from call_centre.tickets where customer_ref = $1 and status in ('OPEN','INVESTIGATING')`, [call.customer_ref])
      : { rows: [{ n: '0' }] }
    const s = await pool.query<{ value: unknown }>(`select value from call_centre.settings where key = 'outages'`)
    const outages = outagesSchema.safeParse(s.rows[0]?.value)
    const hit = outages.success && area ? outages.data.find((o) => area.toLowerCase().includes(o.area.toLowerCase())) : undefined
    const who = (await callerNames(env, pool, [call.caller_number])).get(phoneTail(call.caller_number))
    return {
      id: call.id, name: (who?.contactId ? who.name : call.customer_name || who?.name) || call.caller_number, contactId: who?.contactId ?? null, number: call.caller_number, startedAt: call.started_at.toISOString(),
      language: languageSchema.catch('en').parse(call.language), customer, openTickets: Number(tickets.rows[0]?.n ?? 0),
      outage: hit ? `${hit.message} until ${hit.until}` : null, direction: call.direction ?? 'inbound', recorded: call.queue !== 'dequeue',
      // An outgoing record is opened with answered_at equal to started_at; a later time is the real pick-up.
      answeredAt: call.direction === 'outbound' && call.answered_at && call.answered_at > call.started_at ? call.answered_at.toISOString() : null,
      lineEnded: call.line_ended ?? false,
    }
  })

  /**
   * Click to call: the agent calls a customer from their own phone or dialler, and Beverly Call runs the rest of the call.
   * It opens an outbound call on the agent's call screen (customer, history, notes, escalation, wrap-up) and marks the agent busy so
   * incoming calls are not sent to them. The number comes from Beverly's record of the customer, never from the browser. The audio itself
   * is the agent's phone: the browser softphone is not built, and a carrier-placed call would ring the customer with nobody to talk to.
   * These calls are not recorded by the carrier and are left out of service-level and abandon figures, which are about callers ringing in.
   */
  app.post<{ Params: { id: string } }>('/customers/:id/call', { preHandler: agent, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply): Promise<PlacedCall | void> => {
    const me = req.session!.user
    let customer
    try { customer = await beverlyData({ env, pool, fetchImpl }, req.session!).customerById(req.params.id) }
    catch (e) { if (e instanceof BeverlyError) return reply.code(e.status === 401 || e.status === 403 ? e.status : 502).send({ error: e.message }); throw e }
    if (!customer) return reply.code(404).send({ error: 'Customer not found' })
    const phone = customer.phone.trim()
    if (phoneTail(phone).length < 7) return reply.code(422).send({ error: 'There is no phone number on file for this customer.' })
    // One open call per agent, enforced in the insert itself so two quick clicks cannot open two.
    const r = await pool.query<{ id: string }>(
      `insert into call_centre.calls (at_session_id, direction, caller_number, queue, agent_crm_id, customer_ref, customer_name, meter_number, started_at, answered_at)
       select 'out-' || gen_random_uuid()::text, 'outbound', $2, 'outbound', $1, $3, $4, $5, now(), now()
       where not exists (select 1 from call_centre.calls where agent_crm_id = $1 and ended_at is null)
       returning id`, [me.id, phone, customer.id, customer.name || null, customer.meter || null])
    const call = r.rows[0]
    if (!call) return reply.code(409).send({ error: 'You are already on a call. Wrap it up first.' })
    await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1`, [me.id])
    await auditAs(pool, req, 'customer.call', 'call', call.id, { customer: customer.id })
    return reply.code(201).send({ callId: call.id, phone, name: customer.name || phone })
  })


  app.post<{ Params: { id: string } }>('/calls/:id/wrap-up', { preHandler: agent }, async (req, reply) => {
    const body = wrapUpSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Invalid wrap-up' })
    const me = req.session!.user
    const r = await pool.query(
      `update call_centre.calls set ended_at = coalesce(ended_at, now()), disposition = $3, notes = $4
       where id = $1 and agent_crm_id = $2 and (disposition is null or disposition = 'escalated') returning id, caller_number, language, customer_ref, direction`,
      [req.params.id, me.id, body.data.outcome, body.data.notes])
    const row = r.rows[0] as { caller_number: string; language: string; customer_ref: string | null; direction: string } | undefined
    if (!row) return reply.code(404).send({ error: 'Call not found' })
    // Reaching the person settles whatever callback was owed to this number; "Callback needed" books a fresh one below.
    const tail = phoneTail(row.caller_number)
    if (tail.length >= 7 && (body.data.outcome === 'Resolved on the call' || body.data.outcome === 'Callback needed')) {
      await pool.query(
        `update call_centre.callbacks set status = 'completed', completed_at = now()
         where status in ('pending','assigned') and (assigned_to_crm_id is null or assigned_to_crm_id = $1) and right(regexp_replace(phone_number, '\\D', '', 'g'), 10) = $2`,
        [me.id, tail])
    }
    // Nobody picked up: the call was not answered, and the callback comes round again in half an hour.
    if (row.direction === 'outbound' && body.data.outcome === 'No answer') {
      await pool.query('update call_centre.calls set answered_at = null where id = $1', [req.params.id])
      await pool.query(
        `update call_centre.callbacks set status = 'pending', last_outcome = 'No answer', scheduled_for = greatest(scheduled_for, now() + interval '30 minutes')
         where status = 'assigned' and assigned_to_crm_id = $1 and right(regexp_replace(phone_number, '\\D', '', 'g'), 10) = $2`, [me.id, tail])
    }
    if (body.data.outcome === 'Callback needed') {
      await pool.query(
        `insert into call_centre.callbacks (callback_ref, call_id, phone_number, customer_ref, language, reason, assigned_to_crm_id, scheduled_for)
         values ('CB-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)), $1, $2, $3, $4, $5, $6, now() + interval '30 minutes')`,
        [req.params.id, row.caller_number, row.customer_ref, row.language, body.data.notes || 'Callback requested on the call', me.id])
    }
    await pool.query(`update call_centre.agent_presence set status = 'available', idle_since = now() where agent_crm_id = $1 and status in ('acw','busy')`, [me.id])
    await auditAs(pool, req, 'call.wrap_up', 'call', req.params.id, { outcome: body.data.outcome })
    return reply.code(204).send()
  })

  app.post<{ Params: { id: string } }>('/calls/:id/transfer', { preHandler: agent }, async (req, reply) => {
    const body = transferSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Invalid transfer' })
    const me = req.session!.user
    const call = await owned(req.params.id, me.id)
    if (!call) return reply.code(404).send({ error: 'Call not found' })
    if (body.data.toAgentId === me.id) return reply.code(400).send({ error: 'You cannot transfer to yourself' })
    // The target must be free and the claim is atomic, so two agents cannot receive the same transfer.
    const claim = await pool.query(
      `update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1 and status = 'available' and last_seen > now() - interval '90 seconds' returning client_name`, [body.data.toAgentId])
    if (!claim.rowCount) return reply.code(409).send({ error: 'That agent is not available' })
    const live = await liveLeg(call.id)
    if (live && carrier.transferCall) {
      try { await carrier.transferCall(live.sessionId, { clientName: (claim.rows[0] as { client_name: string }).client_name }, live.leg) }
      catch (e) {
        if (!(e instanceof ProviderUnavailable)) throw e
        await pool.query(`update call_centre.agent_presence set status = 'available' where agent_crm_id = $1`, [body.data.toAgentId])
        return reply.code(502).send({ error: 'The phone network refused the transfer.' })
      }
    }
    await pool.query('update call_centre.calls set agent_crm_id = $2, transferred_from = $3 where id = $1', [call.id, body.data.toAgentId, me.id])
    await pool.query(`update call_centre.agent_presence set status = 'acw' where agent_crm_id = $1`, [me.id])
    await notify(pool, send, { userId: body.data.toAgentId, category: 'sys', tone: 'ok', title: body.data.warm ? CALL_ALERT.warmTransfer : CALL_ALERT.transferred, body: await callerLabel(env, pool, call.caller_number), link: '/call', urgent: true })
    await auditAs(pool, req, 'call.transfer', 'call', call.id, { to: body.data.toAgentId, warm: body.data.warm })
    return reply.code(204).send()
  })

  app.get<{ Params: { id: string } }>('/calls/:id/notes', { preHandler: agent }, async (req, reply): Promise<CallNote[] | void> => {
    if (!(await owned(req.params.id, req.session!.user.id)) && req.session!.user.role === 'agent') return reply.code(404).send({ error: 'Call not found' })
    const r = await pool.query<{ author_name: string; body: string; created_at: Date }>('select author_name, body, created_at from call_centre.call_notes where call_id = $1 order by created_at', [req.params.id])
    return r.rows.map((n) => ({ by: n.author_name, text: n.body, at: hm(n.created_at) }))
  })

  app.post<{ Params: { id: string } }>('/calls/:id/notes', { preHandler: agent }, async (req, reply) => {
    const body = noteSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'A note is required (max 1000 characters)' })
    const me = req.session!.user
    if (!(await owned(req.params.id, me.id))) return reply.code(404).send({ error: 'Call not found' })
    await pool.query('insert into call_centre.call_notes (call_id, author_crm_id, author_name, body) values ($1,$2,$3,$4)', [req.params.id, me.id, me.name, body.data.text])
    await auditAs(pool, req, 'call.note', 'call', req.params.id)
    return reply.code(204).send()
  })

  /** Draft summary: the call's notes joined with its outcome, ready to paste into a case. */
  app.get<{ Params: { id: string } }>('/calls/:id/summary', { preHandler: agent }, async (req, reply) => {
    const call = await owned(req.params.id, req.session!.user.id)
    if (!call) return reply.code(404).send({ error: 'Call not found' })
    const n = await pool.query<{ body: string }>('select body from call_centre.call_notes where call_id = $1 order by created_at', [call.id])
    return { text: `Summary: ${n.rows.map((x) => x.body).join('. ') || 'No notes taken'}.` }
  })

  /** What the phone service told the agent's browser when a call or sign-in failed. */
  app.post('/softphone/report', { preHandler: agent, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = phoneReportSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Invalid report' })
    const { stage, code, reason } = body.data
    req.log.warn({ stage, code, reason }, 'browser phone report')
    if (stage === 'call_failed' || stage === 'line_open' || stage === 'answer_failed' || stage === 'one_way_audio') {
      await pool.query(
        `insert into call_centre.call_notes (call_id, author_crm_id, author_name, body)
         select id, 'system', 'Phone network', $2 from call_centre.calls where agent_crm_id = $1 and ended_at is null order by started_at desc limit 1`,
        [req.session!.user.id, stage === 'line_open' ? `Browser line opened ${reason ?? ''}`.trim() : stage === 'answer_failed' ? `Answer failed: ${reason ?? 'unknown'}` : stage === 'one_way_audio' ? `One-way audio: ${reason ?? 'unknown'}` : `Call did not go through: ${reason ?? 'no reply from the phone service'}${code ? ` (${code})` : ''}`])
    }
    return reply.code(204).send()
  })

  /** Short-lived token for the agent's browser softphone (carrier WebRTC client). */
  app.get('/softphone/token', { preHandler: agent }, async (req, reply) => {
    try { return await carrier.webrtcToken(clientNameFor(req.session!.user.id), 3600) }
    catch (e) {
      if (e instanceof ProviderUnavailable) return reply.code(503).send({ error: 'Softphone is unavailable' })
      throw e
    }
  })
}
