/**
 * Christmas look, 1 December to 6 January (Lagos time). Call initSeason() once from main.ts.
 *
 * Sets html[data-season="christmas"] (styled by styles/season.css), swaps the logos and tab icon for
 * the ones with the Santa hat, greets once per season, and adds a button to switch the theme, snow
 * or music. Outside the window it does nothing. VITE_SEASONAL_THEME: "off" disables it,
 * "christmas" forces it on for previews.
 */
const lagos = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', month: 'numeric', day: 'numeric' })

export function isChristmasPeriod(date = new Date(), override = ''): boolean {
  const mode = override.trim().toLowerCase()
  if (mode === 'off') return false
  if (mode === 'christmas') return true
  const parts = lagos.formatToParts(date)
  const pick = (type: string): number => Number(parts.find((p) => p.type === type)?.value)
  return pick('month') === 12 || (pick('month') === 1 && pick('day') <= 6)
}

const THEME_KEY = 'bc.season.theme'
const SNOW_KEY = 'bc.season.snow'
const LOGO = /^\/brand\/((?:beverly-call|pue)-mark(?:-light)?\.png)$/
const FAVICON = '/season/beverly-call-mark.png'

const read = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string): void => { try { localStorage.setItem(key, value) } catch { /* storage blocked */ } }

let observer: MutationObserver | undefined
let audio: HTMLAudioElement | undefined

function dress(node: Node): void {
  if (!(node instanceof Element)) return
  const images = node instanceof HTMLImageElement ? [node] : Array.from(node.querySelectorAll('img'))
  for (const img of images) {
    const src = img.getAttribute('src') ?? ''
    const match = LOGO.exec(src)
    if (!match) continue
    img.dataset.seasonSrc = src
    img.setAttribute('src', `/season/${match[1]}`)
  }
}

function apply(on: boolean): void {
  const root = document.documentElement
  observer?.disconnect()
  observer = undefined
  if (on) {
    root.dataset.season = 'christmas'
    root.dataset.seasonSnow = read(SNOW_KEY) === 'off' ? 'off' : 'on'
    dress(document.body)
    // Vue renders and re-renders logos later (and swaps them with the theme), so keep watching.
    observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') dress(record.target)
        else record.addedNodes.forEach(dress)
      }
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] })
  } else {
    delete root.dataset.season
    delete root.dataset.seasonSnow
    document.querySelectorAll<HTMLImageElement>('img[data-season-src]').forEach((img) => {
      img.setAttribute('src', img.dataset.seasonSrc ?? '')
      delete img.dataset.seasonSrc
    })
    audio?.pause()
  }
  document.querySelectorAll<HTMLLinkElement>("link[rel='icon']").forEach((link) => {
    link.dataset.seasonHref ??= link.getAttribute('href') ?? ''
    link.setAttribute('href', on ? FAVICON : link.dataset.seasonHref)
  })
}

function switchRow(label: string, testId: string, checked: boolean, onChange: (on: boolean) => void) {
  const row = document.createElement('label')
  row.className = 'season-row'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = checked
  input.setAttribute('role', 'switch')
  input.dataset.testid = testId
  input.addEventListener('change', () => onChange(input.checked))
  row.append(label, input)
  return { row, input }
}

/** Called whenever a call rings or starts: the music must never play over a caller. */
export function stopSeasonMusic(): void {
  audio?.pause()
  const toggle = typeof document === 'undefined' ? null : document.querySelector<HTMLInputElement>('[data-testid="season-music"]')
  if (toggle) toggle.checked = false
}

function buildControls(): void {
  // Music is never saved as "on": it only starts from a click, so it cannot play over a call after a reload.
  const music = switchRow('Christmas music', 'season-music', false, (on) => {
    if (!on) { audio?.pause(); return }
    if (!audio) {
      audio = new Audio('/season/christmas.mp3')
      audio.loop = true
      audio.volume = 0.25
    }
    audio.play().catch(() => { music.input.checked = false })
  })
  const theme = switchRow('Christmas theme', 'season-theme', read(THEME_KEY) !== 'off', (on) => {
    write(THEME_KEY, on ? 'on' : 'off')
    if (!on) music.input.checked = false
    apply(on)
  })
  const snow = switchRow('Snowflakes', 'season-snow', read(SNOW_KEY) !== 'off', (on) => {
    write(SNOW_KEY, on ? 'on' : 'off')
    if (document.documentElement.dataset.season) document.documentElement.dataset.seasonSnow = on ? 'on' : 'off'
  })

  const wrap = document.createElement('div')
  wrap.className = 'season-controls'
  const panel = document.createElement('div')
  panel.className = 'season-panel'
  panel.hidden = true
  panel.append(theme.row, snow.row, music.row)
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'season-button'
  button.textContent = '🎄'
  button.setAttribute('aria-label', 'Christmas settings')
  button.dataset.testid = 'season-settings'
  const setOpen = (open: boolean): void => { panel.hidden = !open; button.setAttribute('aria-expanded', String(open)) }
  setOpen(false)
  button.addEventListener('click', () => setOpen(panel.hidden))
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target as Node)) setOpen(false) })
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setOpen(false) })
  wrap.append(panel, button)
  document.body.append(wrap)
}

function greetOnce(): void {
  const now = new Date()
  const key = `bc.season.greeted.${now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()}`
  if (read(key)) return
  write(key, '1')
  const toast = document.createElement('div')
  toast.className = 'season-greeting'
  toast.setAttribute('role', 'status')
  toast.textContent = '❄ Season’s greetings from Beverly'
  document.body.append(toast)
  setTimeout(() => toast.remove(), 7000)
}

export function initSeason(override?: string): void {
  if (!isChristmasPeriod(new Date(), override)) return
  const on = read(THEME_KEY) !== 'off'
  apply(on)
  buildControls()
  if (on) greetOnce()
}
