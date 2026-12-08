<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { ActiveCall } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import { api } from '@/lib/api'
import { canFloat, openFloat } from '@/lib/call-alerts'
import { maskPhone } from '@/lib/mask'
import { playDtmf } from '@/lib/tones'
import { useSettings } from '@/stores/settings'
import { useSoftphone } from '@/stores/softphone'
import { useToast } from '@/stores/toast'

/** Full screen from the moment a call is placed until the person answers, or the call ends or fails. */
const phone = useSoftphone()
const settings = useSettings()
const toast = useToast()
const router = useRouter()

const out = computed(() => phone.outgoing)
const shown = computed(() => !!out.value && out.value.stage !== 'answered' && !out.value.minimised)
const over = computed(() => out.value?.stage === 'ended' || out.value?.stage === 'failed')
const call = ref<ActiveCall | null>(null)
const keypad = ref(false)
const dialled = ref('')
const box = ref<HTMLElement>()

/* Picked up: the call screen takes over, with the timer running. */
watch(() => out.value?.stage, (s) => { if (s === 'answered' && !out.value?.minimised) void router.push('/call') })

watch(() => out.value?.startedAt, async (at) => {
  call.value = null; keypad.value = false; dialled.value = ''
  if (!at) return
  await nextTick()
  box.value?.focus() // not on a button, so a stray Enter cannot hang up
  try { const c = await api<ActiveCall | null>('/calls/active'); if (out.value?.startedAt === at) call.value = c } catch { /* the number is enough */ }
}, { immediate: true })

const number = computed(() => {
  const n = out.value?.number ?? ''
  return settings.p.mask ? maskPhone(n) : n
})
const name = computed(() => (call.value && call.value.name !== call.value.number ? call.value.name : number.value))
const initials = computed(() => (name.value === number.value ? '#' : name.value.split(' ').map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase()))
const STATUS = { calling: 'Calling…', ringing: 'Ringing…', open: 'Waiting for them to answer', answered: '', ended: 'Call ended', failed: 'Call failed' } as const

function press(k: string): void { dialled.value += k; playDtmf(k, settings.p.sounds); phone.dtmf(k) }
function float(): void { void openFloat(phone).catch(() => toast.show('Could not open the floating window')) }
function details(): void { phone.minimise(true); void router.push('/call') }
async function finish(): Promise<void> { await router.push('/call'); phone.finishOutgoing() }
function again(): void { if (out.value && !phone.call(out.value.number)) toast.show('The browser phone is not ready') }
</script>

