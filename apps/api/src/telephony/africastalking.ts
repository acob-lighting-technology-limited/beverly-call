import { z } from 'zod'
import type { LanguageCode } from '@beverly-call/shared'
import type { Env } from '../config/env.js'
import type { FetchLike } from '../beverly/beverly-auth.js'
import { PROMPTS, promptAudio, recordingFor, said, type PromptAudio } from '../routing/ivr.js'
import { ProviderUnavailable, toE164, type CommunicationsProvider } from './provider.js'
import { secretFrom, secretMatches, type CallAction, type CallEvent, type Carrier, type CarrierWebhooks, type SmsEvent } from './carrier.js'

/** Africa's Talking: form-encoded callbacks in, XML replies out, REST for SMS, calls and WebRTC tokens. */
const rawEvent = z.object({
  sessionId: z.string().min(1),
  // Event notifications carry a call state and may leave out isActive.
  isActive: z.enum(['0', '1']).optional(),
  callSessionState: z.string().max(32).optional().catch(undefined),
  direction: z.preprocess((v) => (typeof v === 'string' ? v.toLowerCase() : v), z.enum(['inbound', 'outbound']).default('inbound')),
  // A browser softphone appears here as <username>.<clientName>, longer than a phone number.
  callerNumber: z.string().min(3).max(80),
  clientDialedNumber: z.string().max(80).optional(),
  durationInSeconds: z.coerce.number().int().min(0).default(0),
  // AT sends an empty string when nothing was recorded.
  recordingUrl: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional().catch(undefined)),
  hangupCause: z.string().max(64).optional(),
  dialDurationInSeconds: z.coerce.number().int().min(0).optional().catch(undefined),
  dtmfDigits: z.string().max(8).optional().catch(undefined),
  amount: z.string().max(32).optional(),
})

/** "NGN 3.5000" or "3.5" -> 3.5. Returns undefined for other currencies or junk. */
export function parseAmount(raw?: string): number | undefined {
  if (!raw) return undefined
  const m = /^(?:NGN\s*)?(\d+(?:\.\d+)?)$/i.exec(raw.trim())
  return m ? Number(m[1]) : undefined
}

export function parseCallEvent(body: unknown, username?: string): CallEvent | null {
  const p = rawEvent.safeParse(body)
  if (!p.success) return null
  const e = p.data
  const answered = /^(bridged|answered)$/i.test(e.callSessionState ?? '') && e.isActive !== '0'
  if (e.isActive === undefined && !answered) return null
  const prefix = username ? `${username}.` : null
  const fromClient = prefix && e.callerNumber.toLowerCase().startsWith(prefix.toLowerCase()) ? e.callerNumber.slice(prefix.length) : undefined
  return {
    ...(fromClient ? { fromClient, dialledNumber: e.clientDialedNumber } : {}),
    sessionId: e.sessionId, active: e.isActive !== '0', ...(answered ? { answered } : {}), direction: e.direction, callerNumber: e.callerNumber,
    durationSeconds: e.durationInSeconds, recordingUrl: e.recordingUrl, dtmfDigits: e.dtmfDigits, costNgn: parseAmount(e.amount),
    hangupCause: e.hangupCause || undefined, talkSeconds: e.dialDurationInSeconds,
  }
}

const rawSms = z.object({ from: z.string().min(3).max(32), text: z.string().max(500), id: z.string().optional() })
export function parseSmsEvent(body: unknown): SmsEvent | null {
  const p = rawSms.safeParse(body)
  return p.success ? { from: p.data.from, text: p.data.text } : null
}

const XML = '<?xml version="1.0" encoding="UTF-8"?>'
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)

/** The CallAction as Africa's Talking voice XML. */
export function renderAction(a: CallAction, username?: string, audio?: PromptAudio): string {
  const body = render(a, username, audio)
  return a.chimeUrl ? body.replace('<Response>', () => `<Response><Play url="${esc(a.chimeUrl!)}"/>`) : body
}

