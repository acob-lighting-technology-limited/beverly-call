import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { boot, hook, testEnv, type Harness } from './helpers.js'
import { createCarrier } from '../src/telephony/index.js'

let h: Harness
beforeAll(async () => { h = await boot() })
beforeEach(async () => {
  await h.reset()
  await h.pool.query('delete from call_centre.contacts')
  await h.pool.query('delete from call_centre.sms_campaigns')
})
const post = (url: string, who: { headers: Record<string, string> }, body?: unknown) => h.send('POST', url, who, body)

describe('contact book and dialling', () => {
  it('keeps one name per number however it is typed', async () => {
    const a = await h.as('agent1@x.test')
    await h.send('POST', '/api/contacts', a, { name: 'Ada', phone: '08035550142' })
    await h.send('POST', '/api/contacts', a, { name: 'Ada Obi', phone: '+234 803 555 0142' })
    expect((await h.get('/api/contacts?q=0803', a)).json.contacts).toMatchObject([{ name: 'Ada Obi', phone: '+2348035550142' }])
  })

  it('opens an outbound call to a Nigerian number only', async () => {
    const a = await h.as('agent1@x.test')
    expect((await h.send('POST', '/api/calls/dial', a, { phone: '+14155550100' })).status).toBe(422)
    expect((await h.send('POST', '/api/calls/dial', a, { phone: '08035550142' })).status).toBe(201)
    expect((await h.send('POST', '/api/calls/dial', a, { phone: '08035550143' })).status).toBe(409)
  })

  it('lets an admin handle calls only while Take calls is on', async () => {
    const admin = await h.as('admin@x.test')
    const beat = (takeCalls: boolean) => h.send('PUT', '/api/presence', admin, { status: 'available', languages: ['en'], takeCalls })
    await beat(false)
    expect((await h.get('/api/calls/active', admin)).status).toBe(403)
    await beat(true)
    expect((await h.get('/api/calls/active', admin)).status).toBe(200)
  })
})

describe('contact categories', () => {
  it('files a contact under several categories and filters by category and station', async () => {
    const a = await h.as('agent1@x.test')
    await post('/api/contacts', a, { name: 'Ada', phone: '08035550142', categories: ['shs', 'mini_grid'], stationId: 'ikeja' })
    await post('/api/contacts', a, { name: 'Bola', phone: '08035550143', categories: ['shs'] })
    await post('/api/contacts', a, { name: 'Chi', phone: '08035550144' })
    const names = async (query: string) => (await h.get(`/api/contacts?${query}`, a)).json.contacts.map((c: { name: string }) => c.name)
    expect(await names('category=shs')).toEqual(['Ada', 'Bola'])
    expect(await names('category=mini_grid&station=IKEJA')).toEqual(['Ada'])
    expect(await names('category=none')).toEqual(['Chi'])
    const groups = (await h.get('/api/contacts/groups', a)).json
    expect(groups.categories.find((c: { id: string }) => c.id === 'shs').contacts).toBe(2)
    expect(groups.stations).toEqual({ IKEJA: 1 })
  })

  it('lets leads add, rename and delete categories without losing contacts', async () => {
    const a = await h.as('agent1@x.test'), sup = await h.as('sup@x.test')
    expect((await post('/api/contacts/categories', a, { label: 'Water pumps' })).status).toBe(403)
    const made = (await post('/api/contacts/categories', sup, { label: 'Water pumps' })).json
    expect((await post('/api/contacts/categories', sup, { label: 'water PUMPS' })).status).toBe(409)
    await post('/api/contacts', a, { name: 'Ada', phone: '08035550142', categories: [made.id, 'shs'] })
    expect((await h.send('PUT', `/api/contacts/categories/${made.id}`, sup, { label: 'Solar pumps', byStation: true })).status).toBe(204)
    expect((await h.send('DELETE', `/api/contacts/categories/${made.id}`, { headers: { cookie: sup.cookie, origin: sup.headers.origin! } })).status).toBe(204)
    expect((await h.get('/api/contacts', a)).json.contacts[0].categories).toEqual(['shs'])
  })

  it('edits a number without making a second contact, and refuses someone else’s number', async () => {
    const a = await h.as('agent1@x.test')
    const ada = (await post('/api/contacts', a, { name: 'Ada', phone: '08035550142' })).json
    await post('/api/contacts', a, { name: 'Bola', phone: '08035550143' })
    expect((await h.send('PUT', `/api/contacts/${ada.id}`, a, { name: 'Ada', phone: '+2348035550143' })).status).toBe(409)
    expect((await h.send('PUT', `/api/contacts/${ada.id}`, a, { name: 'Ada', phone: '08035550199' })).status).toBe(200)
    expect((await h.get('/api/contacts', a)).json.total).toBe(2)
    expect((await h.get('/api/contacts/lookup?phone=08035550199', a)).json.contact.name).toBe('Ada')
  })

  it('imports a sheet without overwriting saved numbers', async () => {
    const sup = await h.as('sup@x.test')
    await post('/api/contacts', sup, { name: 'Ada', phone: '08035550142' })
    const r = await post('/api/contacts/import', sup, { contacts: [{ name: 'Other', phone: '+2348035550142' }, { name: 'Bola', phone: '08035550143' }, { name: '', phone: 'x' }] })
    expect(r.json).toEqual({ added: 1, existing: 1, invalid: 1 })
    expect((await h.get('/api/contacts?q=Ada', sup)).json.total).toBe(1)
  })
})

