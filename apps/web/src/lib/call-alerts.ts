/**
 * Being reachable while the agent works in another program. Two things, both limited to what browsers allow:
 *  - a system notification with Answer and Decline while Beverly Call is not in front, and
 *  - a small always-on-top window (desktop Chrome and Edge only) that the agent opens once.
 * During a call, Chrome and Edge may also open that window by itself when the agent switches away (see autoFloat).
 * Nothing works if Beverly Call is closed: the phone itself lives in the open page, so closing is warned about.
 */
import { currentLanguage, tr, translatePage } from './translate'

export const CALL_TAG = 'incoming-call'

export interface FloatPhone { state: string; ringing: string | null; dialling?: boolean; connected: boolean; outgoing?: { stage: string } | null; answer(): void; hangup(): void }

interface PipApi { requestWindow(o: { width: number; height: number }): Promise<Window>; window: Window | null }
const pip = (): PipApi | undefined => (globalThis as { documentPictureInPicture?: PipApi }).documentPictureInPicture

export const canFloat = (): boolean => !!pip()
export const notifyPermission = (): NotificationPermission | 'unsupported' => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission)
export const askToNotify = async (): Promise<NotificationPermission | 'unsupported'> => (typeof Notification === 'undefined' ? 'unsupported' : Notification.requestPermission())

/** `deviceSound`: the notification is the ringtone, so it shows even when the app is in front and is not silenced. */
export async function showRinging(from: string, deviceSound = false): Promise<void> {
  if (notifyPermission() !== 'granted' || !('serviceWorker' in navigator) || (!deviceSound && document.visibilityState === 'visible' && document.hasFocus())) return
  const reg = await navigator.serviceWorker.getRegistration('/')
  await reg?.showNotification(tr('Incoming call'), {
    body: from, tag: CALL_TAG, renotify: true, requireInteraction: true, silent: !deviceSound, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
    data: { link: '/call', call: true }, actions: [{ action: 'answer', title: tr('Answer') }, { action: 'decline', title: tr('Decline') }],
  } as NotificationOptions)
}

export async function clearRinging(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  const reg = await navigator.serviceWorker.getRegistration('/')
  for (const n of (await reg?.getNotifications({ tag: CALL_TAG })) ?? []) n.close()
}

let redraw: (() => void) | null = null
/** Call after any change to the phone so the floating window matches. */
export const refreshFloat = (): void => redraw?.()

const KEEP = 'bc.callwindow'
/** Keep the small call window open between calls, so a ringing call is in view over other programs. On unless switched off. */
export const keepOnTop = (): boolean => { try { return localStorage.getItem(KEEP) !== 'off' } catch { return true } }
export function setKeepOnTop(on: boolean): void {
  try { localStorage.setItem(KEEP, on ? 'on' : 'off') } catch { /* storage blocked */ }
  if (!on) closeFloat()
}
export const closeFloat = (): void => pip()?.window?.close()

