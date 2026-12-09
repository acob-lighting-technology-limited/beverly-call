import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { boot, type Harness } from './helpers.js'
import { windowSql, pct, change } from '../src/analytics/windows.js'

let h: Harness
beforeAll(async () => { h = await boot() })
beforeEach(async () => { await h.reset() })

/** Insert an inbound call that started `ago` ago (a Postgres interval), optionally answered after `ring` and ended after `talk` seconds. */
async function call(id: string, ago: string, o: { ring?: number; talk?: number; direction?: string; disposition?: string; ended?: boolean } = {}): Promise<void> {
  const ended = o.ended ?? true
  await h.pool.query(
    `insert into call_centre.calls (at_session_id, direction, caller_number, queue, started_at, answered_at, ended_at, disposition)
     values ($1, $2, '0803', 'general', now() - $3::interval,
             case when $4::int is null then null else now() - $3::interval + ($4::int || ' seconds')::interval end,
             case when $7 then now() - $3::interval + (coalesce($4::int, 0) + coalesce($5::int, 30) || ' seconds')::interval else null end, $6)`,
    [id, o.direction ?? 'inbound', ago, o.ring ?? null, o.talk ?? null, o.disposition ?? null, ended])
}
const rep = async (range: number) => (await h.get(`/api/reports?range=${range}`, await h.as('sup1@x.test'))).json
const ext = async (range: number) => (await h.get(`/api/reports/extras?range=${range}`, await h.as('sup1@x.test'))).json
const metric = async (key: string, period: string) => (await h.get(`/api/metrics/${key}?period=${period}`, await h.as('sup1@x.test'))).json

describe('analytics windows', () => {
  it('"Today" is the Lagos calendar day, not the last 24 hours: a call from yesterday is not counted', async () => {
    const { rows } = await h.pool.query<{ secs: number }>(`select extract(epoch from now() - (date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'))::int secs`)
    const sinceMidnight = rows[0]!.secs
    await call('y1', `${sinceMidnight + 600} seconds`, { ring: 5 })    // 10 minutes before midnight
    await call('t1', '1 second', { ring: 5 })
    expect((await rep(1)).calls).toBe(1)
    expect((await rep(7)).calls).toBe(2)
    expect((await metric('calls', '24h')).current).toBe(1)
    expect((await metric('calls', '7d')).current).toBe(2)
  })

  it('the bars add up to the headline total for every range', async () => {
    for (const [i, ago] of ['1 second', '3 hours', '30 hours', '5 days', '12 days', '27 days'].entries()) await call(`s${i}`, ago, { ring: 5 })
    for (const r of [1, 7, 30]) {
      const x = await rep(r)
      expect(x.buckets.reduce((a: number, b: { calls: number }) => a + b.calls, 0)).toBe(x.calls)
    }
    expect((await rep(30)).calls).toBe(6)
    expect((await rep(30)).buckets).toHaveLength(30)
    expect((await rep(7)).buckets).toHaveLength(7)
  })

  it('handle time is talk time of answered calls: ringing and unanswered calls do not dilute it', async () => {
    await call('a', '10 minutes', { ring: 15, talk: 100 })
    await call('b', '9 minutes', { ring: 5, talk: 200 })
    await call('c', '8 minutes', { ended: true })                      // never answered
    await call('d', '7 minutes', { direction: 'outbound' })              // outbound, not answered
    expect((await rep(1)).avgHandleSeconds).toBe(150)
    expect((await metric('handle_time', '24h')).current).toBe(150)
  })

  it('service level and abandon rate use inbound calls only, and first-call resolution uses answered calls', async () => {
    await call('a', '10 minutes', { ring: 5, talk: 60, disposition: 'Resolved on the call' })   // answered in time
    await call('b', '9 minutes', { ring: 40, talk: 60 })                                        // answered late
    await call('c', '8 minutes', {})                                                             // abandoned
    await call('d', '7 minutes', { direction: 'outbound', ring: 3, talk: 30 })                  // outbound: not in either rate
    const x = await ext(1)
    expect(x.serviceLevelPct).toBe(33)
    expect(x.abandonedPct).toBe(33.3)
    expect((await rep(1)).firstCallResolvedPct).toBe(33)   // 1 resolved of 3 answered calls
  })

  it('compares with the same stretch of the earlier period, and says 0 change when there is nothing to compare', async () => {
    await call('now1', '1 second', { ring: 5 })
    expect((await metric('calls', '7d')).deltaPct).toBe(0)
    await call('prev1', '8 days', { ring: 5 })
    await call('prev2', '9 days', { ring: 5 })
    await call('prev3', '10 days', { ring: 5 })
    // 1 call in this 7 days against the 3 in the 7 days before: down 67%.
    expect((await metric('calls', '7d')).deltaPct).toBe(-67)
  })

  it('an empty period reads as nothing, not as a made-up number', async () => {
    const x = await rep(1)
    expect(x).toMatchObject({ calls: 0, avgHandleSeconds: 0, firstCallResolvedPct: 0 })
    expect((await metric('calls', '24h')).current).toBe(0)
  })

  it('pure helpers', () => {
    expect(pct(1, 3)).toBe(33); expect(pct(1, 3, 1)).toBe(33.3); expect(pct(1, 0)).toBeNull()
    expect(change(1, 3)).toBe(-67); expect(change(5, 0)).toBeNull()
    expect(windowSql(7).from).toContain("interval '6 days'")
  })
})

describe('data check', () => {
  it('reports the Lagos day and flags records that would skew the numbers', async () => {
    const sup = await h.as('sup1@x.test')
    let c = (await h.get('/api/reports/check', sup)).json
    expect(c).toMatchObject({ timezone: 'Africa/Lagos', issues: [] })
    expect(c.periodStart).toMatch(/T00:00:00$/)
    await call('stuck', '5 hours', { ended: false })
    await h.pool.query(`insert into call_centre.calls (at_session_id, direction, caller_number, queue, started_at, ended_at) values ('bw','inbound','0803','general', now(), now() - interval '1 minute')`)
    c = (await h.get('/api/reports/check', sup)).json
    expect(c.issues.map((i: { id: string }) => i.id).sort()).toEqual(['backwards', 'unfinished'])
  })
})
