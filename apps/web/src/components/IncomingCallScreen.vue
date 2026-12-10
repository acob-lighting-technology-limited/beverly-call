<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { ActiveCall } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import { api } from '@/lib/api'
import { maskPhone } from '@/lib/mask'
import { initials } from '@/lib/people'
import { useSettings } from '@/stores/settings'
import { useSoftphone } from '@/stores/softphone'

/** Full screen while the browser phone rings: who is calling, what we know about them, Answer or Decline. */
const phone = useSoftphone()
const settings = useSettings()
const router = useRouter()
const call = ref<ActiveCall | null>(null)
const box = ref<HTMLElement>()

watch(() => phone.ringing, async (from) => {
  call.value = null
  if (!from) return
  await nextTick()
  box.value?.focus() // not on a button, so a stray Enter cannot answer or decline
  // The routed call record has the real caller; the SDK may only name our own number.
  try { const c = await api<ActiveCall | null>('/calls/active'); if (phone.ringing === from) call.value = c } catch { /* the ring itself is enough */ }
}, { immediate: true })

const number = computed(() => {
  const n = call.value?.number ?? phone.ringing ?? ''
  return settings.p.mask ? maskPhone(n) : n
})
const named = computed(() => !!call.value && call.value.name !== call.value.number)
const name = computed(() => (named.value ? call.value!.name : number.value || 'Unknown caller'))
const badge = computed(() => (named.value ? initials(call.value!.name) : '#'))
const LANGUAGE: Record<string, string> = { en: 'English', ha: 'Hausa', yo: 'Yoruba', ig: 'Igbo', pcm: 'Pidgin' }

function answer(): void { phone.answer(); void router.push('/call') }
</script>

<template>
  <div v-if="phone.ringing" ref="box" class="inc" role="alertdialog" aria-modal="true" aria-labelledby="inc-name" tabindex="-1">
    <div class="top">Incoming call<template v-if="call"> · {{ LANGUAGE[call.language] ?? call.language }}</template></div>
    <div class="mid">
      <div class="av" aria-hidden="true">{{ badge }}</div>
      <div id="inc-name" class="nm" translate="no">{{ name }}</div>
      <div class="sub">{{ named ? number : 'Not saved yet' }}</div>
      <div v-if="call" class="chips">
        <span v-if="call.customer?.meter"><Icon name="bolt" />{{ call.customer.meter }}</span>
        <span v-if="call.customer && call.customer.balance !== null"><Icon name="wallet" />NGN {{ call.customer.balance.toLocaleString('en-US') }}</span>
        <span v-if="call.openTickets" class="w"><Icon name="flag" />{{ call.openTickets === 1 ? 'Open ticket' : `${call.openTickets} open tickets` }}</span>
        <span v-if="call.outage" class="w"><Icon name="alert" />{{ call.outage }}</span>
      </div>
    </div>
    <p v-if="phone.failure" class="sub" role="alert">{{ phone.failure }}</p>
    <div class="act">
      <button class="no" @click="phone.hangup()"><i><Icon name="phone" style="transform: rotate(135deg)" /></i>Decline</button>
      <button class="yes" :disabled="phone.answering" @click="answer"><i><Icon name="phone" /></i>{{ phone.answering ? 'Connecting…' : 'Answer' }}</button>
    </div>
  </div>
</template>

<style scoped>
.inc { position: fixed; inset: 0; z-index: 90; display: grid; grid-template-rows: auto 1fr auto auto; gap: 8px; justify-items: center; padding: max(28px, env(safe-area-inset-top)) 16px max(40px, env(safe-area-inset-bottom)); background: linear-gradient(180deg, var(--card) 35%, color-mix(in srgb, #fdd85d 24%, var(--card))); color: var(--ink); text-align: center; overflow-y: auto; outline: none; }
.top { font-size: 14px; color: var(--mut); }
.mid { align-self: center; display: grid; justify-items: center; gap: 8px; }
.av { width: 128px; height: 128px; border-radius: 99px; display: grid; place-items: center; font-size: 40px; background: #fdd85d; color: #222; animation: ring 1.6s ease-out infinite; }
@keyframes ring { from { box-shadow: 0 0 0 0 rgb(253 216 93 / 60%); } to { box-shadow: 0 0 0 28px rgb(253 216 93 / 0%); } }
@media (prefers-reduced-motion: reduce) { .av { animation: none; } }
.nm { font-size: 28px; margin-top: 18px; } .sub { color: var(--mut); }
.chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 12px; }
.chips span { display: inline-flex; align-items: center; gap: 5px; padding: 6px 12px; border-radius: 99px; font-size: 12px; background: var(--call-chip); }
.chips span.w { background: var(--bad); color: var(--badt); }
.chips :deep(.i) { width: 14px; height: 14px; }
.act { display: flex; gap: 72px; }
.act button { display: grid; justify-items: center; gap: 8px; background: none; padding: 0; height: auto; font-size: 13px; color: var(--ink); }
.act i { width: 72px; height: 72px; border-radius: 99px; display: grid; place-items: center; color: #fff; }
.no i { background: #c0392b; } .yes i { background: #1e8e5a; }
</style>
