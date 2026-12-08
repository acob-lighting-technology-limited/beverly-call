import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '@/lib/api'
import { tapPhoneService, type PhoneReply } from '@/lib/phone-tap'

/** `+234…` form the carrier dials: 0803… and 234803… both become +234803…. */
export function toDialable(n: string): string {
  const d = n.replace(/[^\d+]/g, '')
  if (d.startsWith('+')) return d
  if (d.startsWith('234')) return `+${d}`
  if (d.startsWith('0')) return `+234${d.slice(1)}`
  return `+${d}`
}

const RETRY_MS = [2_000, 10_000, 30_000, 60_000]
/** The SDK can fail without raising any event (it throws inside its own close handler), so silence counts as failure. */
const READY_TIMEOUT_MS = 15_000
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=='

/** The phone service must acknowledge a call within this time, or the call never left. */
const DIAL_ACK_MS = 20_000

/**
 * The agent's phone in the browser (Africa's Talking WebRTC client). It lives in a store, not a screen, so a call rings
 * wherever the agent is. Audio is handled by the carrier's SDK; this tracks what is happening and passes controls on.
 */
export const useSoftphone = defineStore('softphone', () => {
  const state = ref<'off' | 'connecting' | 'ready' | 'unavailable'>('off')
  /** Who is ringing, until answered or ended. */
  const ringing = ref<string | null>(null)
  const dialling = ref(false)
  const connected = ref(false)
  /** Goes up each time a call that had audio, or that we placed, ends. The call screen watches it to open wrap-up. */
  const ended = ref(0)
  const busy = computed(() => !!ringing.value || dialling.value || connected.value)

  let client: AtClient | null = null
  let wanted = false
  let attempts = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let watchdog: ReturnType<typeof setTimeout> | undefined

  /** Why the last call could not be made, in words to show the agent. */
  const failure = ref<string | null>(null)
  let ack: ReturnType<typeof setTimeout> | undefined

  function reset(): void { clearTimeout(ack); ringing.value = null; dialling.value = false; connected.value = false }

  /** Keeps the phone service's answer with the call, so a failure can be read afterwards in the call log. */
  function report(stage: string, r?: Partial<PhoneReply>): void {
    void api('/softphone/report', { method: 'POST', body: JSON.stringify({ stage, code: r?.code, reason: r?.reason }) })?.catch?.(() => undefined)
  }
  function failDial(r: Partial<PhoneReply>): void {
    if (!dialling.value) return
    failure.value = `The call did not go through: ${r.reason ?? 'no answer from the phone service'}${r.code ? ` (${r.code})` : ''}`
    report('call_failed', r)
    try { client?.hangup() } catch { /* nothing to hang up */ }
    reset()
  }
  function heard(r: PhoneReply): void {
    if (r.event === 'calling' || r.event === 'progress' || r.event === 'accepted') clearTimeout(ack)
    if (r.failed && r.event === 'registration_failed') report('registration_failed', r)
    else if (r.failed) failDial(r)
    else if (r.event === 'hangup' && dialling.value && !connected.value) failDial(r)
  }

  function drop(): void {
    generation++
    clearTimeout(retry)
    clearTimeout(watchdog)
    try { client?.destroy?.() } catch { /* already closed */ }
    client = null
    reset()
  }

  /** The token expires and the socket can close: ask for a new token and start again, backing off. */
  function reconnect(): void {
    drop()
    if (!wanted) return
    state.value = 'unavailable'
    retry = setTimeout(() => void connect(), RETRY_MS[Math.min(attempts++, RETRY_MS.length - 1)])
  }

  async function connect(): Promise<void> {
    const mine = ++generation
    if (!attempts) state.value = 'connecting' // while retrying it stays 'unavailable', so the warning does not flicker
    try {
      const { token } = await api<{ token: string }>('/softphone/token')
      const sdk = await import('africastalking-client')
      tapPhoneService(heard)
      if (mine !== generation || !wanted) return
      const c = new (sdk.default ?? sdk).Client(token, { sounds: { ringing: SILENCE } })
      client = c
      watchdog = setTimeout(() => { if (mine === generation) reconnect() }, READY_TIMEOUT_MS)
      const on = (name: string, fn: (p?: { from?: string }) => void) => c.on(name, (p) => { if (mine === generation) fn(p) }, false)
      on('ready', () => { clearTimeout(watchdog); attempts = 0; state.value = 'ready' })
      on('notready', reconnect)
      on('offline', reconnect)
      on('closed', reconnect)
      on('incomingcall', (p) => { ringing.value = p?.from ?? 'Unknown caller' })
      on('calling', () => { dialling.value = true })
      on('callaccepted', () => { clearTimeout(ack); ringing.value = null; dialling.value = false; connected.value = true })
      on('hangup', () => { const had = connected.value || dialling.value; reset(); if (had) ended.value++ })
    } catch {
      if (mine === generation) reconnect()
    }
  }

  function start(): void { if (wanted) return; wanted = true; attempts = 0; void connect() }
  function stop(): void { wanted = false; drop(); state.value = 'off' }

  const call = (number: string): boolean => {
    if (!client || state.value !== 'ready' || busy.value) return false
    dialling.value = true
    failure.value = null
    ack = setTimeout(() => failDial({}), DIAL_ACK_MS)
    client.call(toDialable(number))
    return true
  }
  const answer = (): void => client?.answer()
  const hangup = (): void => { if (busy.value) client?.hangup() }
  const setMuted = (v: boolean): void => { if (connected.value) { if (v) client?.mute(); else client?.unmute() } }
  const setHeld = (v: boolean): void => { if (connected.value) { if (v) client?.hold(); else client?.unhold() } }
  const dtmf = (k: string): void => { if (connected.value) client?.dtmf(k) }

  return { failure, state, ringing, dialling, connected, ended, busy, start, stop, call, answer, hangup, setMuted, setHeld, dtmf }
})