<template>
  <div v-if="shown && out" ref="box" class="out" role="dialog" aria-modal="true" aria-labelledby="out-name" tabindex="-1">
    <div class="o-state" role="status">{{ STATUS[out.stage] }}</div>
    <div class="o-who">
      <div class="av" :class="{ live: !over }" aria-hidden="true">{{ initials }}</div>
      <div id="out-name" class="nm" translate="no">{{ name }}</div>
      <div v-if="name !== number" class="sub" translate="no">{{ number }}</div>
      <div v-if="out.stage === 'failed' && phone.failure" class="err" role="alert">{{ phone.failure }}</div>
      <div v-if="phone.audioWarning" class="err" role="alert">{{ phone.audioWarning }}</div>
      <div v-if="call" class="chips">
        <span v-if="call.customer?.meter"><Icon name="bolt" />{{ call.customer.meter }}</span>
        <span v-if="call.customer && call.customer.balance !== null"><Icon name="wallet" />NGN {{ call.customer.balance.toLocaleString('en-US') }}</span>
        <span v-if="call.openTickets" class="w"><Icon name="flag" />{{ call.openTickets === 1 ? 'Open ticket' : `${call.openTickets} open tickets` }}</span>
        <span v-if="call.outage" class="w"><Icon name="alert" />{{ call.outage }}</span>
      </div>
    </div>

    <div class="bottom">
      <div v-if="keypad && out.stage === 'open'" class="pad">
        <div class="typed" aria-live="polite">{{ dialled }}</div>
        <div class="kg"><button v-for="k in '123456789*0#'.split('')" :key="k" @click="press(k)">{{ k }}</button></div>
      </div>
      <div v-if="!over" class="tools">
        <button :disabled="!phone.connected" :aria-pressed="phone.muted" @click="phone.setMuted(!phone.muted)"><i><Icon name="mic" /></i>Mute</button>
        <button :disabled="!phone.connected" :aria-pressed="keypad" @click="keypad = !keypad"><i><Icon name="keys" /></i>Keypad</button>
        <button @click="details"><i><Icon name="note" /></i>Notes and details</button>
        <button v-if="canFloat()" @click="float"><i><Icon name="phone" /></i>Float call window</button>
      </div>
      <div class="act">
        <template v-if="over">
          <button class="yes" @click="again"><i><Icon name="phone" /></i>Call again</button>
          <button class="done" @click="finish"><i><Icon name="check" /></i>Wrap up</button>
        </template>
        <button v-else class="no" @click="finish"><i><Icon name="phone" style="transform: rotate(135deg)" /></i>{{ out.stage === 'open' ? 'Hang up' : 'Cancel call' }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.out { position: fixed; inset: 0; z-index: 90; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: max(28px, env(safe-area-inset-top)) 16px max(32px, env(safe-area-inset-bottom)); background: linear-gradient(180deg, var(--card) 35%, color-mix(in srgb, var(--yel) 24%, var(--card))); color: var(--ink); text-align: center; overflow-y: auto; outline: none; }
.o-state { font-size: 15px; color: var(--mut); }
.out > * { flex: none; }
.o-who { margin: auto 0; display: grid; justify-items: center; gap: 8px; }
.av { width: 96px; height: 96px; border-radius: 99px; display: grid; place-items: center; font-size: 36px; background: var(--yel); color: var(--on-accent); }
.av.live { animation: ring 1.6s ease-out infinite; }
@keyframes ring { from { box-shadow: 0 0 0 0 color-mix(in srgb, var(--yel) 60%, transparent); } to { box-shadow: 0 0 0 28px transparent; } }
@media (prefers-reduced-motion: reduce) { .av.live { animation: none; } }
.nm { font-size: 26px; margin-top: 12px; } .sub { color: var(--mut); }
.err { color: var(--badt); background: var(--bad); border-radius: 12px; padding: 8px 14px; max-width: 360px; font-size: 13px; }
.chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 8px; }
.chips span { display: inline-flex; align-items: center; gap: 5px; padding: 6px 12px; border-radius: 99px; font-size: 12px; background: var(--call-chip); }
.chips span.w { background: var(--bad); color: var(--badt); }
.chips :deep(.i) { width: 14px; height: 14px; }
.bottom { display: grid; justify-items: center; gap: 20px; }
.typed { min-height: 24px; font-size: 20px; }
.pad .kg { display: grid; grid-template-columns: repeat(3, 56px); gap: 8px; }
.pad .kg button { height: 44px; border-radius: 99px; background: var(--call-chip); color: var(--ink); }
.tools { display: flex; flex-wrap: wrap; justify-content: center; gap: 20px; }
.tools button, .act button { display: grid; justify-items: center; align-content: start; gap: 6px; background: none; padding: 0; height: auto; font-size: 12px; color: var(--ink); }
.tools button { width: 76px; }
.tools button:disabled { opacity: .4; }
.tools i { width: 52px; height: 52px; border-radius: 99px; display: grid; place-items: center; background: var(--call-chip); }
.tools button[aria-pressed='true'] i { background: var(--ink); color: var(--card); }
.act { display: flex; gap: 56px; }
.act i { width: 72px; height: 72px; border-radius: 99px; display: grid; place-items: center; color: #fff; }
.no i { background: #c0392b; } .yes i { background: #1e8e5a; } .done i { background: #555a60; }
/* Short windows: everything shrinks so Cancel and Hang up stay in view without scrolling. */
@media (max-height: 800px) {
  .out { gap: 8px; padding-top: 14px; padding-bottom: 14px; }
  .av { width: 64px; height: 64px; font-size: 24px; } .nm { font-size: 22px; margin-top: 8px; } .o-who { gap: 4px; }
  .bottom { gap: 10px; } .tools i { width: 44px; height: 44px; } .act i { width: 58px; height: 58px; }
}
</style>
