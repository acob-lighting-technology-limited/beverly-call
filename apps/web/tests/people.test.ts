import { describe, expect, it } from 'vitest'
import { smsParts } from '@beverly-call/shared'
import { csvField, initials, parseCsv, rowsToContacts } from '../src/lib/people'

describe('contact spreadsheet', () => {
  it('reads quoted cells and matches categories by name', () => {
    const rows = parseCsv('Name,Phone,Categories,Note\r\n"Obi, Ada",08035550142,Solar home system; Staff,"line one\nline two"\r\n')
    expect(rowsToContacts(rows, [{ id: 'shs', label: 'Solar home system' }, { id: 'staff', label: 'Staff' }])).toEqual([
      { name: 'Obi, Ada', phone: '08035550142', organisation: undefined, note: 'line one\nline two', stationId: undefined, categories: ['shs', 'staff'] },
    ])
  })
  it('records marketing consent only when the sheet says yes', () => {
    const [a, b] = rowsToContacts(parseCsv('Name,Phone,Marketing consent\nAda,08035550142,Yes\nBola,08035550143,'), [])!
    expect(a!.smsMarketingOptIn).toBe(true); expect(b!.smsMarketingOptIn).toBeUndefined()
  })
  it('needs a name and a phone column', () => expect(rowsToContacts(parseCsv('a,b\n1,2'), [])).toBeNull())
  it('never lets a cell run as a formula, but keeps phone numbers', () => {
    expect(csvField('=1+1')).toBe(`"'=1+1"`)
    expect(csvField('+2348035550142')).toBe('"+2348035550142"')
  })
  it('makes initials from a name and # from a bare number', () => { expect(initials('Ada Obi')).toBe('AO'); expect(initials(null)).toBe('#') })
  it('counts how many texts a message is billed as', () => {
    expect(smsParts('a'.repeat(160))).toBe(1); expect(smsParts('a'.repeat(161))).toBe(2); expect(smsParts(`😀${'a'.repeat(80)}`)).toBe(2)
  })
})
