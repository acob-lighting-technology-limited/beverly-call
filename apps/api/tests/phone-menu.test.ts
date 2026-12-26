import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PHONE_MENU } from '@beverly-call/shared'
import { isOpen, promptAudio, said, wordingOf } from '../src/routing/ivr.js'
import { boot, hook, type Harness } from './helpers.js'

let h: Harness
const VOICE = '/api/webhooks/at/voice'
const ev = (over: Record<string, string> = {}) => ({ sessionId: 'S-MENU', isActive: '1', direction: 'Inbound', callerNumber: '+2348030000001', ...over })
let admin: { cookie: string; headers: Record<string, string> }
const save = (value: unknown) => h.send('PUT', '/api/admin/settings/phone_menu', admin, value)

beforeAll(async () => { h = await boot() })
afterAll(async () => { await h.app.close() })
beforeEach(async () => { await h.reset(); admin = await h.as('admin1@x.test') })

describe('editable phone menu', () => {
  it('reads out changed words instead of the English recording, and keeps other languages', () => {
    const audio = promptAudio('https://cdn.test', 'en/hold,ha/hold')
    expect(said(audio, { hold: 'One moment.' }, 'hold', 'en')).toEqual({ text: 'One moment.' })
    expect(said(audio, { hold: 'One moment.' }, 'hold', 'ha')).toEqual({ url: 'https://cdn.test/ha/hold.mp3' })
    expect(wordingOf({ ...DEFAULT_PHONE_MENU, languages: ['en', 'ha'] }).menu).not.toContain('Yoruba')
    expect(wordingOf(DEFAULT_PHONE_MENU)).toEqual({})
  })

  it('knows the opening hours in Lagos, past midnight too', () => {
    const hours = { enabled: true, days: [1], open: '08:00', close: '17:00' }
    const monday = (utc: string) => new Date(`2026-12-28T${utc}:00Z`)
    expect(isOpen(hours, monday('06:59'))).toBe(false)
    expect(isOpen(hours, monday('07:00'))).toBe(true)
    expect(isOpen(hours, monday('16:00'))).toBe(false)
    const night = { ...hours, open: '22:00', close: '02:00' }
    expect(isOpen(night, new Date('2026-12-29T00:30:00Z'))).toBe(true)
    expect(isOpen(night, monday('00:30'))).toBe(false)
    expect(isOpen({ ...hours, enabled: false }, monday('03:00'))).toBe(true)
  })

  it('speaks the saved words and ignores a language no longer offered', async () => {
    expect((await save({ languages: ['en'], messages: { menu: 'Welcome. Press 1.' } })).status).toBe(200)
    expect((await hook(h, VOICE, ev())).body).toContain('Welcome. Press 1.')
    expect((await hook(h, `${VOICE}?nokey=1`, ev({ dtmfDigits: '2' }))).body).toContain('<GetDigits')
  })

  it('turns callers away when closed and leaves a callback', async () => {
    await save({ hours: { enabled: true, days: [], open: '08:00', close: '17:00' }, messages: { closed: 'We are shut.' } })
    const r = await hook(h, VOICE, ev())
    expect(r.body).toContain('<Say>We are shut.</Say>')
    expect(r.body).not.toContain('<GetDigits')
    expect((await hook(h, VOICE, ev())).body).toContain('<Reject/>')
    expect((await h.pool.query('select 1 from call_centre.callbacks')).rowCount).toBe(1)
  })

  it('refuses a menu with no language', async () => {
    expect((await save({ languages: [] })).status).toBe(400)
  })
})