function render(a: CallAction, username?: string, audio?: PromptAudio): string {
  const speak = (key: 'menu' | 'hold' | 'waiting' | 'noAgent' | 'voicemail' | 'thanks', language?: LanguageCode): string => {
    const how = said(audio, a.words, key, language)
    return 'url' in how ? `<Play url="${esc(how.url)}"/>` : `<Say>${esc(how.text)}</Say>`
  }
  const ringback = (language?: LanguageCode, fallback?: string): string => {
    const url = recordingFor(audio, 'ringback', language) ?? fallback
    return url ? ` ringbackTone="${esc(url)}"` : ''
  }
  switch (a.kind) {
    case 'language_menu':
      return `${XML}<Response><GetDigits timeout="8" numDigits="1" callbackUrl="${esc(a.callbackUrl)}">${a.notice ? `<Say>${esc(a.notice)}</Say>` : ''}${speak('menu')}</GetDigits>${a.fallbackUrl ? `<Redirect>${esc(a.fallbackUrl)}</Redirect>` : `<Say>${PROMPTS.noChoice}</Say>`}</Response>`
    case 'dial_agent':
      // After a key press the tone is the answer: ring the agent at once, with no more talking.
      return `${XML}<Response>${a.chimeUrl ? '' : speak('hold', a.language)}<Dial phoneNumbers="${esc((a.clientNames ?? [a.clientName]).map((c) => (username ? `${username}.${c}` : c)).join(','))}" record="true"${a.callerId ? ` callerId="${esc(a.callerId)}"` : ''}${ringback(a.language, a.ringbackUrl)}/>${a.missedUrl ? `<Redirect>${esc(a.missedUrl)}</Redirect>` : ''}</Response>`
    case 'queue': {
      const music = recordingFor(audio, 'queue', a.language)
      // A language with only a "hold" recording keeps hearing it, rather than English text-to-speech.
      const prompt = !a.words?.waiting && !recordingFor(audio, 'waiting', a.language) && recordingFor(audio, 'hold', a.language) && a.language !== 'en' ? 'hold' : 'waiting'
      return `${XML}<Response>${speak(prompt, a.language)}<Enqueue name="${esc(a.name)}" maxQueueTime="120"${music ? ` holdMusic="${esc(music)}"` : ''}/><Redirect>${esc(a.timeoutUrl)}</Redirect></Response>`
    }
    case 'dequeue':
      return `${XML}<Response><Dequeue name="${esc(a.name)}" phoneNumber="${esc(a.number)}"/></Response>`
    case 'voicemail':
      return `${XML}<Response><Record finishOnKey="#" maxLength="120" timeout="10" trimSilence="true" playBeep="true" callbackUrl="${esc(a.callbackUrl)}">${speak('voicemail', a.language)}</Record></Response>`
    case 'thanks':
      return `${XML}<Response>${speak('thanks', a.language)}</Response>`
    case 'dial_number':
      return `${XML}<Response><Dial phoneNumbers="${esc(a.number)}" record="true"${a.callerId ? ` callerId="${esc(a.callerId)}"` : ''}/></Response>`
    case 'closed':
      return `${XML}<Response><Say>${esc(a.text)}</Say></Response>`
    case 'reject':
      return `${XML}<Response><Reject/></Response>`
    case 'no_agent':
      return `${XML}<Response>${speak('noAgent', a.language)}</Response>`
    case 'nothing':
      return `${XML}<Response></Response>`
  }
}

export function africasTalkingWebhooks(secret: string | undefined, username?: string, audio?: PromptAudio): CarrierWebhooks {
  return {
    id: 'at',
    heartbeatName: 'africastalking',
    canHold: true,
    authorised: (req) => secretMatches(secretFrom(req), secret),
    parseCall: (body) => parseCallEvent(body, username),
    parseSms: parseSmsEvent,
    reply: async (action) => ({ contentType: 'text/xml', body: renderAction(action, username, audio) }),
  }
}

/**
 * Africa's Talking REST. TODO(debt): endpoints and payloads follow AT's public docs from memory and must be
 * verified against the live account (sandbox first) before go-live: messaging v1, voice call, WebRTC capability token.
 */
