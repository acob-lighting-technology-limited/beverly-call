<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { PhoneBinding } from '@beverly-call/shared'
import { api } from '@/lib/api'
import { maskPhone } from '@/lib/mask'
import { shortDate } from '@/lib/format'
import { useSession } from '@/stores/session'
import { useSettings } from '@/stores/settings'
import { useToast } from '@/stores/toast'

/** Number-binding requests. Supervisors and admins decide; agents follow the status of their own requests. */
const session = useSession()
const settings = useSettings()
const show = (p: string): string => (settings.p.mask ? maskPhone(p) : p)
const CHECK_NAMES = { meter: 'Meter number', name: 'Full name', lastPurchase: 'Last purchase', address: 'Address' } as const
const confirmed = (b: PhoneBinding): string => (Object.keys(CHECK_NAMES) as (keyof typeof CHECK_NAMES)[]).filter((k) => b.checks[k]).map((k) => CHECK_NAMES[k]).join(', ')
const toast = useToast()
const rows = ref<PhoneBinding[]>([])
const loaded = ref(false)
const busy = ref('')
const canDecide = computed(() => session.role === 'supervisor' || session.role === 'admin')

async function load(): Promise<void> { try { rows.value = await api<PhoneBinding[]>('/bindings') } catch { rows.value = [] } loaded.value = true }
async function decide(b: PhoneBinding, approve: boolean): Promise<void> {
  busy.value = b.id
  try {
    const removing = !approve && b.status === 'applied'
    await api(`/bindings/${b.id}/decision`, { method: 'POST', body: JSON.stringify({ approve, note: approve ? undefined : removing ? 'Removed' : 'Not verified' }) })
    toast.show(approve ? 'Number bound' : removing ? 'Number removed' : 'Request rejected'); await load()
  } catch (e) { toast.show(e instanceof Error && e.message ? e.message : 'Could not record the decision'); await load() }
  finally { busy.value = '' }
}
function remove(b: PhoneBinding): void { if (window.confirm('Remove this number? It will no longer identify the customer.')) void decide(b, false) }
const open = (b: PhoneBinding): boolean => b.status === 'pending' || b.status === 'approved'
/** Waiting requests first, then numbers in use, then recent rejections. */
const shown = computed(() => rows.value.filter((r) => open(r) || r.status === 'applied' || r.createdAt > new Date(Date.now() - 7 * 864e5).toISOString())
  .sort((a, b) => Number(open(b)) - Number(open(a))).slice(0, 50))
onMounted(load)
defineExpose({ load })
</script>

<template>
  <div v-if="shown.length" class="bp" aria-label="Number binding requests">
    <div v-for="b in shown" :key="b.id" class="bp-r">
      <div><b translate="no">{{ show(b.phone) }}</b> → {{ b.customerName || 'Customer' }} · {{ b.meter }}<template v-if="b.label"> · {{ b.label }}</template>
        <span class="bp-s">Requested by {{ b.requestedByName }} · {{ shortDate(b.createdAt) }}<template v-if="b.crmResult"> · CRM: {{ b.crmResult === 'primary' ? 'phone set' : 'added as extra number' }}</template></span>
        <span class="bp-s">Confirmed: {{ confirmed(b) }}</span>
        <span v-if="b.decidedByName || b.decisionNote" class="bp-s">{{ b.decidedByName }}<template v-if="b.decisionNote"> · {{ b.decisionNote }}</template></span></div>
      <template v-if="open(b) && canDecide && (session.role === 'admin' || b.requestedBy !== session.user?.id)">
        <button v-if="b.status === 'pending'" :disabled="busy === b.id" @click="decide(b, false)">Reject</button><button class="y" :disabled="busy === b.id" @click="decide(b, true)">Approve</button>
      </template>
      <button v-else-if="b.status === 'applied' && canDecide" :disabled="busy === b.id" @click="remove(b)">Remove</button>
      <span v-else class="bp-t" :data-s="b.status">{{ b.status === 'applied' ? 'Bound' : b.status }}</span>
    </div>
  </div>
  <p v-else-if="loaded" class="bp bp-s">No number binding requests yet.</p>
</template>

<style>
.bp { margin: 12px 0; padding: 12px 14px; border-radius: 18px; background: var(--card); }
.bp-r { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-top: 1px dotted var(--line); font-size: 14px; }
.bp-r:first-child { border-top: 0; }
.bp-r > div { flex: 1; min-width: 0; } .bp-s { display: block; font-size: 12px; color: var(--mut); }
.bp-t { font-size: 12px; padding: 3px 10px; border-radius: 999px; background: var(--panel); text-transform: capitalize; }
</style>
