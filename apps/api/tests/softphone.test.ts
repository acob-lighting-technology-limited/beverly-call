import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { A1, boot, hook, type Harness } from './helpers.js'

let h: Harness
beforeAll(async () => { h = await boot({ AT_USERNAME: 'beverly-call' }) })
beforeEach(async () => { await h.reset() })

const VOICE = '/api/webhooks/at/voice'
const CLIENT = `cc${A1.replace(/-/g, '')}`
const SIP = `beverly-call.${CLIENT}`

async function online(extra: Record<string, unknown> = {}) {
  const a = await h.as('agent1@x.test')
  expect((await h.send('PUT', '/api/presence', a, { status: 'available', languages: ['en'], ...extra })).status).toBe(204)
}
const openOutbound = () => h.pool.query(
  `insert into call_centre.calls (at_session_id, direction, caller_number, queue, agent_crm_id, answered_at) values ('out-1','outbound','0803 555 0142','outbound',$1, now())`, [A1])
const dial = (over: Record<string, string> = {}) =>
  hook(h, VOICE, { sessionId: 'AT-9', isActive: '1', direction: 'Inbound', callerNumber: SIP, clientDialedNumber: '+2348035550142', ...over })

describe('browser softphone', () => {
  it('ignores a client name sent by the browser', async () => {
    await online({ clientName: 'someoneelse' })
    expect((await h.pool.query<{ client_name: string }>('select client_name from call_centre.agent_presence')).rows[0]!.client_name).toBe(CLIENT)
  })

  it('rings an inbound caller through to <username>.<clientName>', async () => {
    await online()
    const ev = { sessionId: 'IN-1', isActive: '1', callerNumber: '+2348035550142', direction: 'Inbound' }
    await hook(h, VOICE, ev)
    expect((await hook(h, VOICE, { ...ev, dtmfDigits: '1' })).body).toContain(`<Dial phoneNumbers="${SIP}"`)
  })

  it('connects an outgoing browser call only to the open call’s customer, and keeps it open for wrap-up', async () => {
    await online(); await openOutbound()
    expect((await dial()).body).toContain('<Dial phoneNumbers="+2348035550142" record="true" callerId="+2347000000000"/>')
    await dial({ isActive: '0', durationInSeconds: '30', amount: 'NGN 12.5', recordingUrl: 'https://rec.test/o.mp3' })
    const c = await h.pool.query<{ at_session_id: string; ended_at: Date | null; cost_ngn: string }>('select at_session_id, ended_at, cost_ngn from call_centre.calls')
    expect(c.rowCount).toBe(1)
    expect(c.rows[0]).toMatchObject({ at_session_id: 'AT-9', ended_at: null })
    expect(Number(c.rows[0]!.cost_ngn)).toBe(12.5)
    expect((await h.pool.query('select 1 from call_centre.recordings')).rowCount).toBe(1)
  })

  it('tells the agent’s screen when the carrier has ended the call', async () => {
    await online(); await openOutbound()
    const a = await h.as('agent1@x.test')
    await dial()
    expect((await h.get('/api/calls/active', a)).json.lineEnded).toBe(false)
    // As the carrier sends it: finished, with a recording and the talk time.
    await h.pool.query(`update call_centre.calls set started_at = now() - interval '40 seconds', answered_at = now() - interval '40 seconds'`)
    await dial({ isActive: '0', callSessionState: 'Completed', durationInSeconds: '15', dialDurationInSeconds: '14', recordingUrl: 'https://rec.test/e.mp3' })
    const after = (await h.get('/api/calls/active', a)).json
    expect(after.lineEnded).toBe(true)
    expect(after.answeredAt).toEqual(expect.any(String))
  })

  it('refuses any other number, or a softphone with no open outgoing call', async () => {
    await online()
    expect((await dial()).body).toContain('<Reject/>')
    await openOutbound()
    expect((await dial({ clientDialedNumber: '+2348099999999' })).body).toContain('<Reject/>')
  })
})
