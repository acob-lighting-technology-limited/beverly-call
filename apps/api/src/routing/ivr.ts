import type { LanguageCode, Outage } from '@beverly-call/shared'

/** Digit -> language for the IVR language menu. Matches the prototype call flow: EN HA YO IG PCM. */
export const LANGUAGE_DIGITS: Record<string, LanguageCode> = { '1': 'en', '2': 'ha', '3': 'yo', '4': 'ig', '5': 'pcm' }

/**
 * Recorded prompts. Text-to-speech only speaks English, so other languages need audio files.
 * PROMPT_AUDIO_URL is the folder they are served from; PROMPT_AUDIO_FILES lists the ones that exist
 * (for example "menu,ha/hold,ha/noAgent"). Anything not listed is spoken in English.
 */
export interface PromptAudio { base: string; files: ReadonlySet<string> }
export function promptAudio(base?: string, files?: string): PromptAudio | undefined {
  if (!base || !files) return undefined
  return { base: base.replace(/\/$/, ''), files: new Set(files.split(',').map((f) => f.trim()).filter(Boolean)) }
}
/**
 * The recording for a prompt in the caller's language, or undefined to speak the English text.
 * At Christmas a "christmas/menu" recording, when listed, replaces the normal menu one.
 */
export function recordingFor(audio: PromptAudio | undefined, key: 'menu' | 'hold' | 'waiting' | 'noAgent' | 'voicemail' | 'thanks' | 'ringback' | 'queue', language?: LanguageCode, now = new Date()): string | undefined {
  const seasonal = key === 'menu' && isChristmasSeason(now) && audio?.files.has('christmas/menu')
  const file = seasonal ? 'christmas/menu' : key === 'menu' ? 'menu' : `${language ?? 'en'}/${key}`
  return audio?.files.has(file) ? `${audio.base}/${file}.mp3` : undefined
}

/** What callers hear, once, for every carrier. Adapters only decide how it is encoded. */
export const PROMPTS = {
  // "Haycob" is how ACOB is said. Each choice is offered in its own language; record a "menu" file for natural voices.
  menu: 'Thank you for calling Haycob Lighting Technology Limited. This call is recorded. For English, press 1. Don Hausa, danna biyu. Fun ede Yoruba, te eta. Maka asusu Igbo, pia ano. For Pidgin, press 5.',
  noChoice: 'We did not get your choice. Goodbye.',
  hold: 'Please hold while we connect you.',
  waiting: 'All of our agents are on other calls. Please hold. If you have to hang up, we will call you back.',
  noAgent: 'All of our agents are busy. We have saved your number and will call you back shortly. Thank you for calling Haycob Lighting Technology Limited.',
  voicemail: 'All of our agents are busy. Please leave your name and message after the beep, then press the hash key. We will call you back.',
  thanks: 'Thank you. We will call you back shortly.',
} as const

/** More than this and the caller is kept from the menu too long. */
const MAX_SPOKEN_OUTAGES = 3

/** What a caller is told about the listed outages, or undefined when there are none. */
export function outageNotice(outages: readonly Outage[]): string | undefined {
  const sentence = (s: string): string => s.trim().replace(/[.!?]+$/, '')
  const parts = outages.slice(0, MAX_SPOKEN_OUTAGES).map((o) =>
    `Service notice for ${sentence(o.area)}: ${sentence(o.message)}.${sentence(o.until) ? ` Expected until ${sentence(o.until)}.` : ''}`)
  return parts.length ? parts.join(' ') : undefined
}

const lagos = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', month: 'numeric', day: 'numeric' })

/**
 * 1 December to 6 January inclusive, Lagos time: the same window as the web app's Christmas look.
 * SEASONAL_THEME: "off" disables it, "christmas" forces it on to try it out.
 */
export function isChristmasSeason(now = new Date(), override = process.env.SEASONAL_THEME): boolean {
  const mode = override?.trim().toLowerCase()
  if (mode === 'off') return false
  if (mode === 'christmas') return true
  const parts = lagos.formatToParts(now)
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return pick('month') === 12 || (pick('month') === 1 && pick('day') <= 6)
}

/** The words to speak. In season the opening greeting wishes the caller well. */
export function promptText(key: keyof typeof PROMPTS, now = new Date()): string {
  if (key === 'menu' && isChristmasSeason(now)) return `Season's greetings from all of us. ${PROMPTS.menu}`
  return PROMPTS[key]
}
