import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { boot, hook, type Harness } from './helpers.js'

let h: Harness
beforeAll(async () => { h = await boot() })
beforeEach(async () => { await h.reset(); await h.pool.query('delete from call_centre.contacts') })

const ring = (sessionId: string, extra: Record<string, string> = {}) =>
  hook(h, '/api/webhooks/at/voice', { sessionId, isActive: '1', direction: 'inbound', callerNumber: '+2348035550142', ...extra })
interface Row { id: string; outcome: string; callsFromNumber: number; costNgn: number | null }

describe('call log', () => {
  it('lists every call with its outcome and the other calls from that number', async () => {
    await ring('A')
    await ring('A', { isActive: '0', amount: 'NGN 1.70' })   // hung up at the menu
    await ring('B')
    await ring('B', { dtmfDigits: '1' })                     // nobody signed in
    const sup = await h.as('sup@x.test')
    const list = (await h.get('/api/calls/log?q=08035550142', sup)).json.rows as Row[]
    expect(list.map((r) => r.outcome).sort()).toEqual(['Left at the menu', 'No agent free'])
    expect(list.every((r) => r.callsFromNumber === 2)).toBe(true)
    const left = list.find((r) => r.outcome === 'Left at the menu')!
    expect(left.costNgn).toBe(1.7)
    const detail = (await h.get(`/api/calls/log/${left.id}`, sup)).json as { history: Row[] }
    expect(detail.history).toHaveLength(1)
  })

  it('times a call by the talk, not by how long the record stayed open', async () => {
    const sup = await h.as('sup@x.test')
    await h.pool.query(`insert into call_centre.calls (at_session_id, direction, caller_number, queue, agent_crm_id, started_at, answered_at, ended_at, disposition)
      values ('O', 'outbound', '+2348035550142', 'outbound', 'x', now() - interval '10 minutes', now() - interval '10 minutes', now(), 'Resolved on the call'),
             ('I', 'inbound', '0803 555 0142', 'general', 'x', now() - interval '10 minutes', now() - interval '2 minutes', now(), null)`)
    const list = (await h.get('/api/calls/log?q=8035550142', sup)).json.rows as (Row & { direction: string; seconds: number | null })[]
    expect(list).toHaveLength(2)
    expect(list.every((r) => r.callsFromNumber === 2)).toBe(true)
    expect(list.find((r) => r.direction === 'outbound')!.seconds).toBeNull()
    expect(list.find((r) => r.direction === 'inbound')!.seconds).toBe(120)
  })

  it('shows agents missed calls without cost, and never another agent’s call', async () => {
    const a1 = await h.as('agent1@x.test'), sup = await h.as('sup@x.test')
    await ring('A')
    await ring('A', { isActive: '0', amount: 'NGN 1.70' })
    await h.pool.query(`insert into call_centre.calls (at_session_id, direction, caller_number, queue, agent_crm_id) values ('C', 'inbound', '+2348000000000', 'general', 'someone-else')`)
    const mine = (await h.get('/api/calls/log', a1)).json.rows as Row[]
    expect(mine).toHaveLength(1)
    expect(mine[0]!.costNgn).toBeNull()
    const all = (await h.get('/api/calls/log', sup)).json.rows as Row[]
    expect(all).toHaveLength(2)
    const other = all.find((r) => r.outcome === 'In progress')!
    expect((await h.get(`/api/calls/log/${other.id}`, a1)).status).toBe(404)
  })

  it('puts the saved name on a call however the number is written, and drops it when the contact goes', async () => {
    const sup = await h.as('sup@x.test')
    await h.pool.query(`insert into call_centre.calls (at_session_id, direction, caller_number, queue, started_at, ended_at)
      values ('N1', 'inbound', '+2348031112222', 'general', now(), now()), ('N2', 'inbound', '0803 111 2222', 'general', now(), now())`)
    const saved = (await h.send('POST', '/api/contacts', sup, { name: 'Bola Ade', phone: '08031112222' })).json
    for (const q of ['Bola', '08031112222', '%2B2348031112222', '803 111']) {
      const page = (await h.get(`/api/calls/log?q=${q.replace(/ /g, '%20')}`, sup)).json
      expect(page.total, q).toBe(2)
      expect(page.rows.map((r: { name: string }) => r.name)).toEqual(['Bola Ade', 'Bola Ade'])
    }
    await h.send('DELETE', `/api/contacts/${saved.id}`, { headers: { cookie: sup.cookie, origin: sup.headers.origin! } })
    expect((await h.get('/api/calls/log', sup)).json.rows[0].name).toBeNull()
  })

  it('filters and pages on the server, and counts the whole period', async () => {
    const sup = await h.as('sup@x.test')
    await h.pool.query(`insert into call_centre.calls (at_session_id, direction, caller_number, queue, agent_crm_id, started_at, ended_at, disposition)
      select 'P' || g, case when g % 2 = 0 then 'inbound' else 'outbound' end, '+23480300000' || lpad(g::text, 2, '0'), 'general', null, now() - make_interval(mins => g), now(), null from generate_series(1, 10) g`)
    const page = (await h.get('/api/calls/log?filter=missed&limit=2&offset=2', sup)).json
    expect(page).toMatchObject({ total: 5, calls: 10, missed: 5, numbers: 10 })
    expect(page.rows).toHaveLength(2)
    expect(page.rows.every((r: { missed: boolean }) => r.missed)).toBe(true)
    expect((await h.get('/api/calls/log?number=08030000003', sup)).json.total).toBe(1)
  })
})
