import type { FastifyPluginAsync } from 'fastify'
import { CALL_ALERT } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { parseRating, type CallAction, type CallEvent } from '../telephony/carrier.js'
import { createCarrier, webhookSecret } from '../telephony/index.js'
import { toE164 } from '../telephony/provider.js'
import { phoneTail } from '../beverly/beverly-api.js'
import { LANGUAGE_DIGITS } from '../routing/ivr.js'
import { pickAgent, type Candidate } from '../routing/pick-agent.js'
import { agentsOnShift } from '../shifts/store.js'
import { notify, webPushSender } from '../notify/notify.js'

interface CallRow { id: string; queue: string; agent_crm_id: string | null; language: string }
interface PresenceRow { agent_crm_id: string; client_name: string; status: string; languages: string[]; skills: string[]; idle_since: Date; last_seen: Date }

const NOTHING: CallAction = { kind: 'nothing' }

/**
 * Carrier webhooks. No browser session here: the shared secret authenticates the caller, and the route is exempt
 * from the browser Origin check. Handles IVR, routing, call end, recordings and customer rating replies.
 * Everything carrier specific (field names, reply format, authentication) lives in the active CarrierWebhooks adapter;
 * this file works in CallEvent in, CallAction out.
 */
export const webhookRoutes = ({ env, pool, push, fetchImpl }: AppDeps): FastifyPluginAsync => async (app) => {
  const send = push === undefined ? webPushSender(env) : push
  const wh = createCarrier(env, fetchImpl).webhooks
  const base = `/webhooks/${wh.id}`
  const menuUrl = () => `${env.API_PUBLIC_URL ?? ''}/api${base}/voice?secret=${encodeURIComponent(webhookSecret(env) ?? '')}`

  async function route(ev: CallEvent, call: CallRow, noKey = false): Promise<CallAction> {
    // No key heard in time: connect in English rather than hang up. Some phone networks never deliver the key press.
    const lang = (ev.dtmfDigits ? LANGUAGE_DIGITS[ev.dtmfDigits.trim()] : undefined) ?? (noKey && call.queue === 'ivr' ? 'en' : undefined)
    if (call.queue === 'ivr' && !lang) return { kind: 'language_menu', callbackUrl: menuUrl(), fallbackUrl: `${menuUrl()}&nokey=1` }
    if (lang && call.queue === 'ivr') await pool.query(`update call_centre.calls set language = $2, queue = 'general' where id = $1`, [call.id, lang])
    if (call.agent_crm_id) return NOTHING           // already routed: duplicate event
    const language = (lang ?? call.language) as 'en' | 'ha' | 'yo' | 'ig' | 'pcm'

    const p = await pool.query<PresenceRow>('select agent_crm_id, client_name, status, languages, skills, idle_since, last_seen from call_centre.agent_presence')
    const cands: Candidate[] = p.rows.map((x) => ({ agentId: x.agent_crm_id, clientName: x.client_name, status: x.status, languages: x.languages, skills: x.skills, idleSinceMs: x.idle_since.getTime(), lastSeenMs: x.last_seen.getTime() }))
    // When the admin enforces shifts, only agents on shift are offered the call.
    const { onShift } = await agentsOnShift(pool, cands.map((c) => c.agentId))
    const agent = pickAgent(cands.filter((c) => onShift.has(c.agentId)), language, Date.now())

    if (!agent) {
      await pool.query(
        `insert into call_centre.callbacks (callback_ref, call_id, phone_number, language, reason)
         values ('CB-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)), $1, $2, $3, 'No agent available')`, [call.id, ev.callerNumber, language])
      await pool.query(`update call_centre.calls set disposition = 'no_agent', ended_at = now() where id = $1`, [call.id])
      await notify(pool, send, { category: 'cb', tone: 'ye', title: 'Callback created: no agent was free', body: ev.callerNumber, link: '/cb' })
      return { kind: 'no_agent', language }
    }
    // Claim the agent atomically: only succeeds if they are still available.
    const claim = await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1 and status = 'available'`, [agent.agentId])
    if (!claim.rowCount) return route(ev, { ...call, agent_crm_id: null }, noKey)
    await pool.query('update call_centre.calls set agent_crm_id = $2, answered_at = now() where id = $1', [call.id, agent.agentId])
    await notify(pool, send, { userId: agent.agentId, category: 'sys', tone: 'ok', title: CALL_ALERT.incoming, body: ev.callerNumber, link: '/call', urgent: true })
    return { kind: 'dial_agent', clientName: agent.clientName, callerId: env.AT_VIRTUAL_NUMBER, language }
  }

  /**
   * A call placed from an agent's browser softphone. The carrier only connects it to the customer of that agent's open
   * outgoing call, so a softphone token cannot be used to ring any other number on our bill.
   */
  async function softphoneCall(ev: CallEvent): Promise<CallAction> {
    if (!ev.active) {
      // The call stays open for wrap-up; only the carrier's cost is recorded here.
      await pool.query('update call_centre.calls set cost_ngn = coalesce($2, cost_ngn) where at_session_id = $1', [ev.sessionId, ev.costNgn ?? null])
      return NOTHING
    }
    const r = await pool.query<{ id: string; caller_number: string }>(
      `select c.id, c.caller_number from call_centre.calls c join call_centre.agent_presence p on p.agent_crm_id = c.agent_crm_id
       where p.client_name = $1 and c.direction = 'outbound' and c.ended_at is null order by c.started_at desc limit 1`, [ev.fromClient])
    const call = r.rows[0]
    if (!call || !ev.dialledNumber || phoneTail(ev.dialledNumber) !== phoneTail(call.caller_number)) return { kind: 'reject' }
    await pool.query('update call_centre.calls set at_session_id = $2 where id = $1', [call.id, ev.sessionId])
    return { kind: 'dial_number', number: toE164(call.caller_number), callerId: env.AT_VIRTUAL_NUMBER }
  }

  app.post(`${base}/voice`, { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!wh.authorised(req)) return reply.code(401).send({ error: 'Unauthorised' })
    const ev = wh.parseCall(req.body)
    if (!ev) return reply.code(400).send({ error: 'Invalid event' })
    const answer = async (a: CallAction) => { const r = await wh.reply(a, ev); return reply.type(r.contentType).send(r.body) }
    await pool.query(`insert into call_centre.webhook_heartbeat (provider, last_seen) values ($1, now())
                      on conflict (provider) do update set last_seen = now()`, [wh.heartbeatName])

    // Recordings of softphone calls are saved below like any other; routing is not.
    if (ev.fromClient && (ev.active || !ev.recordingUrl)) return answer(await softphoneCall(ev))

    await pool.query(
      `insert into call_centre.calls (at_session_id, direction, caller_number, queue) values ($1,$2,$3,'ivr') on conflict (at_session_id) do nothing`,
      [ev.sessionId, ev.direction, ev.callerNumber])
    const c = await pool.query<CallRow>('select id, queue, agent_crm_id, language from call_centre.calls where at_session_id = $1', [ev.sessionId])
    const call = c.rows[0]
    if (!call) return reply.code(500).send({ error: 'Call not recorded' })

    if (ev.active) return answer(await route(ev, call, (req.query as { nokey?: string }).nokey === '1'))

    // Call finished. A softphone call keeps ended_at empty until the agent wraps it up.
    await pool.query('update call_centre.calls set ended_at = case when $3::boolean then ended_at else coalesce(ended_at, now()) end, cost_ngn = coalesce($2, cost_ngn) where id = $1', [call.id, ev.costNgn ?? null, Boolean(ev.fromClient)])
    if (!ev.fromClient && call.agent_crm_id) await pool.query(`update call_centre.agent_presence set status = 'acw' where agent_crm_id = $1 and status = 'busy'`, [call.agent_crm_id])
    if (ev.recordingUrl) {
      await pool.query(
        `insert into call_centre.recordings (call_id, storage_key, storage_bucket, duration_seconds, expires_at, source_url)
         select $1,$2,'call-recordings',$3, case when $4::int is null then 'infinity'::timestamptz else now() + ($4::int || ' days')::interval end, $5
         where not exists (select 1 from call_centre.recordings where call_id = $1)`,
        [call.id, `calls/${ev.sessionId}.mp3`, ev.durationSeconds, env.RECORDING_RETENTION_DAYS, ev.recordingUrl])
    }
    return answer(NOTHING)
  })

  /** Customer replies to the rating SMS with 1 to 5; the rating lands on the call behind the most recent resolved case. */
  app.post(`${base}/sms`, async (req, reply) => {
    if (!wh.authorised(req)) return reply.code(401).send({ error: 'Unauthorised' })
    const ev = wh.parseSms(req.body)
    if (!ev) return reply.code(400).send({ error: 'Invalid event' })
    const rating = parseRating(ev.text)
    if (rating === null) return reply.code(204).send()
    const tail = ev.from.replace(/\D/g, '').slice(-9)
    await pool.query(
      `update call_centre.calls set rating = $2 where id = (
         select call_id from call_centre.tickets
         where call_id is not null and status in ('RESOLVED','CLOSED') and sms_rating
           and right(regexp_replace(coalesce(customer_phone,''), '\\D', '', 'g'), 9) = $1 and resolved_at > now() - interval '7 days'
         order by resolved_at desc limit 1)`, [tail, rating])
    return reply.code(204).send()
  })
}
