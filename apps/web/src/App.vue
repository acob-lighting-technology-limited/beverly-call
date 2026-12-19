<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import AppNav from '@/components/shell/AppNav.vue'
import StaffPortalSwitcher from '@/components/shell/StaffPortalSwitcher.vue'
import SessionLock from '@/components/shell/SessionLock.vue'
import NotificationsPanel from '@/components/panels/NotificationsPanel.vue'
import SearchPanel from '@/components/panels/SearchPanel.vue'
import SettingsPanel from '@/components/panels/SettingsPanel.vue'
import InboxPanels from '@/components/panels/InboxPanels.vue'
import { useBrandMark } from '@/lib/use-brand-mark'
import { useSession } from '@/stores/session'
import { useSettings } from '@/stores/settings'
import { useInbox } from '@/stores/inbox'
import StatusPicker from '@/components/StatusPicker.vue'
import PresenceBar from '@/components/PresenceBar.vue'
import { usePresence } from '@/stores/presence'
import { useSoftphone } from '@/stores/softphone'
import { autoFloat, canFloat, clearRinging, closeFloat, keepOnTop, openFloat, refreshFloat, showRinging } from '@/lib/call-alerts'
import { startRingtone, stopRingtone, unlockAudio } from '@/lib/ringtone'
import IncomingCallScreen from '@/components/IncomingCallScreen.vue'
import { alertDevice, keepAwake } from '@/lib/ring-device'
import OutgoingCallScreen from '@/components/OutgoingCallScreen.vue'
import { useToast } from '@/stores/toast'
import { useUi } from '@/stores/ui'
import { DEFAULT_SCREEN, GROUPS } from '@/lib/roles'
import { clock, hms } from '@/lib/format'
import { api } from '@/lib/api'
import type { Role, ScreenId } from '@/types'
import type { PresenceStatus } from '@beverly-call/shared'

const route = useRoute()
const router = useRouter()
const session = useSession()
const settings = useSettings()
const inbox = useInbox()
const presence = usePresence()
const softphone = useSoftphone()
const toast = useToast()
const ui = useUi()

const showShell = computed(() => !route.meta.public && !!session.user)
const current = computed(() => route.meta.screen as ScreenId | undefined)
const inCall = computed(() => current.value === 'call')
/** The role being previewed, shown as an icon (the words are in the tooltip). */
const VIEW_ICON: Record<Role, string> = { agent: 'phone', supervisor: 'ear', admin: 'sliders' }
const themeIcon = computed(() => ({ light: 'sun', dark: 'moon', auto: 'auto' })[settings.p.theme])
const mark = useBrandMark()
const initials = computed(() => (session.user?.name ?? '').split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase())
const STATUS_LABEL: Record<PresenceStatus, string> = { available: 'Available', busy: 'On a call', acw: 'Wrap-up', break: 'Break', away: 'Away' }
/** Under my name: my status, with a running timer while I am not available. */
const statusLine = computed(() => `${STATUS_LABEL[presence.status]}${presence.unavailable && !presence.locked ? ` ${hms(presence.elapsedSeconds)}` : ''}`)
const takesCalls = computed(() => session.takesCalls)

/* ---- Real session lifecycle: presence heartbeat and inbox polling only while signed in ---- */
watch(() => session.user?.id, (id) => {
  if (id) { inbox.start(session.user?.role); void presence.start() } else { inbox.stop(); presence.stop() }
}, { immediate: true })
watch(() => softphone.failure, (m) => { if (m) toast.show(m) })
watch(() => softphone.audioWarning, (m) => { if (m) toast.show(m) })
/* Tell the server at once when the browser phone comes up or drops, so calls are only sent where they can ring. */
watch(() => softphone.state, (s) => { if (session.takesCalls && (s === 'ready' || s === 'unavailable')) void presence.beat() })
/* Agents, supervisors and admins who switched it on take calls in the browser. */
watch(() => (session.takesCalls ? session.user!.id : null), async (id) => {
  softphone.stop()
  if (!id) { if (session.user?.role === 'admin') void presence.beat(); return }   // tell the server at once when an admin switches off
  await presence.beat()      // the server must know an admin is taking calls before it hands out a phone token
  if (!presence.elsewhere) softphone.start()
}, { immediate: true })

