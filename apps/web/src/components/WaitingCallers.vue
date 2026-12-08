<script setup lang="ts">
/** Callers on hold. Taking one rings our own number from the browser phone, and the carrier joins the two. */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { WaitingCallers } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import { api } from '@/lib/api'
import { useSoftphone } from '@/stores/softphone'
import { useToast } from '@/stores/toast'

const emit = defineEmits<{ taken: [] }>()
const phone = useSoftphone()
const toast = useToast()
const count = ref(0)
let timer = 0

async function check(): Promise<void> {
  try { count.value = (await api<WaitingCallers>('/calls/waiting')).count } catch { count.value = 0 }
}
async function take(): Promise<void> {
  if (phone.state !== 'ready' || phone.busy) { toast.show('The browser phone is not ready'); return }
  try {
    const next = await api<{ phone: string }>('/calls/next', { method: 'POST' })
    if (!phone.call(next.phone, { internal: true })) toast.show('The browser phone is not ready')
    emit('taken')
  } catch (e) { toast.show(e instanceof Error ? e.message : 'Could not take the caller') }
  await check()
}
onMounted(() => { void check(); timer = window.setInterval(() => void check(), 5000) })
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <button v-if="count && !phone.busy" class="chipb w" role="status" @click="take"><Icon name="users" />{{ count === 1 ? '1 caller waiting. Take the call' : `${count} callers waiting. Take the next` }}</button>
</template>
