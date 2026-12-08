/**
 * Hearing the other person pick up. The browser phone is told when the audio line opens, not when they answer, so this
 * listens to the sound coming back: ringing is silence broken by one or two steady tones, a person speaking spreads over
 * many frequencies. Music played instead of ringing, or a network announcement, also sounds like a voice.
 */
export type Sound = 'silence' | 'tone' | 'voice'

/** Speech band the phone network carries. */
const LOW_HZ = 200
const HIGH_HZ = 3400
/** Quieter than this (loudest frequency, dBFS) counts as silence. */
const SILENCE_DB = -55
/** A ringing tone keeps nearly all its energy in its two peaks. */
const TONE_SHARE = 0.85
const PEAK_WIDTH = 3

export function classify(db: ArrayLike<number>, binHz: number): Sound {
  const from = Math.ceil(LOW_HZ / binHz), to = Math.min(db.length - 1, Math.floor(HIGH_HZ / binHz))
  const power: number[] = []
  let loudest = -Infinity
  for (let i = from; i <= to; i++) { loudest = Math.max(loudest, db[i]!); power.push(10 ** (db[i]! / 10)) }
  if (!(loudest > SILENCE_DB)) return 'silence'
  const total = power.reduce((a, b) => a + b, 0)
  let peaks = 0
  for (let n = 0; n < 2; n++) {
    let top = 0
    for (let i = 1; i < power.length; i++) if (power[i]! > power[top]!) top = i
    for (let i = Math.max(0, top - PEAK_WIDTH); i <= Math.min(power.length - 1, top + PEAK_WIDTH); i++) { peaks += power[i]!; power[i] = 0 }
  }
  return peaks / total >= TONE_SHARE ? 'tone' : 'voice'
}

/** True once most of the last 0.8 s was voice, so a click or a burst of noise is not an answer. */
export function createAnswerDetector(): (sound: Sound) => boolean {
  const recent: boolean[] = []
  return (sound) => {
    recent.push(sound === 'voice')
    if (recent.length > 8) recent.shift()
    return recent.filter(Boolean).length >= 5
  }
}

let remote: MediaStream | null = null
let installed = false
let peer: RTCPeerConnection | null = null
/** The phone library's latest connection, for checking the sound on it. */
export const phonePeer = (): RTCPeerConnection | null => peer

/** Keeps hold of the incoming audio of the phone library's connection. Call before it places a call. */
export function tapRemoteAudio(): void {
  if (installed || typeof RTCPeerConnection === 'undefined') return
  installed = true
  const Native = RTCPeerConnection
  globalThis.RTCPeerConnection = class extends Native {
    constructor(config?: RTCConfiguration) {
      super(config)
      peer = this
      this.addEventListener('track', (e) => { if (e.track.kind === 'audio') remote = e.streams[0] ?? new MediaStream([e.track]) })
    }
  }
}

/** Calls `onVoice` once when someone is heard, and `onSound` with each sample. Returns a function that stops listening. */
export function listenForAnswer(onVoice: () => void, onSound?: (sound: Sound) => void): () => void {
  if (typeof AudioContext === 'undefined') return () => {}
  let context: AudioContext | null = null
  let source: MediaStream | null = null
  let analyser: AnalyserNode | null = null
  const heard = createAnswerDetector()
  const timer = setInterval(() => {
    if (!remote) return
    try {
      if (source !== remote) {
        context ??= new AudioContext()
        source = remote
        analyser = context.createAnalyser()
        analyser.fftSize = 2048
        analyser.smoothingTimeConstant = 0
        context.createMediaStreamSource(remote).connect(analyser)
      }
      if (!context || !analyser) return
      if (context.state === 'suspended') void context.resume()
      const db = new Float32Array(analyser.frequencyBinCount)
      analyser.getFloatFrequencyData(db)
      const sound = classify(db, context.sampleRate / analyser.fftSize)
      onSound?.(sound)
      if (heard(sound)) { stop(); onVoice() }
    } catch { stop() }
  }, 100)
  const stop = (): void => { clearInterval(timer); void context?.close().catch(() => undefined); context = null }
  return stop
}