/* Only one of my devices holds the phone: let go when another takes it, and pick it up when it comes back here. */
watch(() => [presence.elsewhere, softphone.busy] as const, ([away, busy]) => {
  if (!session.takesCalls) return
  if (!away) softphone.start()
  else if (!busy) softphone.stop()   // a call already on this device is left to finish
})
watch(() => softphone.ringing, (from) => {
  alertDevice(from)
  if (!from) { stopRingtone(); void clearRinging(); return }
  window.focus() // honoured by some desktop browsers and installed apps; the call window and notification cover the rest
  if (settings.p.sounds) startRingtone(settings.p.ringtone)
  void showRinging(from, settings.p.sounds && settings.p.ringtone === 'device')
})
document.addEventListener('pointerdown', unlockAudio, { once: true })
/* A phone that goes to sleep stops ringing, so its screen is kept on while the browser phone is ready. */
watch(() => session.takesCalls && softphone.state === 'ready', keepAwake, { immediate: true })
watch(() => [softphone.state, softphone.ringing, softphone.dialling, softphone.connected, softphone.outgoing?.stage], refreshFloat)
/* In a call: float by itself when the agent switches away, and warn before closing, which would cut the call. */
watch(() => softphone.busy, (busy) => autoFloat(softphone, busy))
/* Answer or Decline pressed on the system notification. Only the tab that is ringing reacts. */
navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; action?: string }>) => {
  if (e.data?.type !== 'call' || !softphone.ringing) return
  if (e.data.action === 'answer') softphone.answer(); else if (e.data.action === 'decline') softphone.hangup()
})

/* ---- Call pill: shown on every screen except the call screen while a call is live ---- */
const live = ref<{ name: string; startedAt: string; direction?: string } | null>(null)
/** An outgoing call has no length to show until it is picked up. */
const pillTime = computed(() => {
  if (live.value?.direction !== 'outbound') return clock(pillSecs.value)
  const at = softphone.outgoing?.answeredAt
  // pillSecs ticks each second, which is what re-runs this.
  return at && pillSecs.value >= 0 ? clock(Math.max(0, Math.floor((Date.now() - at) / 1000))) : ''
})
const pillSecs = ref(0)
let pillTimer = 0
async function checkLive(): Promise<void> {
  if (!session.user || !takesCalls.value || document.hidden) return
  try { live.value = await api<{ name: string; startedAt: string; direction?: string } | null>('/calls/active') } catch { /* keep last */ }
}
onMounted(() => {
  void checkLive()
  pillTimer = window.setInterval(() => {
    if (live.value) pillSecs.value = Math.max(0, Math.floor((Date.now() - Date.parse(live.value.startedAt)) / 1000))
  }, 1000)
  window.setInterval(checkLive, 10_000)
})
watch(() => route.fullPath, () => void checkLive())

/* ---- Offline banner ---- */
const offline = ref(!navigator.onLine)
const goOffline = () => { offline.value = true }
const goOnline = () => { offline.value = false; toast.show('Back online') }
window.addEventListener('offline', goOffline)
window.addEventListener('online', goOnline)

/* ---- Session timeout lock ---- */
const locked = ref(false)
let lastActive = Date.now()
const touch = () => { lastActive = Date.now() }
for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, touch, true)
const lockTimer = window.setInterval(() => {
  const m = settings.p.sessionTimeoutMin
  // never lock in the middle of a call
  if (m && session.user && !locked.value && !live.value && Date.now() - lastActive > m * 60000) locked.value = true
}, 10_000)
function unlock(): void { lastActive = Date.now(); locked.value = false }

