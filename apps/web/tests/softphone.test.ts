import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toDialable, useSoftphone } from '../src/stores/softphone'

const handlers: Record<string, (p?: { from?: string }) => void> = {}
const sent: string[] = []
vi.mock('africastalking-client', () => {
  class Client {
    on(name: string, fn: (p?: { from?: string }) => void) { handlers[name] = fn }
    call(to: string) { sent.push(`call ${to}`) }
    answer() { sent.push('answer') }
    hangup() { sent.push('hangup') }
    mute() { sent.push('mute') }
    unmute() { sent.push('unmute') }
    hold() { sent.push('hold') }
    unhold() { sent.push('unhold') }
    dtmf(k: string) { sent.push(`dtmf ${k}`) }
    destroy() { sent.push('destroy') }
  }
  return { default: { Client } }
})
vi.mock('../src/lib/api', () => ({ api: vi.fn(async () => ({ token: 't' })) }))

beforeEach(() => { setActivePinia(createPinia()); sent.length = 0; for (const k of Object.keys(handlers)) delete handlers[k] })

async function ready() {
  const phone = useSoftphone()
  phone.start()
  await vi.waitFor(() => expect(handlers.ready).toBeDefined())
  handlers.ready!()
  return phone
}

describe('softphone', () => {
  it('writes numbers the way the carrier dials them', () => {
    for (const n of ['0803 555 0142', '2348035550142', '+234 803 555 0142']) expect(toDialable(n)).toBe('+2348035550142')
  })

  it('places a call once, passes controls on while connected, and reports the end', async () => {
    const phone = await ready()
    expect(phone.call('08035550142')).toBe(true)
    expect(phone.call('08035550142')).toBe(false)
    phone.setMuted(true)
    handlers.callaccepted!()
    phone.setMuted(true); phone.setHeld(true); phone.dtmf('5')
    handlers.hangup!()
    expect(sent).toEqual(['call +2348035550142', 'mute', 'hold', 'dtmf 5'])
    expect(phone.ended).toBe(1)
    expect(phone.busy).toBe(false)
  })

  it('rings, answers, and does not count a missed ring as an ended call', async () => {
    const phone = await ready()
    handlers.incomingcall!({ from: '+2348035550142' })
    expect(phone.ringing).toBe('+2348035550142')
    phone.answer()
    handlers.hangup!()
    expect(phone.ringing).toBeNull()
    expect(phone.ended).toBe(0)
  })

  it('gives up on a connection that never answers', async () => {
    const phone = useSoftphone()
    vi.useFakeTimers()
    phone.start()
    await vi.waitFor(() => expect(handlers.ready).toBeDefined())
    await vi.advanceTimersByTimeAsync(15_000)
    expect(phone.state).toBe('unavailable')
    phone.stop()
    vi.useRealTimers()
  })

  it('goes unavailable when the carrier drops it, and off when stopped', async () => {
    const phone = await ready()
    handlers.offline!()
    expect(phone.state).toBe('unavailable')
    expect(sent).toContain('destroy')
    phone.stop()
    expect(phone.state).toBe('off')
  })
})