describe('bulk SMS', () => {
  const people = async (sup: { headers: Record<string, string> }) => {
    await post('/api/contacts', sup, { name: 'Ada Obi', phone: '08035550142', categories: ['shs'] })
    await post('/api/contacts', sup, { name: 'Bola', phone: '08035550143', categories: ['shs'] })
    await post('/api/contacts', sup, { name: 'Chi', phone: '08035550144', categories: ['shs'], smsOptOut: true })
  }
  const audience = { kind: 'service', categories: ['shs'], numbers: ['+2348035550142', '08035550145', '12345678'] }

  it('counts each person once and leaves out opt-outs and bad numbers', async () => {
    const sup = await h.as('sup@x.test')
    await people(sup)
    expect((await post('/api/sms/preview', sup, audience)).json).toMatchObject({ recipients: 3, optedOut: 1, duplicates: 1, invalid: 1 })
    expect((await post('/api/sms/preview', await h.as('agent1@x.test'), audience)).status).toBe(403)
  })

  it('sends each person one personal text, however often send is pressed', async () => {
    const sup = await h.as('sup@x.test')
    await people(sup)
    expect((await post('/api/sms/campaigns', sup, { title: 'Outage', message: 'Hi {name}', audience, expected: 2 })).status).toBe(409)
    const made = await post('/api/sms/campaigns', sup, { title: 'Outage', message: 'Hi {name}', audience, expected: 3 })
    expect(made.status).toBe(201)
    expect(h.fakes.provider.sms).toHaveLength(0)
    const sent = (await post(`/api/sms/campaigns/${made.json.id}/send`, sup)).json
    await post(`/api/sms/campaigns/${made.json.id}/send`, sup)
    expect(sent).toMatchObject({ status: 'done', sent: 3, failed: 0, queued: 0 })
    expect(h.fakes.provider.sms.map((m) => m.text).sort()).toEqual(['Hi Ada', 'Hi Bola', 'Hi Customer'])
  })

  it('stops texting someone who replies STOP', async () => {
    const sup = await h.as('sup@x.test')
    await people(sup)
    const made = await post('/api/sms/campaigns', sup, { title: 'T', message: 'Hello', audience, expected: 3 })
    await hook(h, '/api/webhooks/at/sms', { from: '+2348035550143', text: 'Stop' })
    const sent = (await post(`/api/sms/campaigns/${made.json.id}/send`, sup)).json
    expect(sent.sent).toBe(2)
    expect(h.fakes.provider.sms.some((m) => m.to === '+2348035550143')).toBe(false)
  })

  // Africa's Talking answers 201 even when it refuses the text.
  const refusals = [
    { SMSMessageData: { Message: 'Sent to 0/1', Recipients: [{ status: 'InvalidSenderId' }] }, reason: 'SMS not sent: InvalidSenderId' },
    { SMSMessageData: { Message: 'InsufficientBalance', Recipients: [] }, reason: 'SMS not sent: InsufficientBalance' },
  ]
  const refuse = (SMSMessageData: unknown) => {
    const f = (async () => ({ ok: true, status: 201, json: async () => ({ SMSMessageData }) })) as never
    const at = createCarrier(testEnv({ AT_USERNAME: 'sandbox', AT_API_KEY: 'k' }), f).provider
    vi.mocked(h.fakes.provider.sendSms).mockImplementationOnce((to, text) => at.sendSms(to, text))
  }

  it.each(refusals)('records a refused single text as failed and says why: $reason', async ({ SMSMessageData, reason }) => {
    refuse(SMSMessageData)
    const r = await post('/api/customers/sms', await h.as('agent1@x.test'), { phone: '08035550142', text: 'Hello' })
    expect(r.status).toBe(502)
    expect(r.json).toEqual({ result: 'failed', error: reason })
    expect((await h.pool.query('select status from call_centre.sms_log')).rows).toEqual([{ status: `failed: ${reason}` }])
  })

  it.each(refusals)('records a refused bulk text as failed with the reason: $reason', async ({ SMSMessageData, reason }) => {
    const sup = await h.as('sup@x.test')
    const made = await post('/api/sms/campaigns', sup, { title: 'T', message: 'Hello', audience: { kind: 'service', numbers: ['08035550142'] }, expected: 1 })
    refuse(SMSMessageData)
    expect((await post(`/api/sms/campaigns/${made.json.id}/send`, sup)).json).toMatchObject({ sent: 0, failed: 1 })
    expect((await h.get(`/api/sms/campaigns/${made.json.id}`, sup)).json.recipients).toMatchObject([{ status: 'failed', error: reason }])
  })

  it('sends marketing only to people who agreed, and only between 8am and 8pm Lagos time', async () => {
    let sup = await h.as('sup@x.test')
    await people(sup)
    await post('/api/contacts', sup, { name: 'Ada Obi', phone: '08035550142', categories: ['shs'], smsMarketingOptIn: true })
    await post('/api/contacts', sup, { name: 'Bola', phone: '08035550143', categories: ['shs'], smsMarketingOptIn: true })
    // Saving again without saying anything about consent keeps it.
    await post('/api/contacts', sup, { name: 'Ada Obi', phone: '08035550142', categories: ['shs'] })
    const offer = { categories: ['shs'], numbers: ['08035550145'] }   // kind left out: treated as marketing
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T11:00:00Z`))
      sup = await h.as('sup@x.test')   // a jump in the clock ends the old session
      expect((await post('/api/sms/preview', sup, offer)).json).toMatchObject({ recipients: 2, noConsent: 1, optedOut: 1, open: true })
      const made = await post('/api/sms/campaigns', sup, { title: 'Offer', message: 'Hi {name}', audience: offer, expected: 2 })
      expect(made.status).toBe(201)
      await h.pool.query(`update call_centre.contacts set sms_marketing_opt_in = false where name = 'Bola'`)

      vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T19:00:00Z`))   // 8pm in Lagos
      sup = await h.as('sup@x.test')   // a jump in the clock ends the old session
      const late = await post(`/api/sms/campaigns/${made.json.id}/send`, sup)
      expect(late.status).toBe(409)
      expect(h.fakes.provider.sms).toHaveLength(0)
      expect((await post('/api/sms/campaigns', sup, { title: 'Offer', message: 'Hello', audience: offer, expected: 1 })).status).toBe(409)
      expect((await post('/api/sms/preview', sup, { ...offer, kind: 'service' })).json).toMatchObject({ recipients: 3, noConsent: 0, open: true })

      vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T07:00:00Z`))   // 8am in Lagos
      sup = await h.as('sup@x.test')   // a jump in the clock ends the old session
      expect((await post(`/api/sms/campaigns/${made.json.id}/send`, sup)).json).toMatchObject({ status: 'done', sent: 1 })
      expect(h.fakes.provider.sms.map((m) => m.text)).toEqual(['Hi Ada'])
    } finally { vi.useRealTimers() }
  })

  it('cancels what has not gone yet', async () => {
    const sup = await h.as('sup@x.test')
    await people(sup)
    const made = await post('/api/sms/campaigns', sup, { title: 'T', message: 'Hello', audience, expected: 3 })
    expect((await post(`/api/sms/campaigns/${made.json.id}/cancel`, sup)).json.status).toBe('cancelled')
    await post(`/api/sms/campaigns/${made.json.id}/send`, sup)
    expect(h.fakes.provider.sms).toHaveLength(0)
  })

  it('reaches Beverly customers by station, wherever Beverly records the station', async () => {
    const { boot: start } = await import('./helpers.js')
    const db = await start({ BEVERLY_READ_MODE: 'db' })
    const id = '00000000-0000-4000-8000-0000000000aa'
    await db.pool.query(`insert into public.customers (id, full_name, phone) values ($1, 'Musa Garba', '08035550142')`, [id])
    await db.pool.query(`insert into public.customer_meters (customer_id, meter_id, station_id, status) values ($1, 'M1', 'Kano North', 'approved')`, [id])
    const sup = await db.as('sup@x.test')
    const r = await db.send('POST', '/api/sms/preview', sup, { kind: 'service', stations: ['KANO NORTH'] })
    expect(r.json).toMatchObject({ recipients: 1, sample: [{ phone: '+2348035550142', name: 'Musa Garba' }] })
    expect((await db.get('/api/calls/log', sup)).status).toBe(200)
  })
})
