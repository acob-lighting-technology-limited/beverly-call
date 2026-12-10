<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { ActiveCall } from '@beverly-call/shared'
import CallStage from '@/components/CallStage.vue'
import Icon from '@/components/Icon.vue'
import { api } from '@/lib/api'
import { maskPhone } from '@/lib/mask'
import { useSettings } from '@/stores/settings'
import { useSoftphone } from '@/stores/softphone'

/** Full screen while the browser phone rings: who is calling, what we know about them, Answer or Decline. */
const phone = useSoftphone()
const settings = useSettings()
const router = useRouter()
const call = ref<ActiveCall | null>(null)
const box = ref<InstanceType<typeof CallStage>>()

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

function answer(): void { phone.answer(); void router.push('/call') }
</script>

<template>
  <CallStage v-if="phone.ringing" ref="box" role="alertdialog" status="Incoming call" :name="name" :number="number" :named="named" :call="call" :errors="[phone.failure]" pulse>
    <div class="cs-act">
      <button class="no" @click="phone.hangup()"><i><Icon name="phone" style="transform: rotate(135deg)" /></i>Decline</button>
      <button class="yes" :disabled="phone.answering" @click="answer"><i><Icon name="phone" /></i>{{ phone.answering ? 'Connecting…' : 'Answer' }}</button>
    </div>
  </CallStage>
</template>
