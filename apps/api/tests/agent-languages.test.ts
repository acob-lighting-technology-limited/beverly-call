import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { A1, boot, type Harness } from './helpers.js'

let h: Harness
beforeAll(async () => { h = await boot() })
beforeEach(async () => { await h.reset() })

const url = `/api/admin/agents/${A1}/languages`
const beat = (who: Awaited<ReturnType<Harness['as']>>) => h.app.inject({ method: 'PUT', url: '/api/presence', headers: who.headers, payload: { status: 'available', languages: ['en'] } })
const row = async () => (await h.pool.query('select languages from call_centre.agent_presence where agent_crm_id = $1', [A1])).rows[0]

describe('admin-assigned call languages', () => {
  it('overrides what the agent sends until the admin hands the choice back', async () => {
    const agent = await h.as('agent1@x.test'), admin = await h.as('admin@x.test')
    await beat(agent)
    expect((await h.send('PUT', url, admin, { languages: ['ha', 'yo', 'pcm'] })).status).toBe(204)
    expect(await row()).toMatchObject({ languages: ['ha', 'yo', 'pcm'] })
    const r = await beat(agent)
    expect(r.headers['x-languages-assigned']).toBe('1')
    expect(await row()).toMatchObject({ languages: ['ha', 'yo', 'pcm'] })
    expect((await h.send('PUT', url, admin, { languages: null })).status).toBe(204)
    await beat(agent)
    expect(await row()).toMatchObject({ languages: ['en'] })
  })

  it('is for admins only and needs at least one language', async () => {
    const agent = await h.as('agent1@x.test'), sup = await h.as('sup@x.test'), admin = await h.as('admin@x.test')
    for (const who of [agent, sup]) expect((await h.send('PUT', url, who, { languages: ['ha'] })).status).toBe(403)
    expect((await h.send('PUT', url, admin, { languages: [] })).status).toBe(400)
  })
})
