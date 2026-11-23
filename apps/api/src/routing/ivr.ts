import type { LanguageCode } from '@beverly-call/shared'

/** Digit -> language for the IVR language menu. Matches the prototype call flow: EN HA YO IG PCM. */
export const LANGUAGE_DIGITS: Record<string, LanguageCode> = { '1': 'en', '2': 'ha', '3': 'yo', '4': 'ig', '5': 'pcm' }

/** What callers hear, once, for every carrier. Adapters only decide how it is encoded. */
export const PROMPTS = {
  menu: 'Welcome to Beverly. This call is recorded. For English press 1. Hausa, 2. Yoruba, 3. Igbo, 4. Pidgin, 5.',
  noChoice: 'We did not get your choice. Goodbye.',
  hold: 'Please hold while we connect you.',
  noAgent: 'All of our agents are busy. We have saved your number and will call you back shortly. Thank you for calling Beverly.',
} as const
