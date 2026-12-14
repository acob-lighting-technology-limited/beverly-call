<script setup lang="ts">
/** Availability picker for everyone who signs in. A compact segmented control: icon and label on one row,
 *  the chosen one filled in its status colour. While on a live call the server holds the status, so the picker locks and says why.
 *  Depends on: presence store. Used by: App.vue account menu. */
import { computed } from 'vue'
import type { SelfPresenceStatus } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import { hms } from '@/lib/format'
import { usePresence } from '@/stores/presence'
import { useSession } from '@/stores/session'
import { useSoftphone } from '@/stores/softphone'
import { useUi } from '@/stores/ui'
import { askToNotify, canFloat, keepOnTop, notifyPermission, openFloat, setKeepOnTop } from '@/lib/call-alerts'
import { ref } from 'vue'

const presence = usePresence()
const session = useSession()
const softphone = useSoftphone()

const OPTIONS: { id: SelfPresenceStatus; label: string; icon: string }[] = [
  { id: 'available', label: 'Available', icon: 'phone' },
  { id: 'break', label: 'Break', icon: 'wait' },
  { id: 'away', label: 'Away', icon: 'moon' },
]
const ui = useUi()
const onTop = ref(keepOnTop())
function setOnTop(on: boolean): void { onTop.value = on; setKeepOnTop(on); if (on) void openFloat(softphone).catch(() => undefined) }

async function pick(id: SelfPresenceStatus): Promise<void> {
  if (id === 'available' && session.takesCalls) {
    // Both need this click: asking to notify, and opening the window that stays over other programs.
    if (notifyPermission() === 'default') void askToNotify()
    if (canFloat() && keepOnTop()) void openFloat(softphone).catch(() => undefined)
  }
  const changed = presence.choice !== id
  await presence.set(id)
  // Going on Break or Away leads into the handover: what is still waiting, then a note.
  if (changed && id !== 'available') ui.open('handover')
}
const isAdmin = computed(() => session.user?.role === 'admin')
const hint = computed(() => {
  // An admin who is not taking calls has no Calls screen to finish on, and this browser may have forgotten the switch.
  if (presence.locked && !session.takesCalls) return 'Still held after a call. Switch on Take calls, then open Calls to finish.'
  if (presence.locked) return presence.status === 'busy' ? 'You are on a call. Your status unlocks after wrap-up.' : 'In wrap-up. Open Calls to finish and take the next call.'
  if (presence.elsewhere && session.takesCalls) return 'Your calls are on another device. Pick a status here to move them to this one.'
  const t = hms(presence.elapsedSeconds)
  if (presence.choice === 'break') return `On break for ${t}. You will not receive calls.`
  if (presence.choice === 'away') return presence.reason === 'idle' ? `Set to Away after being idle, ${t} ago. Pick Available when you are back.` : `Away for ${t}. You will not receive calls.`
  if (session.takesCalls && softphone.state !== 'ready') return 'Phone not connected: calls cannot ring in this browser yet.'
  return isAdmin.value && !session.adminTakesCalls ? 'Visible to supervisors. Switch on Take calls to be rung.' : 'You will receive calls.'
})
</script>

<template>
  <div class="stp">
    <div class="stp-grid" role="radiogroup" aria-label="Your status">
      <button v-for="o in OPTIONS" :key="o.id" type="button" role="radio" class="stp-opt" :class="[o.id, { on: presence.choice === o.id }]" :aria-checked="presence.choice === o.id" :disabled="presence.locked" @click="pick(o.id)">
        <Icon :name="o.icon" />
        <span class="stp-label">{{ o.label }}</span>
      </button>
    </div>
    <label v-if="isAdmin" class="sw"><span>Take calls</span><input type="checkbox" :checked="session.adminTakesCalls" :disabled="presence.locked && session.adminTakesCalls" @change="session.setTakeCalls(($event.target as HTMLInputElement).checked)" /></label>
    <label v-if="session.takesCalls && canFloat()" class="sw"><span>Call window on top</span><input type="checkbox" :checked="onTop" @change="setOnTop(($event.target as HTMLInputElement).checked)" /></label>
    <p class="stp-hint" role="status" aria-live="polite">{{ hint }}</p>
  </div>
</template>

<style scoped>
.stp { margin: 6px 0 4px; }
.stp-grid { display: grid; grid-template-columns: 1.3fr 1fr 1fr; gap: 2px; padding: 3px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--text) 6%, transparent); }
.stp-opt { --c: var(--st-on); display: flex; align-items: center; justify-content: center; gap: 5px; height: 30px; min-height: 0; min-width: 0; padding: 0 6px; border: 0; border-radius: var(--r-pill); background: transparent; color: var(--text-muted); transition: background var(--dur-fast), color var(--dur-fast), box-shadow var(--dur-fast), transform var(--dur-base) var(--ease-spring); }
.stp-opt.break { --c: var(--st-break); }
.stp-opt.away { --c: var(--st-away); }
.stp-opt :deep(.i) { flex: none; width: 14px; height: 14px; color: color-mix(in srgb, var(--c) 75%, var(--text)); }
.stp-label { font-size: var(--fs-xs); font-weight: var(--fw-regular); white-space: nowrap; }
.stp-opt:hover:not(:disabled):not(.on) { background: color-mix(in srgb, var(--c) 14%, transparent); color: var(--text); }
.stp-opt:active:not(:disabled) { transform: scale(0.96); }
.stp-opt.on { background: var(--c); color: #111; box-shadow: 0 2px 8px color-mix(in srgb, var(--c) 40%, transparent); }
.stp-opt.on :deep(.i) { color: #111; }
.stp-opt:disabled { opacity: 0.5; cursor: default; }
.stp-hint { margin: 6px 8px 0; color: var(--text-muted); font-size: 11px; line-height: 1.35; }
.stp .sw { margin: 4px 8px 0; font-size: var(--fs-xs); }
@media (prefers-reduced-motion: reduce) { .stp-opt { transition: none; } }
</style>
