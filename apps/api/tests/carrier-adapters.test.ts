import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { A1, WEBHOOK_SECRET, boot, hook, testEnv, type Harness } from './helpers.js'
import { createCarrier } from '../src/telephony/index.js'
import { parseCallEvent, renderAction } from '../src/telephony/jambonz.js'
import { renderAction as atXml } from '../src/telephony/africastalking.js'

const ev = { sessionId: 'S', active: true, direction: 'inbound', callerNumber: '+2348035550142', durationSeconds: 0 } as const

describe('carrier selection', () => {
  it('defaults to Africa\'s Talking and picks Jambonz from TELEPHONY_PROVIDER', () => {
    expect(createCarrier(testEnv()).webhooks.id).toBe('at')
    expect(createCarrier(testEnv({ TELEPHONY_PROVIDER: 'jambonz' })).webhooks.id).toBe('jambonz')
  })

  it('SMS_PROVIDER sends texts through another carrier but keeps voice on the first', async () => {
    const calls: string[] = []
    const f = (async (url: string) => { calls.push(url); return { ok: true, json: async () => ({ messages: [{ messageId: 'm1', status: { groupName: 'PENDING' } }] }) } }) as never
    const c = createCarrier(testEnv({ TELEPHONY_PROVIDER: 'jambonz', SMS_PROVIDER: 'infobip', INFOBIP_BASE_URL: 'https://x.api.infobip.com', INFOBIP_API_KEY: 'k' }), f)
    expect(c.webhooks.id).toBe('jambonz')
    expect(await c.provider.sendSms('0803 555 0142', 'hi')).toEqual({ ref: 'm1', status: 'PENDING' })
    expect(calls).toEqual(['https://x.api.infobip.com/sms/2/text/advanced'])
  })
})

describe('Jambonz adapter', () => {
  it('parses an application webhook and a status webhook', () => {
    expect(parseCallEvent({ call_sid: 'c1', direction: 'inbound', from: '+2348035550142', call_status: 'trying' })).toMatchObject({ sessionId: 'c1', active: true })
    expect(parseCallEvent({ call_sid: 'c1', from: '+2348035550142', digits: '2' })).toMatchObject({ dtmfDigits: '2', active: true })
    expect(parseCallEvent({ call_sid: 'c1', from: '+2348035550142', call_status: 'completed', duration: 61 })).toMatchObject({ active: false, durationSeconds: 61 })
    expect(parseCallEvent({ from: '+2348035550142' })).toBeNull()
  })

  it('renders each action as verbs', () => {
    const menu = renderAction({ kind: 'language_menu', callbackUrl: 'https://x/y' }, { ...ev }, undefined)
    expect(menu[0]).toMatchObject({ verb: 'gather', actionHook: 'https://x/y', numDigits: 1 })
    expect(renderAction({ kind: 'dial_agent', clientName: 'cc.a1' }, { ...ev }, 'sip.call.test')[1]).toMatchObject({ verb: 'dial', target: [{ type: 'user', name: 'cc.a1@sip.call.test' }] })
    expect(renderAction({ kind: 'no_agent' }, { ...ev }, undefined).at(-1)).toEqual({ verb: 'hangup' })
    expect(renderAction({ kind: 'nothing' }, { ...ev }, undefined)).toEqual([])
  })

  it('ends the call instead of looping the menu when the gather times out', () => {
    const out = renderAction({ kind: 'language_menu', callbackUrl: 'https://x/y' }, { ...ev, gatherTimedOut: true }, undefined)
    expect(out.map((v) => v.verb)).toEqual(['say', 'hangup'])
  })

  it('keeps the Africa\'s Talking XML unchanged', () => {
    expect(atXml({ kind: 'dial_agent', clientName: 'cc.a1', callerId: '+2347000000000' })).toContain('<Dial phoneNumbers="cc.a1" record="true" callerId="+2347000000000"/>')
  })
})

describe('webhook routes on the Jambonz carrier', () => {
  let h: Harness
  beforeAll(async () => { h = await boot({ TELEPHONY_PROVIDER: 'jambonz', JAMBONZ_AGENT_DOMAIN: 'sip.call.test' }) })
  beforeEach(async () => { await h.reset() })
  const post = (url: string, body: unknown, secret = WEBHOOK_SECRET) =>
    h.app.inject({ method: 'POST', url, headers: { 'x-webhook-secret': secret, 'content-type': 'application/json' }, payload: body as never })

  it('mounts on its own path, so the Africa\'s Talking path is gone', async () => {
    expect((await hook(h, '/api/webhooks/at/voice', { sessionId: 'x', isActive: '1', callerNumber: '0803' })).statusCode).toBe(404)
  })

  it('runs menu, routing and call end as JSON verbs, and records the heartbeat under its own name', async () => {
    const a = await h.as('agent1@x.test')
    expect((await h.send('PUT', '/api/presence', a, { status: 'available', languages: ['en', 'ha'] })).status).toBe(204)
    const URL = '/api/webhooks/jambonz/voice'
    expect((await post(URL, { call_sid: 'J1', from: '+2348035550142', call_status: 'trying' }, 'wrong')).statusCode).toBe(401)

    const menu = await post(URL, { call_sid: 'J1', direction: 'inbound', from: '+2348035550142', call_status: 'trying' })
    expect(menu.headers['content-type']).toContain('application/json')
    expect(menu.json()[0]).toMatchObject({ verb: 'gather', actionHook: `https://api.call.test/api/webhooks/jambonz/voice?secret=${WEBHOOK_SECRET}&nokey=1` })

    const routed = await post(URL, { call_sid: 'J1', from: '+2348035550142', call_status: 'in-progress', digits: '2' })
    expect(routed.json()[1]).toMatchObject({ verb: 'dial', target: [{ type: 'user', name: `cc${A1.replace(/-/g, '')}@sip.call.test` }] })

    const ended = await post(URL, { call_sid: 'J1', from: '+2348035550142', call_status: 'completed', duration: 42 })
    expect(ended.json()).toEqual([])
    const row = (await h.pool.query<{ ended_at: Date | null; language: string }>(`select ended_at, language from call_centre.calls where at_session_id = 'J1'`)).rows[0]!
    expect(row.language).toBe('ha')
    expect(row.ended_at).not.toBeNull()
    expect((await h.pool.query(`select 1 from call_centre.webhook_heartbeat where provider = 'jambonz'`)).rowCount).toBe(1)
  })

  it('answers 400 on the SMS callback because Jambonz has no inbound SMS', async () => {
    expect((await post('/api/webhooks/jambonz/sms', { from: '+2348035550142', text: '5' })).statusCode).toBe(400)
  })
})
