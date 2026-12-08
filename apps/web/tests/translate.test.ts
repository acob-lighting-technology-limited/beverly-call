import { describe, expect, it } from 'vitest'
import { ROWS } from '../src/lib/translations'
import { tr, translatePage } from '../src/lib/translate'

const slots = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join()

describe('interface translations', () => {
  it('gives every phrase all three languages with the same placeholders', () => {
    for (const line of ROWS.trim().split('\n')) {
      const row = line.split('|')
      expect(row.length, line).toBe(4)
      for (const cell of row) {
        expect(cell.trim(), line).toBe(cell)
        expect(cell, line).toBeTruthy()
        expect(slots(cell), line).toBe(slots(row[0]!))
      }
    }
  })
  it('translates whole phrases and filled-in ones, and leaves other text alone', () => {
    translatePage('ha')
    expect(tr('Settings')).toBe('Saituna')
    expect(tr(' Answer ')).toBe(' Amsa ')
    expect(tr('You chose Break')).toBe('Ka zaɓi Hutu')
    expect(tr('Musa Garba')).toBe('Musa Garba')
    translatePage('en')
    expect(tr('Settings')).toBe('Settings')
  })
})
