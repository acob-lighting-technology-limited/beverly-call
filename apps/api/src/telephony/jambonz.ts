import { z } from 'zod'
import type { LanguageCode } from '@beverly-call/shared'
import type { Env } from '../config/env.js'
import type { FetchLike } from '../beverly/beverly-auth.js'
import { PROMPTS, promptAudio, said, type PromptAudio } from '../routing/ivr.js'
import { ProviderUnavailable, toE164, type CommunicationsProvider } from './provider.js'
import { secretFrom, secretMatches, type CallAction, type CallEvent, type Carrier, type CarrierWebhooks } from './carrier.js'

/**
 * Jambonz (self-hosted or jambonz.cloud). Like Africa's Talking it answers in the HTTP response, but with a JSON
 * array of verbs instead of XML. TODO(debt): field names and verbs follow Jambonz's public docs from memory and must
 * be checked against a running instance before go-live:
 *  - application webhook body (call_sid, direction, from, call_status, digits, reason, duration)
 *  - verbs: say, gather, dial (target type "user"), hangup
 *  - Recording is configured on the Jambonz account (record all calls), not in the verbs, and the file is not named
 *    in the webhook. Recordings need a separate ingest step before the recordings tab works on this carrier.
 *  - Jambonz has no SMS. Set SMS_PROVIDER to send texts elsewhere.
 *  - Agent softphones register as SIP users over WSS, so there is no capability token to mint (see webrtcToken).
 */
const rawEvent = z.object({
  call_sid: z.string().min(1),
  direction: z.enum(['inbound', 'outbound']).default('inbound'),
  from: z.string().min(3).max(32),
  call_status: z.string().max(32).optional(),
  duration: z.coerce.number().int().min(0).default(0),
  digits: z.string().max(8).optional(),
  reason: z.string().max(32).optional(),
})
const ENDED = new Set(['completed', 'failed', 'busy', 'no-answer'])

export function parseCallEvent(body: unknown): CallEvent | null {
  const p = rawEvent.safeParse(body)
  if (!p.success) return null
  const e = p.data
  return {
    sessionId: e.call_sid, active: !ENDED.has(e.call_status ?? ''), direction: e.direction, callerNumber: e.from,
    durationSeconds: e.duration, dtmfDigits: e.digits || undefined, gatherTimedOut: e.reason === 'timeout' && !e.digits,
  }
}

type Verb = Record<string, unknown>

export function renderAction(a: CallAction, ev: CallEvent, agentDomain: string | undefined, audio?: PromptAudio): Verb[] {
  const speak = (key: 'hold' | 'noAgent', language?: LanguageCode): Verb => {
    const how = said(audio, a.words, key, language)
    return 'url' in how ? { verb: 'play', url: how.url } : { verb: 'say', text: how.text }
  }
  const menu = said(audio, a.words, 'menu')
  switch (a.kind) {
    case 'language_menu':
      if (ev.gatherTimedOut) return [{ verb: 'say', text: PROMPTS.noChoice }, { verb: 'hangup' }]
      return [
        ...(a.notice ? [{ verb: 'say', text: a.notice }] : []),
        { verb: 'gather', input: ['digits'], numDigits: 1, timeout: 10, actionHook: a.callbackUrl, ...('url' in menu ? { play: { url: menu.url } } : { say: { text: menu.text } }) },
        { verb: 'say', text: PROMPTS.noChoice }, { verb: 'hangup' },
      ]
    case 'dial_agent':
      return [
        speak('hold', a.language),
        { verb: 'dial', answerOnBridge: true, ...(a.callerId ? { callerId: a.callerId } : {}), target: [{ type: 'user', name: agentDomain ? `${a.clientName}@${agentDomain}` : a.clientName }] },
      ]
    case 'dial_number':
      return [{ verb: 'dial', answerOnBridge: true, ...(a.callerId ? { callerId: a.callerId } : {}), target: [{ type: 'phone', number: a.number }] }]
    case 'closed':
      return [{ verb: 'say', text: a.text }, { verb: 'hangup' }]
    case 'reject':
      return [{ verb: 'hangup' }]
    // Jambonz is not asked to hold or record messages (canHold is unset); these keep the switch complete.
    case 'queue': case 'dequeue': case 'voicemail': case 'thanks':
      return []
    case 'no_agent':
      return [speak('noAgent', a.language), { verb: 'hangup' }]
    case 'nothing':
      return []
  }
}

export function jambonzWebhooks(env: Env, secret: string | undefined): CarrierWebhooks {
  return {
    id: 'jambonz',
    heartbeatName: 'jambonz',
    authorised: (req) => secretMatches(secretFrom(req), secret),
    parseCall: parseCallEvent,
    parseSms: () => null,
    reply: async (action, ev) => ({ contentType: 'application/json', body: JSON.stringify(renderAction(action, ev, env.JAMBONZ_AGENT_DOMAIN, promptAudio(env.PROMPT_AUDIO_URL, env.PROMPT_AUDIO_FILES))) }),
  }
}

export function jambonzProvider(env: Env, f: FetchLike = fetch): CommunicationsProvider {
  const base = env.JAMBONZ_API_URL?.replace(/\/$/, ''), account = env.JAMBONZ_ACCOUNT_SID, key = env.JAMBONZ_API_KEY, app = env.JAMBONZ_APPLICATION_SID
  const configured = Boolean(base && account && key && app)
  return {
    configured,
    async sendSms() { throw new ProviderUnavailable('Jambonz does not send SMS. Set SMS_PROVIDER.') },
    async makeCall(from, to) {
      if (!base || !account || !key || !app) throw new ProviderUnavailable('Carrier credentials are not configured')
      const r = await f(`${base}/v1/Accounts/${account}/Calls`, {
        method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ application_sid: app, from: toE164(from), to: { type: 'phone', number: toE164(to) } }),
      })
      if (!r.ok) throw new ProviderUnavailable(`Call failed (${r.status})`)
      const body = (await r.json()) as { sid?: string }
      return { ref: body.sid ?? null }
    },
    async webrtcToken() { throw new ProviderUnavailable('Jambonz softphones register as SIP users over WSS; there is no token to request. TODO(debt): return SIP credentials here and have the softphone register with them.') },
  }
}

export function jambonz(env: Env, secret: string | undefined, f: FetchLike = fetch): Carrier {
  return { provider: jambonzProvider(env, f), webhooks: jambonzWebhooks(env, secret) }
}
