import { describe, expect, it } from 'vitest'
import { classify, createAnswerDetector } from '../src/lib/answer-detect'

const BIN = 48000 / 2048
/** A spectrum that is quiet everywhere except the given frequencies. */
function spectrum(peaks: number[], floor = -100): Float32Array {
  const db = new Float32Array(1024).fill(floor)
  for (const hz of peaks) db[Math.round(hz / BIN)] = -20
  return db
}

describe('hearing the pick-up', () => {
  it('knows silence, a ringing tone and a voice apart', () => {
    expect(classify(spectrum([]), BIN)).toBe('silence')
    expect(classify(spectrum([425]), BIN)).toBe('tone')
    expect(classify(spectrum([400, 450]), BIN)).toBe('tone')
    expect(classify(spectrum([250, 500, 750, 1000, 1500, 2200, 2900]), BIN)).toBe('voice')
  })

  it('needs about half a second of voice, so ringing and clicks do not count', () => {
    const heard = createAnswerDetector()
    for (let i = 0; i < 40; i++) expect(heard(i % 10 < 4 ? 'tone' : 'silence')).toBe(false)
    expect(heard('voice')).toBe(false)
    const rest = [1, 2, 3, 4].map(() => heard('voice'))
    expect(rest).toEqual([false, false, false, true])
  })
})
