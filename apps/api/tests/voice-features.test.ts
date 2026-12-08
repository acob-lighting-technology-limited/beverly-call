import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { A1, boot, hook, type Harness } from './helpers.js'

let h: Harness
beforeAll(async () => { h = await boot({ AT_USERNAME: 'sandbox' }) })
beforeEach(async () => { await h.reset() })

const VOICE = '/api/webhooks/at/voice'
const ev = (over: Record<string, string> = {}) => ({ sessionId: 'S1', isActive: '1', callerNumber: '+2348035550142', direction: 'inbound', ...over })
const online = async (email: string, status = 'available') => {
  const a = await h.as(email)
  await h.send('PUT', '/api/presence', a, { status, languages: ['en'] })
  return a
}
const ring = async () => { await hook(h, VOICE, ev()); return (await hook(h, VOICE, ev({ dtmfDigits: '1' }))).body }
const one = async <T extends object>(sql: string): Promise<T> => (await h.pool.query<T>(sql)).rows[0]!

describe('queue, voicemail and unanswered calls', () => {
  it('takes a voicemail when nobody is online and saves it with the callback', async () => {
    expect(await ring()).toContain('<Record ')
    const done = await hook(h, `${VOICE}?voicemail=1`, ev({ recordingUrl: 'https://voice.africastalking.com/r/a.mp3' }))
    expect(done.body).toContain('Thank you')
    expect(await one('select disposition from call_centre.calls')).toMatchObject({ disposition: 'voicemail' })
    expect(await one('select reason from call_centre.callbacks')).toMatchObject({ reason: 'Left a voicemail' })
    expect((await h.pool.query('select 1 from call_centre.recordings')).rowCount).toBe(1)
  })

  it('accepts a final report with an empty recording address and notes why the call ended', async () => {
    await ring()
    expect((await hook(h, VOICE, ev({ isActive: '0', recordingUrl: '', hangupCause: 'NO_ANSWER' }))).statusCode).toBe(200)
    expect(await one(`select body from call_centre.call_notes`)).toMatchObject({ body: 'Call ended: no answer' })
  })

  it('carries on to a message when the agent does not pick up', async () => {
    await online('agent1@x.test')
    expect(await ring()).toContain('<Redirect>')
    const after = await hook(h, `${VOICE}?missed=${A1}&tried=${A1}`, ev())
    expect(after.body).toContain('<Record ')
    expect(await one('select agent_crm_id from call_centre.calls')).toMatchObject({ agent_crm_id: null })
    expect(await one('select status from call_centre.agent_presence')).toMatchObject({ status: 'available' })
  })

  it('holds a caller while agents are busy, and lets one take them', async () => {
    const a = await online('agent1@x.test', 'break')
    await h.pool.query(`update call_centre.agent_presence set status = 'busy'`)
    expect(await ring()).toContain('<Enqueue name="en"')
    expect((await h.get('/api/calls/waiting', a)).json).toMatchObject({ count: 1 })
    await h.pool.query(`update call_centre.agent_presence set status = 'available'`)
    expect((await h.send('POST', '/api/calls/next', a, {})).status).toBe(200)
    const { client_name } = await one<{ client_name: string }>('select client_name from call_centre.agent_presence')
    const bridge = await hook(h, VOICE, ev({ sessionId: 'S2', callerNumber: `sandbox.${client_name}`, clientDialedNumber: '+2347000000000' }))
    expect(bridge.body).toContain('<Dequeue name="en"')
  })
})

describe('recordings', () => {
  it('lists a recording as saving until it is copied, with the talk time', async () => {
    await online('agent1@x.test')
    await ring()
    await hook(h, VOICE, ev({ isActive: '0', durationInSeconds: '90', dialDurationInSeconds: '40', recordingUrl: 'https://voice.africastalking.com/r/b.mp3' }))
    const lead = await h.as('super@x.test')
    expect((await h.get('/api/recordings', lead)).json).toMatchObject([{ seconds: 40, saved: false, voicemail: false }])
  })
})

describe('calls that cannot or did not ring', () => {
  it('does not send a call to a browser whose phone is not signed in', async () => {
    const a = await h.as('agent1@x.test')
    await h.send('PUT', '/api/presence', a, { status: 'available', languages: ['en'], phoneReady: false })
    expect(await ring()).toContain('<Record ')
  })

  it('records an unanswered call as missed and keeps the agent free', async () => {
    await online('agent1@x.test')
    await ring()
    await hook(h, VOICE, ev({ isActive: '0', durationInSeconds: '33' }))
    expect(await one('select disposition from call_centre.calls')).toMatchObject({ disposition: 'missed' })
    expect(await one('select status from call_centre.agent_presence')).toMatchObject({ status: 'available' })
    expect(await one('select reason from call_centre.callbacks')).toMatchObject({ reason: 'Missed call' })
  })
})

describe('what the live carrier actually sends', () => {
  it('understands the voicemail address with the XML entity left in it', async () => {
    await ring()
    const done = await hook(h, `${VOICE}?amp%3Bvoicemail=1`, ev({ recordingUrl: 'https://voice.africastalking.com/r/c.mp3' }))
    expect(done.body).toContain('Thank you')
    expect(await one('select disposition from call_centre.calls')).toMatchObject({ disposition: 'voicemail' })
  })

  it('connects a browser call to the number on the open call and keeps a failure report with it', async () => {
    const a = await online('agent1@x.test')
    expect((await h.send('POST', '/api/calls/dial', a, { phone: '08035550142' })).status).toBe(201)
    const { client_name } = await one<{ client_name: string }>('select client_name from call_centre.agent_presence')
    await h.send('POST', '/api/softphone/report', a, { stage: 'call_failed', code: '478', reason: 'Refused' })
    expect(await one('select body from call_centre.call_notes')).toMatchObject({ body: 'Call did not go through: Refused (478)' })
    const out = await hook(h, VOICE, ev({ sessionId: 'B1', callerNumber: `Sandbox.${client_name}`, clientDialedNumber: '+2348035550142' }))
    expect(out.body).toContain('<Dial phoneNumbers="+2348035550142" record="true"')
  })
})
