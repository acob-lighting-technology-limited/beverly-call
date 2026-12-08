<script setup lang="ts">
/** Shown in the handover panel after choosing Break or Away: what is still waiting, one tap from each, then the note. */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { CallbackFull, CallLogRow, PhoneBinding } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import { api } from '@/lib/api'
import { usePresence } from '@/stores/presence'
import { useSession } from '@/stores/session'
import { useUi } from '@/stores/ui'

const router = useRouter()
const presence = usePresence()
const session = useSession()
const ui = useUi()

const callbacks = ref<number | null>(null)
const missed = ref<number | null>(null)
const bindings = ref<number | null>(null)

onMounted(async () => {
  const get = async <T>(path: string): Promise<T[] | null> => { try { const r = await api<T[]>(path); return Array.isArray(r) ? r : null } catch { return null } }
  const [cb, log, bd] = await Promise.all([get<CallbackFull>('/callbacks'), get<CallLogRow>('/calls/log?days=1'), get<PhoneBinding>('/bindings?status=pending')])
  callbacks.value = cb ? cb.filter((c) => c.status !== 'Later').length : null
  missed.value = log ? log.filter((r) => r.direction === 'inbound' && ['No agent free', 'Left at the menu', 'Missed', 'Voicemail'].includes(r.outcome)).length : null
  bindings.value = bd ? bd.length : null
})

const steps = computed(() => [
  { label: 'Callbacks due', count: callbacks.value, icon: 'clock', go: () => { ui.close(); void router.push('/cb') }, show: session.screens.includes('cb') },
  { label: 'Missed calls today', count: missed.value, icon: 'phone', go: () => { ui.close(); void router.push('/log') }, show: session.screens.includes('log') },
  { label: 'Number bindings waiting', count: bindings.value, icon: 'users', go: () => { ui.close(); void router.push('/bind') }, show: session.screens.includes('bind') },
].filter((s) => s.show))
function back(): void { void presence.set('available'); ui.close() }
</script>

<template>
  <div class="byg">
    <p class="byg-t">{{ presence.choice === 'break' ? 'Before your break' : 'Before you go' }}</p>
    <ol>
      <li v-for="(s, i) in steps" :key="s.label">
        <button class="mi" @click="s.go"><span class="byg-n" aria-hidden="true">{{ i + 1 }}</span><Icon :name="s.icon" /><span class="byg-l">{{ s.label }}</span><b>{{ s.count ?? '—' }}</b><Icon name="rgt" /></button>
      </li>
      <li class="byg-last"><span class="byg-n" aria-hidden="true">{{ steps.length + 1 }}</span><span>Leave a handover note below</span></li>
    </ol>
    <div class="btns"><button @click="back">Back to available</button><button @click="ui.close">Skip</button></div>
  </div>
</template>

<style scoped>
.byg { margin-bottom: 12px; }
.byg-t { margin: 0 0 6px; color: var(--mut); }
ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.byg-l { flex: 1; }
.byg-n { flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: var(--yel); color: var(--on-accent); font-size: 11px; }
.byg-last { display: flex; gap: 10px; align-items: center; padding: 8px 10px; }
</style>
