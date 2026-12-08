/**
 * Spotting a call where only one side can be heard: nothing arriving from the caller, or a microphone that gives no
 * sound at all (muted on the headset, or the wrong device). Fed one sample every SAMPLE_MS while the call is talking.
 */
export const SAMPLE_MS = 2_000
export interface AudioSample { packetsIn: number; micEnergy: number }
export type AudioFault = 'no_caller' | 'mic_silent' | null

export const FAULT_TEXT: Record<Exclude<AudioFault, null>, string> = {
  no_caller: 'No sound is arriving from the caller. Check your internet connection, or call them back.',
  mic_silent: 'Your microphone is giving no sound, so the caller cannot hear you. Check it is not muted and the right one is chosen.',
}

/** Samples in a row without a new packet before the caller's side counts as dead. */
const STALLED = 3
/** Samples before a microphone that has never made a sound is called silent. */
const SETTLE = 5
/** Total audio energy a working microphone passes in that time, even in a quiet room. A muted one stays at zero. */
const HEARD = 1e-6

export function createAudioWatch(): (s: AudioSample) => AudioFault {
  let lastPackets = -1
  let stalled = 0
  let samples = 0
  let firstEnergy: number | null = null
  let micWorks = false
  return ({ packetsIn, micEnergy }) => {
    stalled = packetsIn > lastPackets && packetsIn > 0 ? 0 : stalled + 1
    lastPackets = packetsIn
    firstEnergy ??= micEnergy
    samples++
    if (micEnergy - firstEnergy > HEARD) micWorks = true
    if (stalled >= STALLED) return 'no_caller'
    return !micWorks && samples > SETTLE ? 'mic_silent' : null
  }
}

/** Reads the two numbers from the call's connection. Null when the browser does not give them. */
export async function readAudio(peer: RTCPeerConnection): Promise<AudioSample | null> {
  let packetsIn: number | undefined
  let micEnergy: number | undefined
  const stats = await peer.getStats()
  stats.forEach((s: { type: string; kind?: string; packetsReceived?: number; totalAudioEnergy?: number }) => {
    if (s.kind !== 'audio') return
    if (s.type === 'inbound-rtp') packetsIn = s.packetsReceived
    if (s.type === 'media-source') micEnergy = s.totalAudioEnergy
  })
  return packetsIn === undefined && micEnergy === undefined ? null : { packetsIn: packetsIn ?? 0, micEnergy: micEnergy ?? Number.POSITIVE_INFINITY }
}