/* ---- Keyboard shortcuts ---- */
function onKey(e: KeyboardEvent): void {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ui.open('search'); return }
  if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); router.back(); return }
  // Alt+1..4 jumps to a main section, using only screens this role can open
  if (e.altKey && /^[1-9]$/.test(e.key)) {
    const target = GROUPS.map((g) => g.screens.find((s) => session.screens.includes(s))).filter((s): s is ScreenId => !!s)[Number(e.key) - 1]
    if (target) { e.preventDefault(); void router.push(`/${target}`) }
    return
  }
  if (e.key === 'Escape') { ui.close(); return }
  if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) || e.ctrlKey || e.metaKey || e.altKey) return
  if (e.key === '?') ui.open('shortcuts')
}
onMounted(() => document.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('offline', goOffline); window.removeEventListener('online', goOnline)
  clearInterval(pillTimer); clearInterval(lockTimer)
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.removeEventListener(ev, touch, true)
})

function viewAs(r: Role): void {
  session.setViewAs(r)
  ui.close()
  void router.push(`/${DEFAULT_SCREEN[session.role ?? 'agent']}`)
  toast.show(r === session.user?.role ? 'Back to your own view' : `Viewing as ${r}`)
}
async function signOut(): Promise<void> {
  ui.close()
  try { await api('/presence', { method: 'DELETE' }) } catch { /* not a call taker */ }
  await session.logout()
  inbox.stop(); presence.stop()
  void router.push('/login')
}
const toggleMenu = () => ui.toggle('menu')
/*
 * A page cannot bring itself in front of other programs. The one window that stays on top is the small call window, and a
 * browser only opens it from a click, so it is opened once that click has finished (opening it on the press steals the click from the button under the pointer), on the first click after sign-in and then shows each ringing call.
 */
let floated = false
function keepCallWindow(): void {
  if (floated || !canFloat() || !keepOnTop() || !session.takesCalls || softphone.state === 'off') return
  floated = true
  void openFloat(softphone).catch(() => { floated = false })
}
document.addEventListener('click', keepCallWindow, true)
watch(() => session.takesCalls, (on) => { if (!on) { floated = false; closeFloat() } })
</script>

<template>
  <RouterView v-if="!showShell" />
  <div v-else class="app" :class="{ incall: inCall }" @click="ui.panel === 'menu' || ui.panel === 'notifications' ? ui.close() : undefined">
    <a class="skip" href="#main">Skip to content</a>
    <header class="tbar">
      <div class="br">
        <img class="bmark" :src="mark" alt="" width="30" height="30" />
        <span>Beverly Call</span>
        <span v-if="session.viewAs && !inCall" id="act" class="vwas" role="img" tabindex="0" :aria-label="`Viewing as ${session.viewAs}`" :data-tip="`Viewing as ${session.viewAs}`"><Icon :name="VIEW_ICON[session.viewAs]" /></span>
      </div>
      <button class="ib" :aria-label="`Theme: ${settings.p.theme}. Click to change`" :title="`Theme: ${settings.p.theme}`" @click.stop="settings.cycleTheme"><Icon :name="themeIcon" /></button>
      <button class="ib" aria-label="Search" title="Search (Ctrl K)" @click.stop="ui.open('search')"><Icon name="search" /></button>
      <button class="ib" aria-label="Notifications" title="Notifications" :aria-expanded="ui.panel === 'notifications'" @click.stop="ui.toggle('notifications')">
        <Icon name="bell" /><i v-if="inbox.unread" class="bd">{{ inbox.unread }}</i></button>
      <button class="avb" :data-st="presence.status" aria-haspopup="true" :aria-expanded="ui.panel === 'menu'" aria-label="Account menu" @click.stop="toggleMenu">
        <span class="avw"><span class="avi" :style="session.photo ? { backgroundImage: `url(${session.photo})`, backgroundSize: 'cover', backgroundPosition: 'center', color: 'transparent' } : {}">{{ initials }}</span><i class="sd" aria-hidden="true"></i></span>
        <span class="avl"><b style="font-weight: 400">{{ session.user?.name }}</b><small style="display: block; color: var(--mut); font-size: 10px">{{ statusLine }}</small></span>
      </button>

      <NotificationsPanel />
      <div v-if="ui.panel === 'menu'" class="menu on" @click.stop>
        <div class="mh"><span class="avw" :data-st="presence.status"><span class="avi" :style="session.photo ? { backgroundImage: `url(${session.photo})`, backgroundSize: 'cover', backgroundPosition: 'center', color: 'transparent' } : {}">{{ initials }}</span><i class="sd" aria-hidden="true"></i></span><div><b style="font-weight: 400">{{ session.user?.name }}</b>
          <div style="color: var(--mut); font-size: 11px">{{ session.user?.role }}{{ session.viewAs ? `, viewing as ${session.viewAs}` : '' }}</div></div></div>
        <div v-if="session.user?.role === 'admin'" class="vw">
          <div class="ss"><button v-for="r in (['agent', 'supervisor', 'admin'] as Role[])" :key="r" :class="{ on: session.role === r }" @click="viewAs(r)">{{ r }}</button></div></div>
        <StatusPicker />
        <button class="mi" @click="ui.open('profile')"><Icon name="user" />Profile</button>
        <button class="mi" @click="ui.open('settings')"><Icon name="sliders" />Settings</button>
        <button class="mi" @click="ui.open('replies')"><Icon name="help" />Help and replies</button>
        <StaffPortalSwitcher />
        <button class="mi" @click="signOut"><Icon name="out" />Sign out</button>
      </div>
    </header>
    <div class="mscrim" :class="{ on: ui.panel === 'menu' }" @click="ui.close"></div>
    <div v-if="offline" class="net on" role="status">You are offline. Showing the last known data.</div>

    <AppNav />
    <main id="main" class="views" tabindex="-1"><RouterView v-slot="{ Component }"><component :is="Component" class="view on" /></RouterView></main>

    <button v-if="live && !inCall" id="pin" class="on" @click="router.push('/call')"><Icon name="phone" /><span>On call<template v-if="pillTime"> {{ pillTime }}</template>, {{ live.name }}</span></button>
  </div>

  <PresenceBar v-if="showShell && !inCall && ui.panel !== 'menu' && ui.panel !== 'notifications'" />
  <SearchPanel /><SettingsPanel /><InboxPanels />
  <IncomingCallScreen />
  <OutgoingCallScreen v-if="showShell" />
  <div class="tt" :class="{ on: !!toast.message }" role="status">{{ toast.message }}</div>

  <SessionLock v-if="locked" @continue="unlock" @sign-out="signOut" />
