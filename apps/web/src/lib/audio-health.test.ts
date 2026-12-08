import { describe, expect, it } from 'vitest'
import { createAudioWatch } from './audio-health'

const run = (samples: [number, number][]) => { const watch = createAudioWatch(); return samples.map(([packetsIn, micEnergy]) => watch({ packetsIn, micEnergy })) }

describe('one-way audio', () => {
  it('says nothing while both sides are heard', () => {
    expect(run(Array.from({ length: 10 }, (_, i) => [(i + 1) * 100, i * 0.01] as [number, number]))).toEqual(Array(10).fill(null))
  })
  it('reports a caller whose sound stops arriving, and clears when it returns', () => {
    const r = run([[100, 0], [200, 0.1], [200, 0.2], [200, 0.3], [200, 0.4], [300, 0.5]])
    expect(r.slice(3)).toEqual([null, 'no_caller', null])
  })
  it('reports a microphone that never makes a sound', () => {
    expect(run(Array.from({ length: 7 }, (_, i) => [(i + 1) * 100, 0] as [number, number])).slice(4)).toEqual([null, 'mic_silent', 'mic_silent'])
  })
  it('does not nag an agent who is only listening after having spoken', () => {
    const r = run([[100, 0], [200, 0.2], ...Array.from({ length: 8 }, (_, i) => [300 + i * 100, 0.2] as [number, number])])
    expect(r.every((x) => x === null)).toBe(true)
  })
})
