import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const events: Record<string, (p?: unknown) => void> = {}
const sdk = { call: vi.fn(), hangup: vi.fn() }
let reply: (r: { failed: boolean; event?: string; code?: string; reason?: string }) => void = () => {}

vi.mock('africastalking-client', () => ({ default: { Client: class { on = (n: string, fn: (p?: unknown) => void) => { events[n] = fn }; call = sdk.call; hangup = sdk.hangup; destroy = () => {} } } }))
vi.mock('../src/lib/phone-tap', () => ({ tapPhoneService: (fn: typeof reply) => { reply = fn } }))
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
