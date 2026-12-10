<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { ActiveCall } from '@beverly-call/shared'
import CallStage from '@/components/CallStage.vue'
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
const box = ref<InstanceType<typeof CallStage>>()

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
const named = computed(() => !!call.value && call.value.name !== call.value.number)
const name = computed(() => (named.value ? call.value!.name : number.value))
const STATUS = { calling: 'Calling…', ringing: 'Ringing…', open: 'Waiting for them to answer', answered: '', ended: 'Call ended', failed: 'Call failed' } as const

function press(k: string): void { dialled.value += k; playDtmf(k, settings.p.sounds); phone.dtmf(k) }
function float(): void { void openFloat(phone).catch(() => toast.show('Could not open the floating window')) }
function details(): void { phone.minimise(true); void router.push('/call') }
async function finish(): Promise<void> { await router.push('/call'); phone.finishOutgoing() }
function again(): void { if (out.value && !phone.call(out.value.number)) toast.show('The browser phone is not ready') }
</script>

<template>
  <CallStage v-if="shown && out" ref="box" role="dialog" :status="STATUS[out.stage]" :name="name" :number="number" :named="named" :call="call" :pulse="!over"
    :errors="[out.stage === 'failed' && phone.failure, phone.audioWarning]">
    <div v-if="keypad && out.stage === 'open'" class="cs-pad">
      <div class="typed" aria-live="polite">{{ dialled }}</div>
      <div class="kg"><button v-for="k in '123456789*0#'.split('')" :key="k" @click="press(k)">{{ k }}</button></div>
    </div>
    <div v-if="!over" class="cs-tools">
      <button :disabled="!phone.connected" :aria-pressed="phone.muted" @click="phone.setMuted(!phone.muted)"><i><Icon name="mic" /></i>Mute</button>
      <button :disabled="!phone.connected" :aria-pressed="keypad" @click="keypad = !keypad"><i><Icon name="keys" /></i>Keypad</button>
      <button @click="details"><i><Icon name="note" /></i>Notes and details</button>
      <button v-if="canFloat()" @click="float"><i><Icon name="phone" /></i>Float call window</button>
    </div>
    <div class="cs-act">
      <template v-if="over">
        <button class="yes" @click="again"><i><Icon name="phone" /></i>Call again</button>
        <button @click="finish"><i><Icon name="check" /></i>Wrap up</button>
      </template>
      <button v-else class="no" @click="finish"><i><Icon name="phone" style="transform: rotate(135deg)" /></i>{{ out.stage === 'open' ? 'Hang up' : 'Cancel call' }}</button>
    </div>
  </CallStage>
</template>
