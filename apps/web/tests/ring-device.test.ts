import { afterEach, describe, expect, it, vi } from 'vitest'
import { alertDevice } from '../src/lib/ring-device'

afterEach(() => { alertDevice(null); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('alerting the device', () => {
  it('tells the desktop app, and keeps a phone vibrating until the ringing stops', () => {
    vi.useFakeTimers()
    const ringing = vi.fn(), vibrate = vi.fn()
    vi.stubGlobal('beverlyDesktop', { ringing })
    vi.stubGlobal('navigator', { vibrate })
    alertDevice('0803')
    expect(ringing).toHaveBeenLastCalledWith('0803')
    vi.advanceTimersByTime(5000)
    expect(vibrate.mock.calls.length).toBe(3)
    alertDevice(null)
    expect(ringing).toHaveBeenLastCalledWith(null)
    expect(vibrate).toHaveBeenLastCalledWith(0)
    vi.advanceTimersByTime(5000)
    expect(vibrate.mock.calls.length).toBe(4)
  })

  it('does nothing harmful in a plain browser without vibration', () => {
    vi.stubGlobal('navigator', {})
    expect(() => alertDevice('0803')).not.toThrow()
  })
})
