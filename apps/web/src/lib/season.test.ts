import { describe, expect, it } from 'vitest'
import { isChristmasPeriod } from './season'

describe('isChristmasPeriod', () => {
  it('runs from 1 December to 6 January in Lagos time', () => {
    expect(isChristmasPeriod(new Date('2026-11-30T22:59:00Z'))).toBe(false)
    expect(isChristmasPeriod(new Date('2026-11-30T23:00:00Z'))).toBe(true)
    expect(isChristmasPeriod(new Date('2027-01-06T22:59:00Z'))).toBe(true)
    expect(isChristmasPeriod(new Date('2027-01-06T23:00:00Z'))).toBe(false)
  })
  it('honours the override', () => {
    expect(isChristmasPeriod(new Date('2026-12-25T12:00:00Z'), 'off')).toBe(false)
    expect(isChristmasPeriod(new Date('2026-06-25T12:00:00Z'), 'christmas')).toBe(true)
  })
})
