import { describe, expect, it } from 'vitest'
import { isChristmasSeason, PROMPTS, promptAudio, promptText, recordingFor } from '../src/routing/ivr.js'

const inSeason = new Date('2026-12-25T12:00:00Z')
const outOfSeason = new Date('2027-01-07T12:00:00Z')

describe('seasonal caller greeting', () => {
  it('runs from 1 December to 6 January in Lagos time', () => {
    expect(isChristmasSeason(new Date('2026-11-30T22:59:00Z'), '')).toBe(false)
    expect(isChristmasSeason(new Date('2026-11-30T23:00:00Z'), '')).toBe(true)
    expect(isChristmasSeason(new Date('2027-01-06T22:59:00Z'), '')).toBe(true)
    expect(isChristmasSeason(new Date('2027-01-06T23:00:00Z'), '')).toBe(false)
    expect(isChristmasSeason(inSeason, 'off')).toBe(false)
  })

  it('greets the caller only in season, and only in the opening menu', () => {
    expect(promptText('menu', inSeason)).toBe(`Season's greetings from all of us. ${PROMPTS.menu}`)
    expect(promptText('menu', outOfSeason)).toBe(PROMPTS.menu)
    expect(promptText('hold', inSeason)).toBe(PROMPTS.hold)
  })

  it('uses a Christmas menu recording in season when one is listed', () => {
    const audio = promptAudio('https://cdn.test/prompts', 'menu,christmas/menu')
    expect(recordingFor(audio, 'menu', undefined, inSeason)).toBe('https://cdn.test/prompts/christmas/menu.mp3')
    expect(recordingFor(audio, 'menu', undefined, outOfSeason)).toBe('https://cdn.test/prompts/menu.mp3')
  })
})
