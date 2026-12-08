/**
 * Africa's Talking's browser library ignores error replies: a refused call stays on "Calling…" with nothing shown.
 * This listens to the same connection and reports what the phone service actually said. It reads only event names,
 * codes and reasons, never the token or the audio setup.
 */
export interface PhoneReply { event?: string; code?: string; reason?: string; failed: boolean }

const text = (v: unknown): string | undefined => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 200) : undefined)

/** The meaning of one message from the phone service, or null when it carries no event and no error. */
export function readReply(raw: string): PhoneReply | null {
  let root: unknown
  try { root = JSON.parse(raw) } catch { return null }
  // The gateway closing the line: no event inside, so the library says nothing to us.
  const top = root as { response?: unknown; reason?: unknown } | null
  if (top && (top.response === 'hangup' || top.response === 'webrtcup')) return { event: top.response, reason: text(top.reason), failed: false }
  const queue: unknown[] = [root]
  while (queue.length) {
    const o = queue.shift()
    if (!o || typeof o !== 'object') continue
    const x = o as Record<string, unknown>
    if (x.error) {
      const e = (typeof x.error === 'object' ? x.error : {}) as Record<string, unknown>
      return { failed: true, code: text(e.code ?? x.error_code), reason: text(e.reason ?? x.error) }
    }
    const r = x.result as Record<string, unknown> | undefined
    if (r && typeof r === 'object' && typeof r.event === 'string') {
      return { event: r.event, code: text(r.code), reason: text(r.reason), failed: r.event === 'registration_failed' }
    }
    queue.push(...Object.entries(x).filter(([k]) => k !== 'jsep').map(([, v]) => v))
  }
  return null
}

let listener: (r: PhoneReply) => void = () => {}
let installed = false

/** Where a call got to, for when the service never replies: was it sent, and was the connection still open. */
export const line = { callSent: false, socket: null as WebSocket | null }

/** Call before the library connects. */
export function tapPhoneService(onReply: (r: PhoneReply) => void): void {
  listener = onReply
  if (installed || typeof WebSocket === 'undefined') return
  installed = true
  const Native = WebSocket
  globalThis.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      if (!String(url).includes('africastalking.com')) return
      line.socket = this
      this.addEventListener('message', (m) => { const r = typeof m.data === 'string' ? readReply(m.data) : null; if (r) listener(r) })
    }
    override send(data: Parameters<WebSocket['send']>[0]): void {
      // Only the name of the request is looked at.
      if (this === line.socket && typeof data === 'string' && data.includes('"request":"call"')) line.callSent = true
      super.send(data)
    }
  }
}
