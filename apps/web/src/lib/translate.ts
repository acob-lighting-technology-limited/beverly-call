import type { InterfaceLocale } from '@beverly-call/shared'
import { ROWS } from './translations'

/**
 * Translates the English the screens render into the chosen interface language, in the page itself, so every
 * component (including toasts and dialogs added later) is covered without touching each one.
 * Only whole phrases listed in translations.ts are replaced; anything else, such as customer data, is left alone.
 * Mark an element translate="no" to keep its text as it is.
 */
const COLUMN: Record<InterfaceLocale, number> = { en: 0, yo: 1, ha: 2, ig: 3 }
const exact = new Map<string, string[]>()
const patterns: { re: RegExp; slots: number[]; row: string[] }[] = []
for (const line of ROWS.trim().split('\n')) {
  const row = line.split('|')
  const en = row[0]!
  if (!en.includes('{')) { exact.set(en, row); continue }
  const slots: number[] = []
  const source = en.split(/\{(\d)\}/).map((part, i) => {
    if (i % 2) { slots.push(Number(part)); return '(.*?)' }
    return part.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')
  }).join('')
  patterns.push({ re: new RegExp(`^${source}$`), slots, row })
}
// The most specific pattern wins: "Theme: {0}. Click to change" before "Theme: {0}".
patterns.sort((a, b) => b.row[0]!.length - a.row[0]!.length)

let lang: InterfaceLocale = 'en'

/** The phrase in the current language, or unchanged when it is not one of ours. Surrounding space is kept. */
export function tr(text: string): string {
  if (lang === 'en') return text
  const key = text.replace(/\s+/g, ' ').trim()
  if (!key) return text
  const col = COLUMN[lang]
  let out = exact.get(key)?.[col]
  if (out === undefined) {
    for (const p of patterns) {
      const m = p.re.exec(key)
      if (!m) continue
      // A filled-in value may itself be a phrase of ours ("You chose Break").
      out = p.row[col]!.replace(/\{(\d)\}/g, (_, n) => { const v = m[p.slots.indexOf(Number(n)) + 1] ?? ''; return exact.get(v)?.[col] ?? v })
      break
    }
  }
  if (out === undefined) return text
  return text.slice(0, text.length - text.trimStart().length) + out + text.slice(text.trimEnd().length)
}

const ATTRS = ['title', 'placeholder', 'aria-label']
interface Seen { source: string; shown: string }
const texts = new WeakMap<Text, Seen>()
const attrs = new WeakMap<Element, Record<string, Seen>>()

/** What to show now, remembering the English so another language (or English again) can be applied later. */
function next(current: string, seen: Seen | undefined): Seen {
  const source = seen && seen.shown === current ? seen.source : current
  return { source, shown: tr(source) }
}

function text(node: Text): void {
  const parent = node.parentElement
  if (!parent || parent.closest('[translate="no"], script, style, textarea')) return
  const s = next(node.data, texts.get(node))
  texts.set(node, s)
  if (s.shown === node.data) return
  // An option without a value submits its text: pin the English so the server still receives it.
  if (parent instanceof parent.ownerDocument.defaultView!.HTMLOptionElement && !parent.hasAttribute('value')) parent.setAttribute('value', s.source.trim())
  node.data = s.shown
}

function attribute(el: Element, name: string): void {
  const current = el.getAttribute(name)
  if (current === null || el.closest('[translate="no"]')) return
  const mine = attrs.get(el) ?? {}
  const s = next(current, mine[name])
  mine[name] = s
  attrs.set(el, mine)
  if (s.shown !== current) el.setAttribute(name, s.shown)
}

function walk(node: Node): void {
  if (node.nodeType === 3) return text(node as Text)
  if (node.nodeType !== 1) return
  for (const a of ATTRS) attribute(node as Element, a)
  node.childNodes.forEach(walk)
}

const roots = new Set<HTMLElement>()
function watch(root: HTMLElement): void {
  if (roots.has(root)) return
  roots.add(root)
  new MutationObserver((changes) => {
    for (const c of changes) {
      if (c.type === 'characterData') text(c.target as Text)
      else if (c.type === 'attributes') attribute(c.target as Element, c.attributeName!)
      else c.addedNodes.forEach(walk)
    }
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS })
}

/** Switch the page (and any extra window, such as the floating call window) to a language. */
export function translatePage(to: InterfaceLocale, extra?: HTMLElement): void {
  lang = to
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.body) return
  if (extra) watch(extra)
  watch(document.body)
  roots.forEach(walk)
}

export const currentLanguage = (): InterfaceLocale => lang
