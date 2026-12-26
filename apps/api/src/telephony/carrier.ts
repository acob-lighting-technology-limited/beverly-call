import { timingSafeEqual } from 'node:crypto'
import type { LanguageCode } from '@beverly-call/shared'
import type { Wording } from '../routing/ivr.js'
import type { CommunicationsProvider } from './provider.js'

/**
 * The carrier seam. Two halves, both swappable:
 *  - `provider` is outbound: send an SMS, place a call, mint a softphone token (see CommunicationsProvider).
 *  - `webhooks` is inbound: authenticate and parse the carrier's callbacks into neutral events, and turn the
 *    routing decision (a CallAction) back into whatever the carrier expects as the reply.
 * webhook-routes.ts talks only to these neutral types. It never sees XML, JSON verbs or a carrier field name.
 */

/** One voice callback, in the app's own terms. */
/** The call note written when the carrier ends a browser call. */
export const LINE_CLOSED = 'The phone network ended the call'

export interface CallEvent {
  sessionId: string
  active: boolean
  direction: 'inbound' | 'outbound'
  /** The carrier reports that the person dialled has picked up. A notice only: no call instructions are expected. */
  answered?: boolean
  callerNumber: string
  durationSeconds: number
  recordingUrl?: string
  dtmfDigits?: string
  costNgn?: number
  /** The caller was asked to press a digit and the carrier reports silence. Lets a carrier that re-posts on timeout end the call instead of looping the menu. */
  gatherTimedOut?: boolean
  /** Set when the call was placed by one of our browser softphones: its client name, and the number it asked for. */
  fromClient?: string
  dialledNumber?: string
  /** Final report only: why the call ended, and how long the agent leg was connected. */
  hangupCause?: string
  talkSeconds?: number
}

/** An incoming text message. */
export interface SmsEvent { from: string; text: string }

/** What the routing logic wants the carrier to do next. */
export type CallAction = {
  /** Played first, to tell the caller their key press was heard. */
  chimeUrl?: string
  /** The admin's own wording for any message in this reply. */
  words?: Wording
} & (
  | { kind: 'language_menu'; callbackUrl: string; fallbackUrl?: string; /** Spoken before the menu. */ notice?: string }
  | { kind: 'dial_agent'; clientName: string; /** Ring all of these at once; the first to answer takes the call. */ clientNames?: string[]; callerId?: string; language?: LanguageCode; missedUrl?: string; ringbackUrl?: string }
  | { kind: 'queue'; name: string; language?: LanguageCode; timeoutUrl: string }
  | { kind: 'dequeue'; number: string; name: string }
  | { kind: 'voicemail'; callbackUrl: string; language?: LanguageCode }
  | { kind: 'thanks'; language?: LanguageCode }
  | { kind: 'dial_number'; number: string; callerId?: string }
  | { kind: 'no_agent'; language?: LanguageCode }
  | { kind: 'reject' }
  /** Outside opening hours: say this and end the call. */
  | { kind: 'closed'; text: string }
  | { kind: 'nothing' }
)

/** The HTTP answer for the carrier. */
export interface WebhookReply { contentType: string; body: string }

export interface WebhookRequest { headers: Record<string, unknown>; query: unknown }

export interface CarrierWebhooks {
  /** URL segment: routes are mounted at /api/webhooks/<id>/voice and /api/webhooks/<id>/sms. */
  readonly id: string
  /** Value stored in call_centre.webhook_heartbeat.provider. */
  readonly heartbeatName: string
  /** The carrier can hold callers in a queue, take voicemail and carry on when an agent does not answer. */
  readonly canHold?: boolean
  /** Shared secret (or signature) check. Webhooks are refused when this returns false. */
  authorised(req: WebhookRequest): boolean
  parseCall(body: unknown): CallEvent | null
  /** Carriers without inbound SMS return null; the SMS route then answers 400. */
  parseSms(body: unknown): SmsEvent | null
  /**
   * Turn the routing decision into the carrier's reply. Carriers that answer in the HTTP response (Africa's Talking
   * XML, Jambonz JSON) just render it. A carrier driven by API commands (Infobip Calls) would issue those commands
   * here and return an empty 200.
   */
  reply(action: CallAction, ev: CallEvent): Promise<WebhookReply>
}

export interface Carrier {
  provider: CommunicationsProvider
  webhooks: CarrierWebhooks
}

/** Constant-time check of the shared secret. */
export function secretMatches(given: string | undefined, expected: string | undefined): boolean {
  if (!given || !expected) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Secret from the `x-webhook-secret` header or the `?secret=` query, the two ways carriers can be told to send it. */
export function secretFrom(req: WebhookRequest): string | undefined {
  return (req.headers['x-webhook-secret'] as string | undefined) ?? (req.query as { secret?: string } | null)?.secret
}

/** A rating reply is a single digit 1 to 5, optionally with spaces or a full stop. */
export function parseRating(text: string): number | null {
  const m = /^\s*([1-5])\s*\.?\s*$/.exec(text)
  return m ? Number(m[1]) : null
}
