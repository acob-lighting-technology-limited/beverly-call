/**
 * What the device itself does for a call, beyond the web page:
 *  - the Windows desktop app is told, so it can jump in front of everything (see desktop/),
 *  - a phone vibrates for as long as it rings,
 *  - a phone's screen is kept on while it waits for calls, because a sleeping browser cannot ring.
 */
interface DesktopApp { ringing(from: string | null): void }
const desktop = (): DesktopApp | undefined => (globalThis as { beverlyDesktop?: DesktopApp }).beverlyDesktop

const PATTERN = [600, 300, 600]
const EVERY_MS = 2200
let buzz: ReturnType<typeof setInterval> | undefined

/** Call with the caller while ringing, and with null when it stops. */
export function alertDevice(from: string | null): void {
  desktop()?.ringing(from)
  clearInterval(buzz)
  buzz = undefined
  if (typeof navigator === 'undefined' || !navigator.vibrate) return
  // Browsers refuse to vibrate before the first tap on the page; the call still shows and sounds.
  if (!from) { navigator.vibrate(0); return }
  navigator.vibrate(PATTERN)
  buzz = setInterval(() => navigator.vibrate(PATTERN), EVERY_MS)
}

interface Lock { release(): Promise<void>; released: boolean }
let lock: Lock | null = null
let wanted = false
let listening = false

const isPhone = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

async function acquire(): Promise<void> {
  const api = (navigator as { wakeLock?: { request(type: 'screen'): Promise<Lock> } }).wakeLock
  if (!wanted || !api || document.visibilityState !== 'visible' || (lock && !lock.released)) return
  try {
    const got = await api.request('screen')
    if (wanted) lock = got
    else await got.release()
  } catch { /* low battery or not allowed: the screen sleeps as usual */ }
}

export function keepAwake(on: boolean): void {
  if (typeof document === 'undefined') return
  wanted = on && isPhone()
  if (!wanted) { void lock?.release().catch(() => undefined); lock = null; return }
  // The browser drops the lock whenever the app is left, so take it again on return.
  if (!listening) { listening = true; document.addEventListener('visibilitychange', () => void acquire()) }
  void acquire()
}
