import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '@/lib/api'
import { line, tapPhoneService, type PhoneReply } from '@/lib/phone-tap'
import { listenForAnswer, phonePeer, tapRemoteAudio } from '@/lib/answer-detect'
import { createAudioWatch, FAULT_TEXT, readAudio, SAMPLE_MS } from '@/lib/audio-health'
import { startRingback, stopRingback } from '@/lib/ringtone'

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
/** A network that rings does so within this long of opening the line (its tones are up to 4 s apart). */
export const NETWORK_RING_MS = 5_000
/** An answered call must be on the line within this time. */
const ANSWER_MS = 10_000

/**
 * An outgoing call as the agent sees it. `open` means the phone service has opened the audio line but nobody has picked up
 * yet. It becomes `answered` by itself: when the carrier reports it, or when a voice is heard on the line.
 */
export interface Outgoing {
  number: string
  stage: 'calling' | 'ringing' | 'open' | 'answered' | 'ended' | 'failed'
  startedAt: number
  answeredAt: number | null
  minimised: boolean
}

/**
 * The agent's phone in the browser (Africa's Talking WebRTC client). It lives in a store, not a screen, so a call rings
 * wherever the agent is. Audio is handled by the carrier's SDK; this tracks what is happening and passes controls on.
 */
export const useSoftphone = defineStore('softphone', () => {
  const state = ref<'off' | 'connecting' | 'ready' | 'unavailable'>('off')
  /** Who is ringing, until answered or ended. */
  const ringing = ref<string | null>(null)
  const dialling = ref(false)
  /** Answer was pressed and the line is not open yet. */
  const answering = ref(false)
  let answerTimer: ReturnType<typeof setTimeout> | undefined
  let lastReply = ''
  const connected = ref(false)
  /** When the audio line opened: an incoming call's talk time counts from here. */
  const connectedAt = ref<number | null>(null)
  /** Goes up each time a call that had audio, or that we placed, ends. The call screen watches it to open wrap-up. */
  const ended = ref(0)
  const busy = computed(() => !!ringing.value || dialling.value || connected.value)

  const outgoing = ref<Outgoing | null>(null)
  /** The last outgoing call ended before anyone was marked as answering, so wrap-up suggests "No answer". */
  const unanswered = ref(false)
  const muted = ref(false)
  const held = ref(false)

  let client: AtClient | null = null
  let wanted = false
  let attempts = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let watchdog: ReturnType<typeof setTimeout> | undefined

  /** Why the last call could not be made, in words to show the agent. */
  const failure = ref<string | null>(null)
  let ack: ReturnType<typeof setTimeout> | undefined

  /** Set while only one side of the call can be heard. */
  const audioWarning = ref<string | null>(null)
  let health: ReturnType<typeof setInterval> | undefined
  const stopHealth = (): void => { clearInterval(health); health = undefined; audioWarning.value = null }
  /** Runs once two people are talking: ringing and hold are quiet on purpose. */
  function watchHealth(): void {
    stopHealth()
    let watch = createAudioWatch()
    const told = new Set<string>()
    health = setInterval(() => {
      const peer = phonePeer()
      if (!peer || !connected.value) return
      // Muted or held, silence is expected: start the count again afterwards.
      if (muted.value || held.value) { watch = createAudioWatch(); audioWarning.value = null; return }
      void readAudio(peer).then((s) => {
        if (!s || !health) return
        const fault = watch(s)
        audioWarning.value = fault ? FAULT_TEXT[fault] : null
        if (fault && !told.has(fault)) { told.add(fault); report('one_way_audio', { reason: fault === 'no_caller' ? 'no sound from the caller' : 'the agent microphone is silent' }) }
      }).catch(() => undefined)
    }, SAMPLE_MS)
  }

  let stopListening: (() => void) | null = null
  let poll: ReturnType<typeof setInterval> | undefined
  let ownRing: ReturnType<typeof setTimeout> | undefined
  const unwatch = (): void => { stopListening?.(); stopListening = null; clearInterval(poll); clearTimeout(ownRing) }
  /**
   * Waits for the pick-up (the sound on the line, or the carrier telling the server) and for the end of the call, which
   * the phone service does not always tell the browser.
   */
  function watchForAnswer(): void {
    unwatch()
    // One ring only: the network's own when it sends one. Ours is for a line that stays silent.
    ownRing = setTimeout(startRingback, NETWORK_RING_MS)
    stopListening = listenForAnswer(() => markAnswered(), (sound) => {
      if (sound === 'silence') return
      clearTimeout(ownRing)
      stopRingback()
    })
    poll = setInterval(() => {
      const mine = outgoing.value?.startedAt
      void api<{ answeredAt?: string | null; lineEnded?: boolean } | null>('/calls/active')
        ?.then((c) => {
          if (!c || outgoing.value?.startedAt !== mine) return
          if (c.answeredAt) markAnswered()
          if (c.lineEnded) hangup()
        })
        .catch(() => undefined)
    }, 1500)
  }
  function reset(): void { unwatch(); stopHealth(); stopRingback(); clearTimeout(ack); clearTimeout(answerTimer); answering.value = false; ringing.value = null; dialling.value = false; connected.value = false; muted.value = false; held.value = false }
  const stage = (s: Outgoing['stage']): void => { if (outgoing.value) outgoing.value = { ...outgoing.value, stage: s } }

  /** Keeps the phone service's answer with the call, so a failure can be read afterwards in the call log. */
  function report(stage: string, r?: Partial<PhoneReply>): void {
    void api('/softphone/report', { method: 'POST', body: JSON.stringify({ stage, code: r?.code, reason: r?.reason }) })?.catch?.(() => undefined)
  }
  function failDial(r: Partial<PhoneReply> & { detail?: string }): void {
    if (!dialling.value) return
    failure.value = `The call did not go through: ${r.reason ?? 'no answer from the phone service'}${r.code ? ` (${r.code})` : ''}`
    report('call_failed', r.detail ? { ...r, reason: r.detail } : r)
    unanswered.value = true
    stage('failed')
    try { client?.hangup() } catch { /* nothing to hang up */ }
    reset()
  }
  /** The audio line is open: an answered incoming call, or an outgoing one now being connected. */
  function lineOpened(): void {
    clearTimeout(ack); clearTimeout(answerTimer); answering.value = false
    // When a call rings everyone, this is how the server learns who got it.
    if (ringing.value) void api('/calls/claim', { method: 'POST' })?.catch?.(() => undefined)
    ringing.value = null; dialling.value = false
    if (!connected.value) connectedAt.value = Date.now()
    connected.value = true
    // A finished outgoing call still on screen is not this call.
    const o = outgoing.value && outgoing.value.stage !== 'ended' && outgoing.value.stage !== 'failed' ? outgoing.value : null
    if (!o && !health) watchHealth()
    if (!o || o.stage === 'open' || o.answeredAt) return
    report('line_open', { reason: `after ${Math.round((Date.now() - o.startedAt) / 1000)} s, ${o.stage === 'ringing' ? 'with' : 'without'} a ringing signal` })
    stage('open')
    watchForAnswer()
  }
  function answerFailed(why: string): void {
    clearTimeout(answerTimer)
    answering.value = false
    failure.value = `The call could not be answered: ${why}`
    report('answer_failed', { reason: why.slice(0, 200) })
  }
  /** Nothing came back. Note how far the call got, and sign the phone in again so the next try has a fresh connection. */
  function dialUnanswered(): void {
    if (!dialling.value) return
    failDial({ detail: `no reply in ${DIAL_ACK_MS / 1000} s (call ${line.callSent ? 'sent' : 'never sent'}, connection ${line.socket?.readyState === 1 ? 'open' : 'closed'}, last heard: ${lastReply || 'nothing'})` })
    reconnect()
  }
  function heard(r: PhoneReply): void {
    if (r.event) lastReply = r.event
    if (answering.value) {
      if (r.failed) answerFailed(r.reason ?? 'the phone service refused it')
      // The library only acts on one of the ways the service says the call is up.
      else if (r.event === 'accepted' || r.event === 'accepting' || r.event === 'webrtcup') setTimeout(() => { if (answering.value) lineOpened() }, 800)
    }
    if (r.event === 'calling' || r.event === 'progress' || r.event === 'accepted') clearTimeout(ack)
    if (r.event === 'progress' && outgoing.value?.stage === 'calling') stage('ringing')
    if (r.failed && r.event === 'registration_failed') report('registration_failed', r)
    else if (r.failed) failDial(r)
    else if (r.event === 'hangup' && dialling.value && !connected.value) failDial(r)
    else if (r.event === 'hangup' && connected.value) {
      // The library does not report every way a call can end. Give it a moment, then close the call ourselves.
      const mine = outgoing.value?.startedAt
      setTimeout(() => { if (connected.value && outgoing.value?.startedAt === mine) hangup() }, 1000)
    }
  }

  function drop(): void {
    generation++
    clearTimeout(retry)
    clearTimeout(watchdog)
    try { client?.destroy?.() } catch { /* already closed */ }
    client = null
    // A call still being placed when the connection drops stays on screen as failed, so it can be tried again.
    const o = outgoing.value
    if (!wanted || (o?.answeredAt && busy.value)) outgoing.value = null
    else if (o && busy.value) { unanswered.value = true; failure.value = 'The call did not go through: the phone connection dropped'; stage('failed') }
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
      tapRemoteAudio()
      if (mine !== generation || !wanted) return
      const c = new (sdk.default ?? sdk).Client(token, { sounds: { ringing: SILENCE, dialing: SILENCE } })
      client = c
      watchdog = setTimeout(() => { if (mine === generation) reconnect() }, READY_TIMEOUT_MS)
      const on = (name: string, fn: (p?: { from?: string }) => void) => c.on(name, (p) => { if (mine === generation) fn(p) }, false)
      on('ready', () => { clearTimeout(watchdog); attempts = 0; state.value = 'ready' })
      on('notready', reconnect)
      on('offline', reconnect)
      on('closed', reconnect)
      on('incomingcall', (p) => { ringing.value = p?.from ?? 'Unknown caller' })
      on('calling', () => { dialling.value = true })
      on('callaccepted', lineOpened)
      // The caller gave up while it was ringing.
      on('missedcall', reset)
      on('hangup', closed)
    } catch {
      if (mine === generation) reconnect()
    }
  }

  /** The call is over: show it as ended, or go to wrap-up if they had answered. */
  function closed(): void {
    const had = connected.value || dialling.value
    reset()
    if (!had) return
    const o = outgoing.value
    unanswered.value = !!o && !o.answeredAt
    if (o?.answeredAt) outgoing.value = null
    else stage('ended')
    ended.value++
  }

  function start(): void { if (wanted) return; wanted = true; attempts = 0; void connect() }
  function stop(): void { wanted = false; drop(); state.value = 'off' }

  /** `internal` is a call to our own line (taking a caller off hold), which has no one to ring. */
  const call = (number: string, opts: { internal?: boolean } = {}): boolean => {
    if (!client || state.value !== 'ready' || busy.value) return false
    outgoing.value = opts.internal ? null : { number: toDialable(number), stage: 'calling', startedAt: Date.now(), answeredAt: null, minimised: false }
    unanswered.value = false
    dialling.value = true
    failure.value = null
    lastReply = ''; line.callSent = false
    ack = setTimeout(dialUnanswered, DIAL_ACK_MS)
    client.call(toDialable(number))
    return true
  }
  const answer = (): void => {
    // Pressing it twice (screen and call window) would set up the audio twice and break it.
    if (!ringing.value || answering.value || !client) return
    answering.value = true
    failure.value = null
    lastReply = ''
    const go = (): void => {
      if (!ringing.value) { answering.value = false; return }
      answerTimer = setTimeout(() => answerFailed(`no connection after ${ANSWER_MS / 1000} s (last heard: ${lastReply || 'nothing'})`), ANSWER_MS)
      try { client?.answer() } catch (e) { answerFailed(e instanceof Error ? e.message : 'the phone library failed') }
    }
    // The library says nothing when the microphone cannot be opened, so open it here first and say why.
    const mic = globalThis.navigator?.mediaDevices
    if (!mic?.getUserMedia) return go()
    void mic.getUserMedia({ audio: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); go() })
      .catch((e: unknown) => answerFailed(`the microphone could not be opened (${e instanceof Error ? e.name : 'unknown'}). Allow it for this site and close other apps using it`))
  }
  /** The library throws if its connection has already gone; there is nothing left to hang up then. */
  const endLine = (): void => { try { client?.hangup() } catch { /* already gone */ } }
  /** The screen is closed here and now: the phone service says nothing back about a call that has already gone. */
  const hangup = (): void => { if (busy.value) { endLine(); closed() } }
  const setMuted = (v: boolean): void => { muted.value = v; if (connected.value) { if (v) client?.mute(); else client?.unmute() } }
  const setHeld = (v: boolean): void => { held.value = v; if (connected.value) { if (v) client?.hold(); else client?.unhold() } }
  const dtmf = (k: string): void => { if (connected.value) client?.dtmf(k) }

  function markAnswered(): void {
    if (!outgoing.value || outgoing.value.answeredAt || !connected.value) return
    stopListening?.()
    clearTimeout(ownRing)
    stopRingback()
    outgoing.value = { ...outgoing.value, stage: 'answered', answeredAt: Date.now() }
    watchHealth()
  }
  const minimise = (v: boolean): void => { if (outgoing.value) outgoing.value = { ...outgoing.value, minimised: v } }
  /** Leaves the outgoing screen for wrap-up, hanging up first if the call is still going. */
  const finishOutgoing = (): void => {
    if (!outgoing.value) return
    unanswered.value = !outgoing.value.answeredAt
    outgoing.value = null
    if (busy.value) { endLine(); reset() }
    ended.value++
  }

  return { audioWarning, outgoing, unanswered, muted, held, markAnswered, minimise, finishOutgoing, failure, state, ringing, answering, dialling, connected, connectedAt, ended, busy, start, stop, call, answer, hangup, setMuted, setHeld, dtmf }
})
