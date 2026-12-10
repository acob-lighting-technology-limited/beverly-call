import { stopSeasonMusic } from './season'
/**
 * The incoming-call ringtone. Built-in tones are generated in the browser; an agent can also use their own sound file.
 * A web page cannot read the device's ringtone, so 'device' means: stay quiet here and let the system notification
 * make the device's own notification sound.
 */
export type Ringtone = 'classic' | 'chime' | 'pulse' | 'custom' | 'device'
export const RINGTONES: { id: Ringtone; label: string }[] = [
  { id: 'classic', label: 'Classic phone' }, { id: 'chime', label: 'Chime' }, { id: 'pulse', label: 'Pulse' },
  { id: 'custom', label: 'My own sound' }, { id: 'device', label: 'Device notification sound' },
]
export const MAX_CUSTOM_BYTES = 1_000_000
const CUSTOM_KEY = 'bc.ringtone'

/** [frequencies, start seconds, length seconds] for one cycle, and how often the cycle repeats. */
const PATTERNS: Record<'classic' | 'chime' | 'pulse', { every: number; notes: [number[], number, number][] }> = {
  classic: { every: 3, notes: [[[440, 480], 0, 0.4], [[440, 480], 0.6, 0.4]] },
  chime: { every: 2.4, notes: [[[659], 0, 0.25], [[880], 0.25, 0.25], [[1109], 0.5, 0.25], [[1319], 0.75, 0.6]] },
  pulse: { every: 1.6, notes: [[[988], 0, 0.12], [[988], 0.2, 0.12], [[988], 0.4, 0.12]] },
}

export const customSound = (): { name: string; url: string } | null => {
  try { return JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? 'null') as { name: string; url: string } | null } catch { return null }
}

/** Keeps the chosen file in this browser. Returns why not, or null when saved. */
export async function saveCustomSound(file: File): Promise<string | null> {
  if (!file.type.startsWith('audio/')) return 'Choose a sound file, such as an MP3.'
  if (file.size > MAX_CUSTOM_BYTES) return 'That file is too big. Use one under 1 MB.'
  const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = no; r.readAsDataURL(file) })
  try { localStorage.setItem(CUSTOM_KEY, JSON.stringify({ name: file.name, url })) } catch { return 'This browser would not store the file.' }
  return null
}

let ctx: AudioContext | null = null
let timer: ReturnType<typeof setInterval> | undefined
let element: HTMLAudioElement | null = null
let nodes: OscillatorNode[] = []

function context(): AudioContext | null {
  try { ctx = ctx ?? new AudioContext(); void ctx.resume(); return ctx } catch { return null }
}
/** Browsers block sound until the person has touched the page once; do that early so the first call rings. */
export function unlockAudio(): void { context() }

function cycle(c: AudioContext, notes: [number[], number, number][]): void {
  for (const [freqs, start, len] of notes) {
    const gain = c.createGain(), t = c.currentTime + start
    gain.gain.setValueAtTime(0, t)
    gain.gain.linearRampToValueAtTime(0.18, t + 0.02)
    gain.gain.linearRampToValueAtTime(0, t + len)
    gain.connect(c.destination)
    for (const hz of freqs) {
      const o = c.createOscillator()
      o.frequency.value = hz
      o.connect(gain)
      o.start(t)
      o.stop(t + len + 0.02)
      nodes.push(o)
      o.onended = () => { nodes = nodes.filter((n) => n !== o) }
    }
  }
}

export function stopRingtone(): void {
  clearInterval(timer)
  for (const n of nodes) { try { n.stop() } catch { /* already stopped */ } }
  nodes = []
  element?.pause()
  element = null
}

let ringback: ReturnType<typeof setInterval> | undefined
let ringbackNodes: OscillatorNode[] = []

export function stopRingback(): void {
  clearInterval(ringback)
  for (const n of ringbackNodes) { try { n.stop() } catch { /* already stopped */ } }
  ringbackNodes = []
}

/** What the agent hears while the other phone rings: one second of tone, three seconds apart, until stopRingback(). */
export function startRingback(): void {
  stopRingback()
  const c = context()
  if (!c) return
  const beat = (): void => {
    const gain = c.createGain(), o = c.createOscillator(), t = c.currentTime
    gain.gain.setValueAtTime(0, t)
    gain.gain.linearRampToValueAtTime(0.12, t + 0.03)
    gain.gain.setValueAtTime(0.12, t + 0.97)
    gain.gain.linearRampToValueAtTime(0, t + 1)
    o.frequency.value = 425
    o.connect(gain).connect(c.destination)
    o.start(t)
    o.stop(t + 1)
    ringbackNodes = [o]
  }
  beat()
  ringback = setInterval(beat, 4000)
}

/** Rings until stopRingtone(). */
export function startRingtone(choice: Ringtone): void {
  stopSeasonMusic()
  stopRingtone()
  if (choice === 'device') return
  const own = choice === 'custom' ? customSound() : null
  if (own) {
    element = new Audio(own.url)
    element.loop = true
    void element.play().catch(() => undefined)
    return
  }
  const pattern = PATTERNS[choice === 'custom' ? 'classic' : choice]
  const c = context()
  if (!c) return
  cycle(c, pattern.notes)
  timer = setInterval(() => cycle(c, pattern.notes), pattern.every * 1000)
}