export function africasTalkingProvider(env: Env, f: FetchLike = fetch): CommunicationsProvider {
  const key = env.AT_API_KEY
  const user = env.AT_USERNAME
  const configured = Boolean(key && user)
  const need = (): { key: string; user: string } => {
    if (!key || !user) throw new ProviderUnavailable('Carrier credentials are not configured')
    return { key, user }
  }
  const form = (o: Record<string, string>) => new URLSearchParams(o).toString()
  return {
    configured,
    async sendSms(to, text) {
      const c = need()
      const r = await f('https://api.africastalking.com/version1/messaging', {
        method: 'POST', headers: { apiKey: c.key, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: form({ username: c.user, to: toE164(to), message: text, ...(env.AT_VIRTUAL_NUMBER ? { from: env.AT_VIRTUAL_NUMBER } : {}) }),
      })
      if (!r.ok) throw new ProviderUnavailable(`SMS failed (${r.status})`)
      const body = (await r.json()) as { SMSMessageData?: { Message?: string; Recipients?: { messageId?: string; status?: string }[] } }
      const rec = body.SMSMessageData?.Recipients?.[0]
      // The request can succeed while the text is refused (InsufficientBalance, InvalidSenderId, UserInBlacklist).
      if (rec?.status && rec.status !== 'Success') throw new ProviderUnavailable(`SMS not sent: ${rec.status}`)
      if (!rec && body.SMSMessageData?.Recipients) throw new ProviderUnavailable(`SMS not sent: ${body.SMSMessageData.Message ?? 'refused'}`)
      return { ref: rec?.messageId ?? null, status: rec?.status ?? 'Sent' }
    },
    async makeCall(from, to) {
      const c = need()
      const r = await f('https://voice.africastalking.com/call', {
        method: 'POST', headers: { apiKey: c.key, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: form({ username: c.user, from: toE164(from), to: toE164(to) }),
      })
      if (!r.ok) throw new ProviderUnavailable(`Call failed (${r.status})`)
      const body = (await r.json()) as { entries?: { sessionId?: string; status?: string }[]; errorMessage?: string }
      const entry = body.entries?.[0]
      // The request can succeed while the call is refused (InsufficientCredit, InvalidPhoneNumber, DestinationNotSupported).
      if (!entry || (entry.status && entry.status !== 'Queued')) throw new ProviderUnavailable(`Call not placed: ${entry?.status ?? body.errorMessage ?? 'no reply'}`)
      return { ref: entry.sessionId ?? null }
    },
    async transferCall(sessionId, to, callLeg) {
      const c = need()
      const phoneNumber = 'number' in to ? toE164(to.number) : `${c.user}.${to.clientName}`
      const r = await f('https://voice.africastalking.com/callTransfer', {
        method: 'POST', headers: { apiKey: c.key, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: form({ sessionId, phoneNumber, callLeg }),
      })
      const text = await r.text()
      if (!r.ok || !/success/i.test(text)) throw new ProviderUnavailable(`Transfer failed (${r.status})`)
    },
    async webrtcToken(clientName, ttlSeconds) {
      const c = need()
      const r = await f('https://webrtc.africastalking.com/capability-token/request', {
        method: 'POST', headers: { apiKey: c.key, 'content-type': 'application/json' },
        body: JSON.stringify({ username: c.user, clientName, phoneNumber: env.AT_VIRTUAL_NUMBER, incoming: true, outgoing: true, expire: `${ttlSeconds}s` }),
      })
      if (!r.ok) throw new ProviderUnavailable(`Token request failed (${r.status})`)
      const body = (await r.json()) as { token?: string; clientName?: string }
      if (!body.token) throw new ProviderUnavailable('No token returned')
      return { token: body.token, clientName: body.clientName ?? clientName }
    },
  }
}

export function africasTalking(env: Env, secret: string | undefined, f: FetchLike = fetch): Carrier {
  return { provider: africasTalkingProvider(env, f), webhooks: africasTalkingWebhooks(secret, env.AT_USERNAME, promptAudio(env.PROMPT_AUDIO_URL, env.PROMPT_AUDIO_FILES)) }
}
