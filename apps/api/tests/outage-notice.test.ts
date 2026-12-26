import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { outageNotice } from '../src/routing/ivr.js'
import { boot, hook, type Harness } from './helpers.js'

let h: Harness
const VOICE = '/api/webhooks/at/voice'
const ev = { sessionId: 'S-OUT', isActive: '1', direction: 'Inbound', callerNumber: '+2348030000001' }
const outage = { area: 'Kano North', message: 'Planned maintenance.', until: '2pm' }
let admin: { cookie: string; headers: Record<string, string> }

beforeAll(async () => { h = await boot() })
afterAll(async () => { await h.app.close() })
beforeEach(async () => {
  await h.reset()
  admin = await h.as('admin1@x.test')
})

describe('outage notice on the phone line', () => {
  it('words each outage once and stops at three', () => {
    expect(outageNotice([])).toBeUndefined()
    expect(outageNotice([outage])).toBe('Service notice for Kano North: Planned maintenance. Expected until 2pm.')
    expect(outageNotice([{ ...outage, until: '' }])).toBe('Service notice for Kano North: Planned maintenance.')
    expect(outageNotice(Array(5).fill(outage))!.match(/Service notice/g)).toHaveLength(3)
  })

  it('is said before the first menu and not on the repeat', async () => {
    await h.send('PUT', '/api/admin/settings/outages', admin, [outage])
    const first = await hook(h, VOICE, ev)
    expect(first.body).toMatch(/<GetDigits[^>]*><Say>Service notice for Kano North/)
    const again = await hook(h, `${VOICE}?nokey=1`, ev)
    expect(again.body).toContain('<GetDigits')
    expect(again.body).not.toContain('Service notice')
  })

  it('is left out when an admin switches it off', async () => {
    await h.send('PUT', '/api/admin/settings/outages', admin, [outage])
    expect((await h.send('PUT', '/api/admin/settings/call_back', admin, { mode: 'off', announceOutages: false })).status).toBe(200)
    const r = await hook(h, VOICE, ev)
    expect(r.body).toContain('<GetDigits')
    expect(r.body).not.toContain('Service notice')
  })
})
