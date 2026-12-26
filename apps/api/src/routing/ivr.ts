import { DEFAULT_MESSAGES, defaultMenuText, MENU_CHOICES, type LanguageCode, type MessageKey, type Outage, type PhoneMenu } from '@beverly-call/shared'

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
  ...DEFAULT_MESSAGES,
  noChoice: 'We did not get your choice. Goodbye.',
} as const

/** The admin's own wording for the messages they changed. */
export type Wording = Partial<Record<MessageKey, string>>

export function wordingOf(menu: PhoneMenu): Wording {
  const words: Wording = {}
  for (const [key, value] of Object.entries(menu.messages)) if (value) words[key as MessageKey] = value
  // A menu with fewer languages must not offer the others, so it cannot use the recording of all of them.
  if (!words.menu && menu.languages.length < MENU_CHOICES.length) words.menu = defaultMenuText(menu.languages)
  return words
}

/**
 * How to say a message: a recording to play, or text to read out. Reworded English replaces the English recording,
 * which no longer says the same thing; a recording in another language is kept.
 */
export function said(audio: PromptAudio | undefined, words: Wording | undefined, key: Exclude<MessageKey, 'closed'>, language?: LanguageCode): { url: string } | { text: string } {
  const own = words?.[key]
  const english = key === 'menu' || !language || language === 'en'
  const url = own && english ? undefined : recordingFor(audio, key, language)
  if (url) return { url }
  if (!own) return { text: promptText(key) }
  return { text: key === 'menu' && isChristmasSeason() ? `${SEASON_GREETING} ${own}` : own }
}

const SEASON_GREETING = "Season's greetings from all of us."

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
  if (key === 'menu' && isChristmasSeason(now)) return `${SEASON_GREETING} ${PROMPTS.menu}`
  return PROMPTS[key]
}

/** Whether the line is inside its opening hours, Lagos time (UTC+1 all year). Hours switched off means always open. */
export function isOpen(hours: PhoneMenu['hours'], now = new Date()): boolean {
  if (!hours.enabled) return true
  const local = new Date(now.getTime() + 3_600_000)
  const at = local.toISOString().slice(11, 16)
  const today = local.getUTCDay()
  if (hours.open <= hours.close) return hours.days.includes(today) && at >= hours.open && at < hours.close
  // Past midnight: the early hours belong to the day before.
  return (hours.days.includes(today) && at >= hours.open) || (hours.days.includes((today + 6) % 7) && at < hours.close)
}