</template>

<style>
.skip { position: absolute; left: 8px; top: -48px; z-index: var(--z-lock); background: var(--surface-inverse); color: var(--text-inverse); padding: 8px 14px; border-radius: var(--r-pill); }
.skip:focus { top: 8px; }
.avi { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: var(--yel); color: var(--on-accent); font-size: 13px; line-height: 1; }
.avw { position: relative; display: inline-grid; }
/* The status dot follows the presence status wherever the avatar appears: the top-bar button and the account menu header. */
:is(.avb, .avw)[data-st=available] .sd { background: var(--st-on); }
:is(.avb, .avw)[data-st=break] .sd { background: var(--st-break); }
:is(.avb, .avw)[data-st=away] .sd { background: var(--st-away); }
.avb .avw { line-height: 0; }
/* "Viewing as <role>": just the role's icon in the accent colour; the words appear on hover or keyboard focus. */
.vwas { position: relative; display: inline-grid; place-items: center; flex: none; width: 28px; height: 28px; margin-left: 8px; border-radius: 50%; background: var(--yel); color: var(--on-accent); cursor: default; }
.vwas .i { width: 16px; height: 16px; }
.vwas::after { content: attr(data-tip); position: absolute; top: calc(100% + 8px); left: 0; z-index: var(--z-lock, 60); padding: 4px 10px; border-radius: var(--r-pill); white-space: nowrap; font-size: 11px; line-height: 1.4;
  background: var(--surface-inverse, var(--dark)); color: var(--text-inverse, #fff); pointer-events: none; opacity: 0; transform: translateY(-2px); transition: opacity .12s, transform .12s; }
.vwas:hover::after, .vwas:focus-visible::after { opacity: 1; transform: none; }
/* The top bar sits below the fixed status banner; lift it while the tooltip shows so the tooltip is never covered. */
.tbar:has(.vwas:hover, .vwas:focus-visible) { z-index: var(--z-popover, 40); }
.vwas:focus-visible { outline: var(--focus-ring, 2px solid currentColor); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .vwas::after { transition: none; } }
</style>
