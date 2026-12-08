import type { LanguageCode } from '@beverly-call/shared'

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
/** The recording for a prompt in the caller's language, or undefined to speak the English text. */
export function recordingFor(audio: PromptAudio | undefined, key: 'menu' | 'hold' | 'noAgent' | 'voicemail' | 'thanks' | 'ringback' | 'queue', language?: LanguageCode): string | undefined {
  const file = key === 'menu' ? 'menu' : `${language ?? 'en'}/${key}`
  return audio?.files.has(file) ? `${audio.base}/${file}.mp3` : undefined
}

/** What callers hear, once, for every carrier. Adapters only decide how it is encoded. */
export const PROMPTS = {
  // "Haycob" is how ACOB is said. Each choice is offered in its own language; record a "menu" file for natural voices.
  menu: 'Thank you for calling Haycob Lighting Technology Limited. This call is recorded. For English, press 1. Don Hausa, danna biyu. Fun ede Yoruba, te eta. Maka asusu Igbo, pia ano. For Pidgin, press 5.',
  noChoice: 'We did not get your choice. Goodbye.',
  hold: 'Please hold while we connect you.',
  noAgent: 'All of our agents are busy. We have saved your number and will call you back shortly. Thank you for calling Haycob Lighting Technology Limited.',
  voicemail: 'All of our agents are busy. Please leave your name and message after the beep, then press the hash key. We will call you back.',
  thanks: 'Thank you. We will call you back shortly.',
} as const
