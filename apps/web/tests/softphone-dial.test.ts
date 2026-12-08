import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const events: Record<string, (p?: unknown) => void> = {}
const sdk = { call: vi.fn(), hangup: vi.fn() }
let reply: (r: { failed: boolean; event?: string; code?: string; reason?: string }) => void = () => {}

vi.mock('africastalking-client', () => ({ default: { Client: class { on = (n: string, fn: (p?: unknown) => void) => { events[n] = fn }; call = sdk.call; hangup = sdk.hangup; destroy = () => {} } } }))
vi.mock('../src/lib/phone-tap', () => ({ line: { callSent: false, socket: null }, tapPhoneService: (fn: typeof reply) => { reply = fn } }))
const api = vi.fn(async (_path: string, _init?: unknown) => ({ token: 't' }))
vi.mock('../src/lib/api', () => ({ api: (p: string, i?: unknown) => api(p, i) }))

import { useSoftphone } from '../src/stores/softphone'

async function ready() {
  const phone = useSoftphone()
  phone.start()
  await vi.dynamicImportSettled()
  await vi.advanceTimersByTimeAsync(0)
  events.ready!()
  return phone
}

const rings = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), sound: undefined as undefined | ((s: string) => void) }))
vi.mock('../src/lib/ringtone', () => ({ startRingback: rings.start, stopRingback: rings.stop }))
vi.mock('../src/lib/answer-detect', () => ({ tapRemoteAudio: () => {}, phonePeer: () => null, listenForAnswer: (_v: () => void, onSound: (s: string) => void) => { rings.sound = onSound; return () => {} } }))

describe('placing a call from the browser', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.useFakeTimers(); api.mockClear(); sdk.call.mockClear() })
  afterEach(() => { vi.useRealTimers() })

  it('dials the international form of the number', async () => {
    const phone = await ready()
    expect(phone.call('0816 230 0002')).toBe(true)
    expect(sdk.call).toHaveBeenCalledWith('+2348162300002')
  })

  it('says so, instead of "Calling…" for ever, when the service never answers', async () => {
    const phone = await ready()
    phone.call('08162300002')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(phone.dialling).toBe(false)
    expect(phone.failure).toContain('no answer from the phone service')
    expect(api).toHaveBeenCalledWith('/softphone/report', expect.anything())
    // the call log keeps how far it got, and the phone signs in afresh for the next try
    expect(JSON.stringify(api.mock.calls)).toContain('call never sent, connection closed')
    expect(phone.state).toBe('unavailable')
    expect(phone.outgoing?.stage).toBe('failed')
  })

  it('shows the reason the service gives', async () => {
    const phone = await ready()
    phone.call('08162300002')
    reply({ failed: true, code: '478', reason: 'Refused' })
    expect(phone.failure).toBe('The call did not go through: Refused (478)')
  })

  it('keeps waiting once the service has accepted the request', async () => {
    const phone = await ready()
    phone.call('08162300002')
    reply({ failed: false, event: 'calling' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(phone.dialling).toBe(true)
    expect(phone.failure).toBeNull()
  })
})

describe('the outgoing call screen state', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.useFakeTimers(); api.mockClear(); sdk.call.mockClear(); sdk.hangup.mockClear() })
  afterEach(() => { vi.useRealTimers() })

  it('goes from calling, to ringing, to line open, to answered', async () => {
    const phone = await ready()
    phone.call('08162300002')
    expect(phone.outgoing).toMatchObject({ stage: 'calling', number: '+2348162300002' })
    reply({ failed: false, event: 'progress' })
    expect(phone.outgoing!.stage).toBe('ringing')
    events.callaccepted!()
    expect(phone.outgoing!.stage).toBe('open')
    phone.markAnswered()
    expect(phone.outgoing!.stage).toBe('answered')
    events.hangup!()
    expect(phone.outgoing).toBeNull()
    expect(phone.unanswered).toBe(false)
    expect(phone.ended).toBe(1)
  })

  it('marks the call answered by itself when the server says the carrier connected them', async () => {
    const phone = await ready()
    phone.call('08162300002')
    events.callaccepted!()
    api.mockImplementation(async () => ({ answeredAt: new Date().toISOString() }) as never)
    await vi.advanceTimersByTimeAsync(1600)
    expect(phone.outgoing!.stage).toBe('answered')
    api.mockImplementation(async () => ({ token: 't' }))
  })

  it('stays on screen as ended when the line closes before anyone answered', async () => {
    const phone = await ready()
    phone.call('08162300002')
    events.hangup!()
    expect(phone.outgoing!.stage).toBe('ended')
    expect(phone.unanswered).toBe(true)
  })

  it('shows a failed call as failed, and wrap-up closes it', async () => {
    const phone = await ready()
    phone.call('08162300002')
    reply({ failed: true, reason: 'Refused' })
    expect(phone.outgoing!.stage).toBe('failed')
    phone.finishOutgoing()
    expect(phone.outgoing).toBeNull()
    expect(phone.ended).toBe(1)
  })

  it('ends the call when the server says the network ended it', async () => {
    const phone = await ready()
    phone.call('08030000000'); events.calling!(); events.callaccepted!()
    api.mockImplementation(async (p: string) => (p === '/calls/active' ? { lineEnded: true } : { token: 't' }) as never)
    await vi.advanceTimersByTimeAsync(1600)
    expect(phone.outgoing?.stage).toBe('ended')
    expect(phone.busy).toBe(false)
  })

  it('hang up closes the call even when the service says nothing back', async () => {
    const phone = await ready()
    phone.call('08030000000'); events.calling!(); events.callaccepted!()
    phone.hangup()
    expect(phone.busy).toBe(false)
    expect(phone.outgoing?.stage).toBe('ended')
  })

  it('cancelling hangs up once and counts one ended call', async () => {
    const phone = await ready()
    phone.call('08162300002')
    phone.finishOutgoing()
    events.hangup!()
    expect(sdk.hangup).toHaveBeenCalledTimes(1)
    expect(phone.ended).toBe(1)
    expect(phone.unanswered).toBe(true)
  })

  it('still closes the call when the library throws on hang up', async () => {
    const phone = await ready()
    phone.call('08162300002')
    sdk.hangup.mockImplementationOnce(() => { throw new TypeError('no connection') })
    phone.finishOutgoing()
    expect(phone.busy).toBe(false)
    expect(phone.ended).toBe(1)
  })

  it('keeps a call that lost its connection on screen as failed', async () => {
    const phone = await ready()
    phone.call('08162300002')
    events.offline!()
    expect(phone.outgoing!.stage).toBe('failed')
  })

  it('shows no calling screen when taking a caller off hold', async () => {
    const phone = await ready()
    phone.call('07000000000', { internal: true })
    expect(phone.outgoing).toBeNull()
  })
})

describe('one ring on an outgoing call', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.useFakeTimers(); api.mockClear(); api.mockImplementation(async () => ({ token: 't' })) })
  afterEach(() => { vi.useRealTimers() })

  it('is quiet until the line opens, then leaves the ringing to the network when it sends one', async () => {
    const phone = await ready()
    rings.start.mockClear()
    phone.call('08162300002')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(rings.start).not.toHaveBeenCalled()
    events.callaccepted!()
    rings.sound!('tone')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(rings.start).not.toHaveBeenCalled()
    phone.hangup()
  })
  it('rings itself when the open line stays silent', async () => {
    const phone = await ready()
    rings.start.mockClear()
    phone.call('08162300002')
    events.callaccepted!()
    rings.sound!('silence')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(rings.start).toHaveBeenCalledTimes(1)
    phone.hangup()
  })
})
