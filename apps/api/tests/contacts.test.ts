import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { boot, type Harness } from './helpers.js'

let h: Harness
beforeAll(async () => { h = await boot() })
beforeEach(async () => { await h.reset(); await h.pool.query('delete from call_centre.contacts') })

describe('contact book and dialling', () => {
  it('keeps one name per number however it is typed', async () => {
    const a = await h.as('agent1@x.test')
    await h.send('POST', '/api/contacts', a, { name: 'Ada', phone: '08035550142' })
    await h.send('POST', '/api/contacts', a, { name: 'Ada Obi', phone: '+234 803 555 0142' })
    expect((await h.get('/api/contacts?q=0803', a)).json).toMatchObject([{ name: 'Ada Obi', phone: '+2348035550142' }])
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
