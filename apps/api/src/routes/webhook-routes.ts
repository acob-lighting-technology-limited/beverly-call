import type { FastifyPluginAsync } from 'fastify'
import { CALL_ALERT, callBackSchema, DEFAULT_CALL_BACK, DEFAULT_MESSAGES, DEFAULT_PHONE_MENU, outagesSchema, phoneMenuSchema, type PhoneMenu, type CallBack } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { parseRating, type CallAction, type CallEvent } from '../telephony/carrier.js'
import { createCarrier, webhookSecret } from '../telephony/index.js'
import { toE164 } from '../telephony/provider.js'
import { phoneTail } from '../beverly/beverly-api.js'
import { callerLabel } from '../beverly/caller-names.js'
import { stamp } from '../analytics/timings.js'
import { isOpen, LANGUAGE_DIGITS, outageNotice, wordingOf } from '../routing/ivr.js'
import { pickAgent, pickCentral, pickEveryone, type Candidate } from '../routing/pick-agent.js'
import { agentsOnShift } from '../shifts/store.js'
import { notify, webPushSender } from '../notify/notify.js'
import { LINE_CLOSED } from '../telephony/carrier.js'

interface CallRow { id: string; queue: string; agent_crm_id: string | null; language: string; disposition?: string | null; turned_away?: boolean }
const TURNED_AWAY = 'Not answered, added to callbacks'
const OUT_OF_HOURS = 'Called outside opening hours'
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

  const audioUrl = (file: string): string | undefined => (env.API_PUBLIC_URL ? `${env.API_PUBLIC_URL.replace(/\/$/, '')}/audio/${file}` : undefined)
  type Lang = 'en' | 'ha' | 'yo' | 'ig' | 'pcm'
  const url = (extra: string) => `${menuUrl()}&${extra}`

  /** One open callback per number: someone who rings again moves it to this call and makes it due now. */
  const addCallback = async (call: CallRow, phone: string, language: string, reason: string): Promise<void> => {
    const tail = phone.replace(/\D/g, '').slice(-10)
    if (tail.length >= 7) {
      const open = await pool.query(
        `update call_centre.callbacks set call_id = $1, reason = $3, language = $4, scheduled_for = least(scheduled_for, now())
         where id = (select id from call_centre.callbacks where status in ('pending','assigned') and right(regexp_replace(phone_number, '\\D', '', 'g'), 10) = $2 order by created_at limit 1)`,
        [call.id, tail, reason, language])
      if (open.rowCount) return
    }
    await pool.query(
      `insert into call_centre.callbacks (callback_ref, call_id, phone_number, language, reason)
       select 'CB-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)), $1, $2, $3, $4
       where not exists (select 1 from call_centre.callbacks where call_id = $1)`, [call.id, phone, language, reason])
  }

  /** Nobody can take the call: record a callback, then take a message where the carrier can. */
  async function noAgent(ev: CallEvent, call: CallRow, language: Lang): Promise<CallAction> {
    await addCallback(call, ev.callerNumber, language, 'No agent available')
    await stamp(pool, call.id, 'queue_left_at')
    await pool.query(`update call_centre.calls set queue = 'general', disposition = 'no_agent', ended_at = coalesce(ended_at, now()) where id = $1`, [call.id])
    await notify(pool, send, { category: 'cb', tone: 'ye', title: 'Callback created: no agent was free', body: await callerLabel(env, pool, ev.callerNumber), link: '/cb' })
    return wh.canHold ? { kind: 'voicemail', callbackUrl: url('voicemail=1'), language } : { kind: 'no_agent', language }
  }

  /** Agents who may be offered a call now. When the admin enforces shifts, only those on shift. */
  async function agentsToOffer(): Promise<Candidate[]> {
    const p = await pool.query<PresenceRow>('select agent_crm_id, client_name, status, languages, skills, idle_since, last_seen from call_centre.agent_presence')
    const cands: Candidate[] = p.rows.map((x) => ({ agentId: x.agent_crm_id, clientName: x.client_name, status: x.status, languages: x.languages, skills: x.skills, idleSinceMs: x.idle_since.getTime(), lastSeenMs: x.last_seen.getTime() }))
    const { onShift } = await agentsOnShift(pool, cands.map((c) => c.agentId))
    return cands.filter((c) => onShift.has(c.agentId))
  }

  /** The admin's call handling: whether to call back instead of answering, and who is on the central desk. */
  async function handling(): Promise<CallBack> {
    const s = await pool.query<{ value: unknown }>(`select value from call_centre.settings where key = 'call_back'`)
    const parsed = callBackSchema.safeParse(s.rows[0]?.value)
    return parsed.success ? parsed.data : { ...DEFAULT_CALL_BACK }
  }

  /** The admin's phone menu, or the built-in one. */
  async function phoneMenu(): Promise<PhoneMenu> {
    const r = await pool.query<{ value: unknown }>(`select value from call_centre.settings where key = 'phone_menu'`)
    const parsed = phoneMenuSchema.safeParse(r.rows[0]?.value)
    return parsed.success ? parsed.data : DEFAULT_PHONE_MENU
  }

  /** Outside opening hours nobody is rung: the caller hears why and is left a callback. */
  async function closedFor(ev: CallEvent, call: CallRow): Promise<CallAction | null> {
    const menu = await phoneMenu()
    if (isOpen(menu.hours)) return null
    await addCallback(call, ev.callerNumber, call.language, OUT_OF_HOURS)
    await pool.query(`update call_centre.calls set queue = 'general', disposition = 'no_agent', ended_at = coalesce(ended_at, now()) where id = $1`, [call.id])
    await pool.query(`insert into call_centre.call_notes (call_id, author_crm_id, author_name, body) values ($1, 'system', 'Phone network', $2)`, [call.id, OUT_OF_HOURS])
    await notify(pool, send, { category: 'cb', tone: 'ye', title: 'Someone called while closed', body: await callerLabel(env, pool, ev.callerNumber), link: '/cb' })
    return { kind: 'closed', text: menu.messages.closed || DEFAULT_MESSAGES.closed }
  }

  /** The admin's listed outages, to tell a caller before the menu. Nothing when the notice is switched off. */
  async function spokenOutages(): Promise<string | undefined> {
    if (!(await handling()).announceOutages) return undefined
    const r = await pool.query<{ value: unknown }>(`select value from call_centre.settings where key = 'outages'`)
    const outages = outagesSchema.safeParse(r.rows[0]?.value)
    return outages.success ? outageNotice(outages.data) : undefined
  }

  /**
   * Decided before the call is answered, while it still costs nothing: if the admin's setting says so, refuse it and
   * leave a callback instead. The language is not known yet, so any free agent counts.
   */
  async function turnAway(ev: CallEvent, call: CallRow): Promise<CallAction | null> {
    const { mode, central, ring } = await handling()
    if (mode === 'off') return null
    if (mode === 'no_agent') {
      const free = await agentsToOffer()
      const someone = ring.mode === 'all'
        ? Object.values(LANGUAGE_DIGITS).some((l) => pickEveryone(free, ring, l, Date.now()).length)
        : Boolean(pickCentral(free, central, Date.now())) || Object.values(LANGUAGE_DIGITS).some((l) => pickAgent(free, l, Date.now()))
      if (someone) return null
    }
    await addCallback(call, ev.callerNumber, call.language, mode === 'always' ? 'Call back requested' : 'No agent available')
    await pool.query(`update call_centre.calls set queue = 'general', disposition = 'no_agent', ended_at = coalesce(ended_at, now()) where id = $1`, [call.id])
    await pool.query(`insert into call_centre.call_notes (call_id, author_crm_id, author_name, body) values ($1, 'system', 'Phone network', $2)`, [call.id, TURNED_AWAY])
    await notify(pool, send, { category: 'cb', tone: 'ye', title: 'Someone to call back', body: await callerLabel(env, pool, ev.callerNumber), link: '/cb' })
    return { kind: 'reject' }
  }

  async function saveRecording(ev: CallEvent, callId: string): Promise<void> {
    await pool.query(
      `insert into call_centre.recordings (call_id, storage_key, storage_bucket, duration_seconds, expires_at, source_url)
       select $1,$2,'call-recordings',$3, case when $4::int is null then 'infinity'::timestamptz else now() + ($4::int || ' days')::interval end, $5
       where not exists (select 1 from call_centre.recordings where call_id = $1)`,
      [callId, `calls/${ev.sessionId}.mp3`, ev.talkSeconds || ev.durationSeconds, env.RECORDING_RETENTION_DAYS, ev.recordingUrl])
  }

  /** The caller finished leaving a message. */
  async function voicemail(ev: CallEvent, call: CallRow): Promise<CallAction> {
    if (ev.recordingUrl) {
      await saveRecording(ev, call.id)
      await pool.query(`update call_centre.calls set disposition = 'voicemail' where id = $1`, [call.id])
      await pool.query(`update call_centre.callbacks set reason = 'Left a voicemail' where call_id = $1`, [call.id])
      await notify(pool, send, { category: 'cb', tone: 'ye', title: 'New voicemail', body: await callerLabel(env, pool, ev.callerNumber), link: '/log' })
    }
    return { kind: 'thanks', language: call.language as Lang }
  }

  /** The agent's browser rang and nobody picked up: free them (to the back of the line) and try someone else. */
  async function missed(ev: CallEvent, call: CallRow, agentId: string, tried: string[]): Promise<CallAction> {
    if (call.agent_crm_id !== agentId || ev.talkSeconds) return NOTHING
    await pool.query(`update call_centre.agent_presence set status = 'available', idle_since = now() where agent_crm_id = $1 and status = 'busy'`, [agentId])
    await pool.query('update call_centre.calls set agent_crm_id = null, answered_at = null where id = $1', [call.id])
    await notify(pool, send, { userId: agentId, category: 'sys', tone: 'ye', title: 'You missed a call', body: await callerLabel(env, pool, ev.callerNumber), link: '/log' })
    return route(ev, { ...call, agent_crm_id: null }, 0, tried)
  }

  /** The platform placed this call (a callback started by an agent): connect the person who answered to that agent. */
  async function platformCall(ev: CallEvent, call: CallRow): Promise<CallAction> {
    if (call.agent_crm_id) return NOTHING
    const r = await pool.query<{ agent: string; client_name: string }>(
      `select p.agent_crm_id as agent, p.client_name from call_centre.callbacks cb
       join call_centre.agent_presence p on p.agent_crm_id = cb.assigned_to_crm_id
       where cb.status = 'assigned' and right(regexp_replace(cb.phone_number, '\\D', '', 'g'), 10) = $1 limit 1`, [phoneTail(ev.callerNumber)])
    const to = r.rows[0]
    if (!to) return NOTHING
    await pool.query(`update call_centre.calls set agent_crm_id = $2, queue = 'outbound', answered_at = now() where id = $1`, [call.id, to.agent])
    await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1`, [to.agent])
    return { kind: 'dial_agent', clientName: to.client_name, callerId: env.AT_VIRTUAL_NUMBER }
  }

  async function route(ev: CallEvent, call: CallRow, noKey = 0, tried: string[] = []): Promise<CallAction> {
    // No key heard in time: connect in English rather than hang up. Some phone networks never deliver the key press.
    // Take the first number key: some networks send it with a '#' or twice.
    const key = ev.dtmfDigits?.replace(/\D/g, '').charAt(0)
    const { languages } = await phoneMenu()
    const chosen = key ? LANGUAGE_DIGITS[key] : undefined
    const lang = (chosen && languages.includes(chosen) ? chosen : undefined) ?? (noKey >= 2 && call.queue === 'ivr' ? (languages.includes('en') ? 'en' : languages[0]) : undefined)
    if (call.queue === 'ivr' && !lang) {
      // Both addresses count the try: a timeout may come back through either, and must still end in a connection.
      const next = `${menuUrl()}&nokey=${noKey + 1}`
      // Said on the first menu only: a caller who pressed nothing has already heard it.
      return { kind: 'language_menu', callbackUrl: next, fallbackUrl: next, notice: noKey ? undefined : await spokenOutages() }
    }
    if (lang && call.queue === 'ivr') await pool.query(`update call_centre.calls set language = $2, queue = 'general' where id = $1`, [call.id, lang])
    if (lang && call.queue === 'ivr') await stamp(pool, call.id, 'menu_done_at')
    if (call.agent_crm_id) return NOTHING           // already routed: duplicate event
    if (call.queue === 'waiting' || call.queue === 'dequeue') return NOTHING   // already on hold
    if (call.queue === 'ringing') return NOTHING   // already ringing everyone
    const language = (lang ?? call.language) as Lang

    const working = (await agentsToOffer()).filter((c) => !tried.includes(c.agentId))
    // The central desk is rung first, on break or away too and whatever the language.
    const { central, ring } = await handling()
    if (ring.mode === 'all') {
      const all = pickEveryone(working, ring, language, Date.now())
      // Nobody is marked busy: whoever answers claims the call from their browser (POST /calls/claim).
      if (all.length) {
        await pool.query(`update call_centre.calls set queue = 'ringing', language = $2 where id = $1`, [call.id, language])
        await stamp(pool, call.id, 'rang_at')
        const body = await callerLabel(env, pool, ev.callerNumber)
        await Promise.all(all.map((a) => notify(pool, send, { userId: a.agentId, category: 'sys', tone: 'ok', title: CALL_ALERT.incoming, body, link: '/call', urgent: true })))
        return { kind: 'dial_agent', clientName: all[0]!.clientName, clientNames: all.map((a) => a.clientName), callerId: env.AT_VIRTUAL_NUMBER, language,
          missedUrl: wh.canHold ? url('missed=all') : undefined, ringbackUrl: audioUrl('ringback.wav') }
      }
    }
    const desk = ring.mode === 'all' ? null : pickCentral(working, central, Date.now())
    const agent = ring.mode === 'all' ? null : desk ?? pickAgent(working, language, Date.now())

    if (!agent) {
      // Someone who speaks the language is on the phone or wrapping up: hold the caller instead of turning them away.
      const soon = wh.canHold && env.AT_VIRTUAL_NUMBER && !call.agent_crm_id
        && pickAgent(working.map((c) => (c.status === 'busy' || c.status === 'acw' ? { ...c, status: 'available' } : c)), language, Date.now())
      if (soon && !tried.length) {
        await pool.query(`update call_centre.calls set queue = 'waiting', language = $2 where id = $1`, [call.id, language])
        await stamp(pool, call.id, 'queued_at')
        await notify(pool, send, { category: 'sys', tone: 'ye', title: 'A caller is waiting', body: await callerLabel(env, pool, ev.callerNumber), link: '/call' })
        return { kind: 'queue', name: language, language, timeoutUrl: url('queued=timeout') }
      }
      return noAgent(ev, call, language)
    }
    // Claim the agent atomically: only succeeds if they are still available.
    const claim = await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1 and status = any($2::text[])`, [agent.agentId, desk ? ['available', 'break', 'away'] : ['available']])
    if (!claim.rowCount) return route(ev, { ...call, agent_crm_id: null }, noKey, tried)
    await pool.query('update call_centre.calls set agent_crm_id = $2, answered_at = now() where id = $1', [call.id, agent.agentId])
    await stamp(pool, call.id, 'rang_at')
    await notify(pool, send, { userId: agent.agentId, category: 'sys', tone: 'ok', title: CALL_ALERT.incoming, body: await callerLabel(env, pool, ev.callerNumber), link: '/call', urgent: true })
    const missedUrl = wh.canHold ? url(`missed=${encodeURIComponent(agent.agentId)}&tried=${encodeURIComponent([...tried, agent.agentId].join(','))}`) : undefined
    return { kind: 'dial_agent', clientName: agent.clientName, callerId: env.AT_VIRTUAL_NUMBER, language, missedUrl,
      // Without this the caller hears nothing while the agent's phone rings, and takes it that someone is there.
      ringbackUrl: audioUrl('ringback.wav') }
  }

  /** The carrier has ended a browser call: keep the cost and how long they talked, and note the end for the agent's screen. */
  const lineClosed = async (ev: CallEvent): Promise<void> => {
    await pool.query(
      `update call_centre.calls set cost_ngn = coalesce($2, cost_ngn),
         answered_at = case when $3::int > 0 and (answered_at is null or answered_at <= started_at) then greatest(started_at, now() - make_interval(secs => $3::int)) else answered_at end
       where at_session_id = $1`, [ev.sessionId, ev.costNgn ?? null, ev.talkSeconds ?? 0])
    await pool.query(
      `insert into call_centre.call_notes (call_id, author_crm_id, author_name, body)
       select c.id, 'system', 'Phone network', $2 from call_centre.calls c where c.at_session_id = $1
       and not exists (select 1 from call_centre.call_notes n where n.call_id = c.id and n.author_crm_id = 'system' and n.body = $2)`,
      [ev.sessionId, LINE_CLOSED])
  }

  /**
   * A call placed from an agent's browser softphone. The carrier only connects it to the customer of that agent's open
   * outgoing call, so a softphone token cannot be used to ring any other number on our bill.
   */
  async function softphoneCall(ev: CallEvent): Promise<CallAction> {
    if (!ev.active) {
      // The call stays open for wrap-up.
      await lineClosed(ev)
      return NOTHING
    }
    // The agent asked for the next caller on hold: bridge them from the carrier's queue.
    const held = await pool.query<{ language: string }>(
      `select c.language from call_centre.calls c join call_centre.agent_presence p on p.agent_crm_id = c.agent_crm_id
       where p.client_name = $1 and c.queue = 'dequeue' and c.ended_at is null limit 1`, [ev.fromClient])
    if (held.rows[0] && env.AT_VIRTUAL_NUMBER && ev.dialledNumber && phoneTail(ev.dialledNumber) === phoneTail(env.AT_VIRTUAL_NUMBER)) {
      return { kind: 'dequeue', number: env.AT_VIRTUAL_NUMBER, name: held.rows[0].language }
    }
    const r = await pool.query<{ id: string; caller_number: string }>(
      `select c.id, c.caller_number from call_centre.calls c join call_centre.agent_presence p on p.agent_crm_id = c.agent_crm_id
       where p.client_name = $1 and c.direction = 'outbound' and c.ended_at is null order by c.started_at desc limit 1`, [ev.fromClient])
    const call = r.rows[0]
    if (!call || !ev.dialledNumber || phoneTail(ev.dialledNumber) !== phoneTail(call.caller_number)) {
      app.log.warn({ openCall: Boolean(call), dialledGiven: Boolean(ev.dialledNumber) }, 'browser call rejected')
      return { kind: 'reject' }
    }
    await pool.query('update call_centre.calls set at_session_id = $2 where id = $1', [call.id, ev.sessionId])
    return { kind: 'dial_number', number: toE164(call.caller_number), callerId: env.AT_VIRTUAL_NUMBER }
  }

  app.post(`${base}/voice`, { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!wh.authorised(req)) return reply.code(401).send({ error: 'Unauthorised' })
    const ev = wh.parseCall(req.body)
    if (!ev) {
      req.log.warn({ fields: Object.keys((req.body ?? {}) as object) }, 'voice event not understood')
      return reply.code(400).send({ error: 'Invalid event' })
    }
    const answer = async (a: CallAction) => { const r = await wh.reply({ ...a, words: wordingOf(await phoneMenu()) }, ev); return reply.type(r.contentType).send(r.body) }
    await pool.query(`insert into call_centre.webhook_heartbeat (provider, last_seen) values ($1, now())
                      on conflict (provider) do update set last_seen = now()`, [wh.heartbeatName])

    // The other person picked up: note when, for the agent's screen to start timing.
    if (ev.answered) {
      await pool.query(
        `update call_centre.calls set answered_at = clock_timestamp() where at_session_id = $1 and direction = 'outbound' and ended_at is null
           and (answered_at is null or answered_at <= started_at)`, [ev.sessionId])
      return answer(NOTHING)
    }

    // Recordings of softphone calls are saved below like any other; routing is not.
    if (ev.fromClient && (ev.active || !ev.recordingUrl)) return answer(await softphoneCall(ev))

    const created = await pool.query(
      `insert into call_centre.calls (at_session_id, direction, caller_number, queue) values ($1,$2,$3,'ivr') on conflict (at_session_id) do nothing`,
      [ev.sessionId, ev.direction, ev.callerNumber])
    const c = await pool.query<CallRow>(`select id, queue, agent_crm_id, language, disposition,
         exists (select 1 from call_centre.call_notes n where n.call_id = calls.id and n.body in ($2, $3)) as turned_away
       from call_centre.calls where at_session_id = $1`, [ev.sessionId, TURNED_AWAY, OUT_OF_HOURS])
    const call = c.rows[0]
    if (!call) return reply.code(500).send({ error: 'Call not recorded' })

    // Africa's Talking passes "&amp;" through from XML attributes untouched, so "voicemail" arrives as "amp;voicemail".
    const q = Object.fromEntries(Object.entries(req.query as Record<string, string>).map(([k, v]) => [k.replace(/^(amp;)+/, ''), v])) as { nokey?: string; voicemail?: string; missed?: string; tried?: string; queued?: string }
    if (ev.active) {
      if (q.voicemail) return answer(await voicemail(ev, call))
      // Everyone was rung and nobody answered.
      if (q.missed === 'all') return answer(call.queue === 'ringing' && !call.agent_crm_id && !ev.talkSeconds ? await noAgent(ev, call, call.language as Lang) : NOTHING)
      if (q.missed) return answer(await missed(ev, call, q.missed, (q.tried ?? q.missed).split(',')))
      if (q.queued) return answer(call.queue === 'waiting' ? await noAgent(ev, call, call.language as Lang) : NOTHING)
      if (ev.direction === 'outbound') return answer(await platformCall(ev, call))
      // The carrier asking again about a call already refused must not start the menu.
      if (call.turned_away) return answer({ kind: 'reject' })
      const refused = created.rowCount ? (await turnAway(ev, call)) ?? (await closedFor(ev, call)) : null
      if (refused) return answer(refused)
      const chose = call.queue === 'ivr' && Boolean(LANGUAGE_DIGITS[ev.dtmfDigits?.replace(/\D/g, '').charAt(0) ?? ''])
      const next = await route(ev, call, Number(q.nokey) || 0)
      return answer(chose && next.kind !== 'nothing' ? { ...next, chimeUrl: audioUrl('chosen.wav') } : next)
    }

    if (ev.fromClient) await lineClosed(ev)

    // A caller who hung up while on hold still gets called back.
    if (call.queue === 'waiting') {
      await addCallback(call, ev.callerNumber, call.language, 'Hung up while waiting')
      await stamp(pool, call.id, 'queue_left_at')
      await pool.query(`update call_centre.calls set queue = 'general', disposition = 'no_agent' where id = $1`, [call.id])
    }
    // Rang everyone and ended with nobody claiming it.
    if (call.queue === 'ringing') {
      if (!call.agent_crm_id && !ev.talkSeconds && !ev.recordingUrl) {
        await addCallback(call, ev.callerNumber, call.language, 'Nobody answered')
        await pool.query(`update call_centre.calls set disposition = 'missed' where id = $1 and disposition is null`, [call.id])
        await notify(pool, send, { category: 'sys', tone: 'ye', title: 'Nobody answered a call', body: await callerLabel(env, pool, ev.callerNumber), link: '/cb' })
      }
      await pool.query(`update call_centre.calls set queue = 'general' where id = $1`, [call.id])
    }
    // Keep why a call did not go normally with the call, where the call log shows it.
    if (ev.hangupCause && ev.hangupCause !== 'NORMAL_CLEARING') {
      await pool.query(
        `insert into call_centre.call_notes (call_id, author_crm_id, author_name, body)
         select $1, 'system', 'Phone network', $2 where not exists (select 1 from call_centre.call_notes where call_id = $1 and author_crm_id = 'system')`,
        [call.id, `Call ended: ${ev.hangupCause.toLowerCase().replace(/_/g, ' ')}`])
    }

    // Call finished. A softphone call keeps ended_at empty until the agent wraps it up.
    await pool.query('update call_centre.calls set ended_at = case when $3::boolean then ended_at else coalesce(ended_at, now()) end, cost_ngn = coalesce($2, cost_ngn) where id = $1', [call.id, ev.costNgn ?? null, Boolean(ev.fromClient)])
    // The carrier does not always carry on past a failed dial, so a call that ends with no conversation is settled here.
    if (!ev.fromClient && ev.direction === 'inbound' && call.agent_crm_id && !ev.talkSeconds && !ev.recordingUrl) {
      await pool.query(`update call_centre.agent_presence set status = 'available', idle_since = now() where agent_crm_id = $1 and status = 'busy'`, [call.agent_crm_id])
      const m = await pool.query(`update call_centre.calls set answered_at = null, disposition = 'missed' where id = $1 and disposition is null returning id`, [call.id])
      if (m.rowCount) {
        await addCallback(call, ev.callerNumber, call.language, 'Missed call')
        await notify(pool, send, { userId: call.agent_crm_id, category: 'sys', tone: 'ye', title: 'You missed a call', body: await callerLabel(env, pool, ev.callerNumber), link: '/log' })
      }
    } else if (!ev.fromClient && call.agent_crm_id) await pool.query(`update call_centre.agent_presence set status = 'acw', idle_since = now() where agent_crm_id = $1 and status = 'busy'`, [call.agent_crm_id])
    // A caller who ends a voicemail by hanging up is reported here, not to the voicemail address: it is still a message.
    const message = ev.direction === 'inbound' && !ev.fromClient && !call.agent_crm_id && (call.disposition === 'no_agent' || call.disposition === 'voicemail')
    if (ev.recordingUrl && message) { if (call.disposition !== 'voicemail') await voicemail(ev, call) }
    else if (ev.recordingUrl) await saveRecording(ev, call.id)
    return answer(NOTHING)
  })

  /** Customer replies to the rating SMS with 1 to 5; the rating lands on the call behind the most recent resolved case. */
  app.post(`${base}/sms`, async (req, reply) => {
    if (!wh.authorised(req)) return reply.code(401).send({ error: 'Unauthorised' })
    const ev = wh.parseSms(req.body)
    if (!ev) return reply.code(400).send({ error: 'Invalid event' })
    // "STOP" takes a saved contact off bulk messages. Before the database update there is nothing to mark.
    if (/^\s*(stop|unsubscribe)\s*[.!]?\s*$/i.test(ev.text) && phoneTail(ev.from).length >= 7) {
      await pool.query('update call_centre.contacts set sms_opt_out = true, updated_at = now() where phone_tail = $1', [phoneTail(ev.from)])
        .catch((e: unknown) => { if (!['42P01', '42703'].includes((e as { code?: string }).code ?? '')) throw e })
      return reply.code(204).send()
    }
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
