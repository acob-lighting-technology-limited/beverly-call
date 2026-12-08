import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { boot, hook, type Harness } from './helpers.js'

let h: Harness
beforeAll(async () => { h = await boot() })
beforeEach(async () => { await h.reset() })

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
    const list = (await h.get('/api/calls/log?q=08035550142', sup)).json as Row[]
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
    const list = (await h.get('/api/calls/log?q=8035550142', sup)).json as (Row & { direction: string; seconds: number | null })[]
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
    const mine = (await h.get('/api/calls/log', a1)).json as Row[]
    expect(mine).toHaveLength(1)
    expect(mine[0]!.costNgn).toBeNull()
    const all = (await h.get('/api/calls/log', sup)).json as Row[]
    expect(all).toHaveLength(2)
    const other = all.find((r) => r.outcome === 'In progress')!
    expect((await h.get(`/api/calls/log/${other.id}`, a1)).status).toBe(404)
  })
})
