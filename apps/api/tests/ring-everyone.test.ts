import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { A1, boot, hook, type Harness } from './helpers.js'

/** "Everyone at once": one call rings every allowed agent and the first to answer claims it. */
let h: Harness
const VOICE = '/api/webhooks/at/voice'
const one = async <T>(sql: string) => (await h.pool.query(sql)).rows[0] as T
let agent: { cookie: string; headers: Record<string, string> }
let sup: typeof agent
const ev = (over: Record<string, string> = {}) => ({ sessionId: 'S-ALL', isActive: '1', direction: 'Inbound', callerNumber: '+2348030000001', dtmfDigits: '1', ...over })

beforeAll(async () => { h = await boot({ AT_USERNAME: 'sandbox' }) })
afterAll(async () => { await h.app.close() })
beforeEach(async () => {
  await h.reset()
  agent = await h.as('agent1@x.test')
  sup = await h.as('sup@x.test')
  const admin = await h.as('admin1@x.test')
  await h.send('PUT', '/api/presence', agent, { status: 'break', languages: ['en'] })
  await h.send('PUT', '/api/presence', sup, { status: 'available', languages: ['ha'] })
  const ring = { mode: 'all', onBreak: true, onAway: true, language: 'preferred', members: [] }
  expect((await h.send('PUT', '/api/admin/settings/call_back', admin, { mode: 'off', central: [], ring: { ...ring, language: 'ignore' } })).status).toBe(200)
})

describe('ring everyone', () => {
  it('rings all of them, the first to answer takes it, and the second claim changes nothing', async () => {
    const r = await hook(h, VOICE, ev())
    expect(r.body).toMatch(/<Dial phoneNumbers="sandbox\.cc[^",]+,sandbox\.cc[^",]+"/)
    expect(await one('select queue, agent_crm_id from call_centre.calls')).toMatchObject({ queue: 'ringing', agent_crm_id: null })
    expect((await h.send('POST', '/api/calls/claim', agent)).status).toBe(204)
    expect((await h.send('POST', '/api/calls/claim', sup)).status).toBe(204)
    expect(await one('select queue, agent_crm_id from call_centre.calls')).toMatchObject({ queue: 'general', agent_crm_id: A1 })
    expect(await one(`select count(*)::int n from call_centre.agent_presence where status = 'busy'`)).toMatchObject({ n: 1 })
  })

  it('records a missed call and a callback when nobody answers', async () => {
    await hook(h, VOICE, ev())
    await hook(h, VOICE, ev({ isActive: '0', durationInSeconds: '30' }))
    expect(await one('select disposition, queue from call_centre.calls')).toMatchObject({ disposition: 'missed', queue: 'general' })
    expect(await one('select count(*)::int n from call_centre.callbacks')).toMatchObject({ n: 1 })
  })
})
