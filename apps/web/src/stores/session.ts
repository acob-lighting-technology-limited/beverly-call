import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { Role, ScreenId, SessionUser } from '@/types'
import { ROLE_SCREENS } from '@/lib/roles'
import { photoSrc } from '@/lib/photo'
import { releasePush } from '@/lib/pwa'

/**
 * The session comes from the API (httpOnly cookie, Beverly staff sign-on, portal_access = call).
 * The browser never decides who a user is; `viewAs` only changes which screens an admin previews.
 */
/** Plain-language sign-in failures, so a down server is not mistaken for a wrong password. */
function loginMessage(status: number, error = ''): string {
  if (status === 403 && error === 'Origin not allowed') return 'This page address is not allowed by the server. Open the app from the address it was started on.'
  if (status === 403) return 'Your account has no call centre access.'
  if (status === 429) return 'Too many attempts. Wait a minute and try again.'
  if (status >= 500) return 'Sign-in is unavailable right now. Try again shortly.'
  return 'Sign-in failed. Check your details.'
}

export const useSession = defineStore('session', () => {
  const user = ref<SessionUser | null>(null)
  const viewAs = ref<Role | null>(null)
  const loaded = ref(false)
  const role = computed<Role | null>(() => viewAs.value ?? user.value?.role ?? null)
  /** An admin's own choice to be rung like an agent. Kept in this browser and sent with every heartbeat. */
  const adminTakesCalls = ref(false)
  const takeKey = (): string => `bc.takecalls.${user.value?.id ?? 'anon'}`
  function setTakeCalls(on: boolean): void {
    adminTakesCalls.value = on
    try { localStorage.setItem(takeKey(), on ? '1' : '0') } catch { /* storage blocked */ }
  }
  const takesCalls = computed(() => !!user.value && (user.value.role !== 'admin' || adminTakesCalls.value))
  const screens = computed<ScreenId[]>(() => {
    if (!role.value) return []
    const own = ROLE_SCREENS[role.value]
    return role.value === 'admin' && adminTakesCalls.value ? ['call', 'cb', ...own] : own
  })
  /** The signed-in person's Beverly photo (shared with the wallet and CRM), or empty. */
  const photo = computed(() => (user.value ? photoSrc(user.value.id, user.value.photoVersion) : ''))
  const setPhotoVersion = (v: string | null): void => { if (user.value) user.value = { ...user.value, photoVersion: v } }

  async function load() {
    try {
      const r = await fetch('/api/session', { credentials: 'same-origin' })
      user.value = r.ok ? ((await r.json()) as SessionUser) : null
    } catch { user.value = null }
    try { adminTakesCalls.value = localStorage.getItem(takeKey()) === '1' } catch { adminTakesCalls.value = false }
    loaded.value = true
  }
  async function login(email: string, password: string) {
    const r = await fetch('/api/auth/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
    }).catch(() => null)
    if (!r) throw new Error('Cannot reach the server. Check your connection and try again.')
    if (!r.ok) throw new Error(loginMessage(r.status, ((await r.json().catch(() => ({}))) as { error?: string }).error))
    await load()
  }
  async function logout() {
    await releasePush().catch(() => undefined)   // while the cookie is still valid
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined)
    user.value = null; viewAs.value = null
  }
  const setViewAs = (r: Role | null) => { if (user.value?.role === 'admin') viewAs.value = r === 'admin' ? null : r }
  return { user, role, viewAs, screens, takesCalls, adminTakesCalls, setTakeCalls, loaded, photo, setPhotoVersion, load, login, logout, setViewAs }
})
