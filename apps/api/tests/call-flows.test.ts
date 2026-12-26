import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { boot, hook, type Harness } from './helpers.js'

/** Whole calls replayed as the carrier reports them, from the first event to the last. */
let h: Harness
const VOICE = '/api/webhooks/at/voice'
const ev = (over: Record<string, string> = {}) => ({ sessionId: 'S-FLOW', isActive: '1', direction: 'Inbound', callerNumber: '+2348030000001', ...over })
const hungUp = () => ev({ isActive: '0', durationInSeconds: '30' })
const call = async () => (await h.pool.query('select * from call_centre.calls')).rows[0] as Record<string, unknown>
const count = async (table: string) => Number(((await h.pool.query(`select count(*) n from call_centre.${table}`)).rows[0] as { n: string }).n)
let agent: { cookie: string; headers: Record<string, string> }

beforeAll(async () => { h = await boot({ AT_USERNAME: 'sandbox', AT_VIRTUAL_NUMBER: '+2342012345678' }) })
afterAll(async () => { await h.app.close() })
beforeEach(async () => {
  await h.reset()
  agent = await h.as('agent1@x.test')
  await h.send('PUT', '/api/presence', agent, { status: 'available', languages: ['en'] })
})
const setStatus = (status: string) => h.pool.query('update call_centre.agent_presence set status = $1', [status])

describe('whole calls', () => {
  it('a caller who presses nothing is connected in English', async () => {
    expect((await hook(h, VOICE, ev())).body).toContain('<GetDigits')
    expect((await hook(h, `${VOICE}?nokey=1`, ev())).body).toContain('<GetDigits')
    expect((await hook(h, `${VOICE}?nokey=2`, ev())).body).toContain('<Dial')
    expect(await call()).toMatchObject({ language: 'en' })
  })

  it('an answered call records the menu, the ringing and the pick-up', async () => {
    await hook(h, VOICE, ev())
    await hook(h, VOICE, ev({ dtmfDigits: '1' }))
    expect((await h.send('POST', '/api/calls/claim', agent)).status).toBe(204)
    const c = await call()
    expect([c.menu_done_at, c.rang_at, c.connected_at].every(Boolean)).toBe(true)
    expect(c.queued_at).toBeNull()
  })

  it('with nobody free the caller leaves a message and is called back', async () => {
    await setStatus('away')
    expect((await hook(h, VOICE, ev({ dtmfDigits: '1' }))).body).toContain('<Record')
    await hook(h, `${VOICE}?voicemail=1`, ev({ recordingUrl: 'https://voice.africastalking.com/r/a.mp3' }))
    await hook(h, VOICE, hungUp())
    expect(await call()).toMatchObject({ disposition: 'voicemail', queue_left_at: null })
    expect(await count('callbacks')).toBe(1)
  })

  it('a caller who hangs up on hold is called back and counted', async () => {
    await setStatus('busy')
    expect((await hook(h, VOICE, ev({ dtmfDigits: '1' }))).body).toContain('<Enqueue')
    await hook(h, VOICE, hungUp())
    const c = await call()
    expect([c.queued_at, c.queue_left_at].every(Boolean)).toBe(true)
    expect(await count('callbacks')).toBe(1)
    const sup = await h.as('sup@x.test')
    expect((await h.get('/api/reports/timings?range=1', sup)).json).toMatchObject({ available: true, hold: { calls: 1 }, leftHoldWithoutAgent: 1 })
  })

  it('calls still work before the timing columns are added', async () => {
    const own = await boot({ AT_USERNAME: 'sandbox' })
    await own.pool.query('alter table call_centre.calls drop column menu_done_at, drop column queued_at, drop column queue_left_at, drop column rang_at, drop column connected_at')
    expect((await hook(own, VOICE, ev({ dtmfDigits: '1' }))).statusCode).toBe(200)
    const sup = await own.as('sup@x.test')
    expect((await own.get('/api/reports/timings', sup)).json).toMatchObject({ available: false })
    await own.app.close()
  })
})
