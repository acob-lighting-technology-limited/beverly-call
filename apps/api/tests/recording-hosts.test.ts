import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ingestRecordings } from '../src/jobs/ingest-recordings.js'
import { boot, type Harness } from './helpers.js'

let h: Harness
beforeAll(async () => { h = await boot() })
beforeEach(async () => { await h.reset() })
afterAll(async () => { await h.app.close() })

describe('recording sources', () => {
  it('copies only from the carrier and its subdomains', async () => {
    await h.pool.query(`insert into call_centre.calls (at_session_id, direction, caller_number, queue) values ('H','inbound','0803','general')`)
    const call = (await h.pool.query<{ id: string }>('select id from call_centre.calls')).rows[0]!.id
    const urls = ['https://africastalking.com/a.mp3', 'https://voice.africastalking.com/b.mp3', 'https://evilafricastalking.com/c.mp3', 'https://africastalking.com.evil.test/d.mp3', 'https://127.0.0.1/e.mp3']
    for (const [i, url] of urls.entries()) await h.pool.query(`insert into call_centre.recordings (call_id, storage_key, storage_bucket, source_url, expires_at) values ($1,$2,'b',$3,'infinity')`, [call, `k${i}`, url])
    const fetched: string[] = []
    const f = (async (u: string) => { fetched.push(u); return new Response(new Uint8Array([1])) }) as never
    expect(await ingestRecordings(h.pool, h.fakes.storage, f)).toEqual({ ingested: 2, failed: 3 })
    expect(fetched.sort()).toEqual(urls.slice(0, 2).sort())
  })
})
