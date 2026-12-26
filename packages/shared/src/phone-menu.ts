import { z } from 'zod'

/** The languages the phone menu can offer, on fixed keys, each invited in its own words. */
export const MENU_CHOICES = [
  { language: 'en', digit: '1', label: 'English', invite: 'For English, press 1.' },
  { language: 'ha', digit: '2', label: 'Hausa', invite: 'Don Hausa, danna biyu.' },
  { language: 'yo', digit: '3', label: 'Yoruba', invite: 'Fun ede Yoruba, te eta.' },
  { language: 'ig', digit: '4', label: 'Igbo', invite: 'Maka asusu Igbo, pia ano.' },
  { language: 'pcm', digit: '5', label: 'Pidgin', invite: 'For Pidgin, press 5.' },
] as const
export type MenuLanguage = (typeof MENU_CHOICES)[number]['language']

/** "Haycob" is how ACOB is said. */
const GREETING = 'Thank you for calling Haycob Lighting Technology Limited. This call is recorded.'

export const defaultMenuText = (languages: readonly MenuLanguage[]): string =>
  [GREETING, ...MENU_CHOICES.filter((c) => languages.includes(c.language)).map((c) => c.invite)].join(' ')

export const DEFAULT_MESSAGES = {
  menu: defaultMenuText(MENU_CHOICES.map((c) => c.language)),
  hold: 'Please hold while we connect you.',
  waiting: 'All of our agents are on other calls. Please hold. If you have to hang up, we will call you back.',
  noAgent: 'All of our agents are busy. We have saved your number and will call you back shortly. Thank you for calling Haycob Lighting Technology Limited.',
  voicemail: 'All of our agents are busy. Please leave your name and message after the beep, then press the hash key. We will call you back.',
  thanks: 'Thank you. We will call you back shortly.',
  closed: 'Thank you for calling Haycob Lighting Technology Limited. We are closed at the moment. We have saved your number and will call you back when we open.',
} as const
export type MessageKey = keyof typeof DEFAULT_MESSAGES

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const text = z.string().trim().max(500).optional()

export const phoneMenuSchema = z.object({
  /** Replacement wording. A message left out, or empty, keeps the default. */
  messages: z.object({ menu: text, hold: text, waiting: text, noAgent: text, voicemail: text, thanks: text, closed: text }).default({}),
  languages: z.array(z.enum(['en', 'ha', 'yo', 'ig', 'pcm'])).min(1).default(MENU_CHOICES.map((c) => c.language)),
  /** Lagos time. Days count from Sunday = 0. A closing time earlier than the opening time runs past midnight. */
  hours: z.object({ enabled: z.boolean(), days: z.array(z.number().int().min(0).max(6)).max(7), open: time, close: time })
    .default({ enabled: false, days: [1, 2, 3, 4, 5], open: '08:00', close: '17:00' }),
})
export type PhoneMenu = z.infer<typeof phoneMenuSchema>
export const DEFAULT_PHONE_MENU: PhoneMenu = phoneMenuSchema.parse({})
