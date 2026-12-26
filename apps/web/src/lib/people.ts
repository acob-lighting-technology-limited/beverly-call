/** Small helpers shared by the screens that list people: initials for the round tile, and CSV in and out. */
export const initials = (name: string | null | undefined): string =>
  (name ?? '').replace(/[^\p{L} ]/gu, '').split(' ').filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '#'

/** A spreadsheet cell. A leading = + - @ is neutralised so it is never run as a formula; a phone number keeps its plus. */
export const csvField = (v: unknown): string => {
  const s = String(v ?? '')
  return `"${(/^[=@\t\r]|^[+-](?!\d+$)/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
}

export function downloadCsv(file: string, head: string[], rows: unknown[][]): void {
  const text = [head, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8' }))
  Object.assign(document.createElement('a'), { href: url, download: `${file}-${new Date().toISOString().slice(0, 10)}.csv` }).click()
  URL.revokeObjectURL(url)
}

/** Reads CSV, including quoted cells with commas and line breaks. Semicolons and tabs work too, as spreadsheets save them. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '')
  const first = src.split(/\r?\n/, 1)[0] ?? ''
  const sep = first.includes('\t') ? '\t' : !first.includes(',') && first.includes(';') ? ';' : ','
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && !cell) quoted = true
    else if (c === sep) { row.push(cell.trim()); cell = '' }
    else if (c === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = '' }
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row) }
  return rows.filter((r) => r.some(Boolean))
}

export interface ImportRow { name: string; phone: string; organisation?: string; note?: string; categories: string[]; stationId?: string; smsMarketingOptIn?: true }
/** Turns a sheet with a header row into contacts. Categories are matched by name; several are separated with ; or |. */
export function rowsToContacts(rows: string[][], categories: { id: string; label: string }[]): ImportRow[] | null {
  const head = (rows[0] ?? []).map((h) => h.toLowerCase())
  const col = (...names: string[]): number => head.findIndex((h) => names.some((n) => h.includes(n)))
  const name = col('name'), phone = col('phone', 'number', 'mobile')
  if (name < 0 || phone < 0) return null
  const org = col('organisation', 'organization', 'company'), note = col('note'), cat = col('categor', 'service'), station = col('station'), consent = col('marketing', 'consent')
  const byLabel = new Map(categories.map((c) => [c.label.toLowerCase(), c.id]))
  return rows.slice(1).map((r) => ({
    name: r[name] ?? '', phone: (r[phone] ?? '').replace(/^'/, ''),
    organisation: r[org] || undefined, note: r[note] || undefined, stationId: r[station] || undefined,
    categories: (r[cat] ?? '').split(/[;|]/).map((x) => byLabel.get(x.trim().toLowerCase())).filter((x): x is string => !!x),
    ...(/^(yes|y|true|1)$/i.test(r[consent] ?? '') ? { smsMarketingOptIn: true as const } : {}),
  }))
}
