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
  const w = await api.requestWindow({ width: 300, height: 180 })
  const d = w.document
  d.title = 'Beverly Call'
  d.body.style.cssText = 'margin:0;height:100vh;display:grid;place-content:center;justify-items:center;gap:10px;font:14px system-ui;background:#222226;color:#fff;text-align:center'
  const title = d.createElement('b'), sub = d.createElement('span'), row = d.createElement('div')
  row.style.cssText = 'display:flex;gap:10px'
  const button = (label: string, colour: string, run: () => void) => {
    const b = d.createElement('button')
    b.textContent = label
    b.style.cssText = `border:0;border-radius:99px;padding:10px 20px;color:#fff;font:inherit;cursor:pointer;background:${colour}`
    b.onclick = run
    return b
  }
  const answer = button('Answer', '#1e8e5a', () => { phone.answer(); window.focus() })
  const end = button('Decline', '#c0392b', () => phone.hangup())
  row.append(end, answer)
  d.body.append(title, sub, row)
  redraw = () => {
    const stage = phone.outgoing?.stage
    title.textContent = phone.ringing ? 'Incoming call' : stage === 'ringing' || stage === 'open' ? 'Ringing…' : phone.connected ? 'On a call' : phone.dialling ? 'Calling…' : phone.state === 'ready' ? 'Ready for calls' : 'Phone not connected'
    sub.textContent = phone.ringing ?? ''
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