/** Opens the always-on-top window. Must be called from a click. */
export async function openFloat(phone: FloatPhone): Promise<void> {
  const api = pip()
  if (!api) return
  if (api.window) { api.window.focus(); return }
  const w = await api.requestWindow({ width: 300, height: 200 })
  const d = w.document
  d.title = 'Beverly Call'
  d.body.style.cssText = 'margin:0;height:100vh;overflow:hidden;position:relative;display:grid;place-content:center;justify-items:center;gap:8px;font:14px system-ui;background:radial-gradient(120% 120% at 50% 0%,#1d4426 0%,#101a13 70%);color:#fff;text-align:center'
  // The logo sits large and faint behind the words, so they stay easy to read, and small and clear above them.
  const logo = (css: string): HTMLImageElement => {
    const img = d.createElement('img')
    img.src = new URL('/brand/pue-mark-light.png', location.origin).href
    img.alt = ''
    img.style.cssText = css
    return img
  }
  const watermark = logo('position:absolute;right:-12%;bottom:-30%;width:75%;max-width:none;opacity:.12;pointer-events:none')
  const mark = logo('position:relative;width:52px;height:52px;object-fit:contain')
  const dot = d.createElement('i')
  dot.style.cssText = 'display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;vertical-align:1px'
  const label = d.createElement('span')
  const title = d.createElement('b'), sub = d.createElement('span'), row = d.createElement('div')
  title.style.cssText = 'position:relative;font-size:15px;font-weight:600'
  title.append(dot, label)
  sub.style.cssText = 'position:relative;opacity:.75'
  row.style.cssText = 'position:relative;display:flex;gap:10px'
  // Liquid glass: a tinted, see-through pill that bends the watermark behind it, with a bright top rim and a soft glow.
  const glass = d.createElement('style')
  glass.textContent = `
    .g{position:relative;overflow:hidden;isolation:isolate;border:1px solid rgba(255,255,255,.28);border-radius:99px;padding:10px 24px;color:#fff;font:inherit;font-weight:600;cursor:pointer;
      background:linear-gradient(180deg,rgba(255,255,255,.22),rgba(255,255,255,.04) 45%,rgba(0,0,0,.08)),rgb(var(--c) / .82);
      -webkit-backdrop-filter:blur(10px) saturate(180%);backdrop-filter:blur(10px) saturate(180%);
      box-shadow:inset 0 1px 1px rgba(255,255,255,.55),inset 0 -6px 12px rgb(var(--c) / .45),0 6px 18px rgb(var(--c) / .35);
      text-shadow:0 1px 2px rgba(0,0,0,.35);transition:transform .15s,filter .15s}
    .g::before{content:"";position:absolute;left:12%;right:12%;top:2px;height:38%;border-radius:99px;background:linear-gradient(180deg,rgba(255,255,255,.28),rgba(255,255,255,0));z-index:-1}
    .g:hover{filter:brightness(1.15);transform:translateY(-1px)}
    .g:active{transform:scale(.96)}
    .g:focus-visible{outline:2px solid #fff;outline-offset:2px}
    .g[hidden]{display:none}
    @media (prefers-reduced-motion:reduce){.g{transition:none}}`
  d.head.append(glass)
  const button = (label: string, rgb: string, run: () => void) => {
    const b = d.createElement('button')
    b.textContent = label
    b.className = 'g'
    b.style.setProperty('--c', rgb)
    b.onclick = run
    return b
  }
  const answer = button('Answer', '80 194 59', () => { phone.answer(); window.focus() })
  const end = button('Decline', '255 99 99', () => phone.hangup())
  row.append(end, answer)
  d.body.append(watermark, mark, title, sub, row)
  redraw = () => {
    const stage = phone.outgoing?.stage
    label.textContent = phone.ringing ? 'Incoming call' : stage === 'ringing' || stage === 'open' ? 'Ringing…' : phone.connected ? 'On a call' : phone.dialling ? 'Calling…' : phone.state === 'ready' ? 'Ready for calls' : 'Phone not connected'
    dot.style.background = phone.ringing || stage === 'ringing' || stage === 'open' || phone.dialling ? '#f5b93b' : phone.connected || phone.state === 'ready' ? '#3ddc84' : '#ff6b5e'
    sub.textContent = phone.ringing ?? ''
    sub.hidden = !phone.ringing
    answer.hidden = !phone.ringing
    end.hidden = !phone.ringing && !phone.connected && !phone.dialling
    end.textContent = phone.ringing ? 'Decline' : 'Hang up'
  }
  redraw()
  translatePage(currentLanguage(), d.body)
  w.addEventListener('pagehide', () => { redraw = null })
}

const warn = (e: BeforeUnloadEvent): void => { e.preventDefault(); e.returnValue = '' }

/**
 * Turn on while a call is ringing, dialling or connected. Chrome and Edge call the "enterpictureinpicture" handler when
 * an agent using the microphone switches away, which is the only time a page may open the window without a click.
 */
export function autoFloat(phone: FloatPhone, inCall: boolean): void {
  if (inCall) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
  if (!canFloat() || !('mediaSession' in navigator)) return
  try {
    navigator.mediaSession.setActionHandler('enterpictureinpicture' as MediaSessionAction, inCall ? () => { void openFloat(phone).catch(() => undefined) } : null)
  } catch { /* this browser has no automatic window */ }
  if (!inCall && !keepOnTop()) closeFloat()
}
