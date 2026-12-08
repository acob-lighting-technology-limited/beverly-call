/** Everything the app sends through a carrier. A different carrier only needs another implementation (see telephony/index.ts). */
export interface CommunicationsProvider {
  readonly configured: boolean
  sendSms(to: string, text: string): Promise<{ ref: string | null; status: string }>
  makeCall(from: string, to: string): Promise<{ ref: string | null }>
  webrtcToken(clientName: string, ttlSeconds: number): Promise<{ token: string; clientName: string }>
  /** Move the audio of a live two-party call. `to` is a number or a browser phone name; `leg` is the side being replaced. */
  transferCall?(sessionId: string, to: { number: string } | { clientName: string }, leg: 'caller' | 'callee'): Promise<void>
}

export class ProviderUnavailable extends Error {}

/** Normalises Nigerian numbers to E.164: 0803... -> +234803... */
export function toE164(n: string): string {
  const d = n.replace(/[^\d+]/g, '')
  if (d.startsWith('+')) return d
  if (d.startsWith('234')) return `+${d}`
  if (d.startsWith('0')) return `+234${d.slice(1)}`
  return `+${d}`
}
