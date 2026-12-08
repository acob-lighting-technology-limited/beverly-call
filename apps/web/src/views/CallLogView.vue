<script setup lang="ts">
/** Every call in and out, with the full story of each: outcome, agent, customer, notes, recording and earlier calls from the number. */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { LANGUAGE_NAMES, type CallLogDetail, type CallLogRow } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'
import ContactModal from '@/components/ContactModal.vue'
import PageHeader from '@/components/PageHeader.vue'
import KpiTile from '@/components/KpiTile.vue'
import EmptyState from '@/components/EmptyState.vue'
import StateBanner from '@/components/StateBanner.vue'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { clock, shortDate } from '@/lib/format'
import { maskPhone } from '@/lib/mask'
import { useSession } from '@/stores/session'
import { useSettings } from '@/stores/settings'
import { useToast } from '@/stores/toast'
import { useOutgoingCall } from '@/lib/outgoing'

const router = useRouter()
const settings = useSettings()
const session = useSession()
const toast = useToast()
const outgoing = useOutgoingCall()
async function callNow(number: string): Promise<void> { if (await outgoing.dialNumber(number)) open.value = null }

const days = ref(7)
const q = ref('')
const filter = ref<'all' | 'missed' | 'inbound' | 'outbound'>('all')
const log = useResource(() => api<CallLogRow[]>(`/calls/log?days=${days.value}&q=${encodeURIComponent(q.value.trim())}`))
let typing = 0, poll = 0
watch(days, () => void log.reload())
watch(q, () => { clearTimeout(typing); typing = window.setTimeout(() => void log.reload(), 300) })
onMounted(() => { poll = window.setInterval(() => { if (!document.hidden) void log.reload() }, 15_000) })
onBeforeUnmount(() => { clearInterval(poll); clearTimeout(typing) })

const isMissed = (r: CallLogRow): boolean => r.direction === 'inbound' && ['No agent free', 'Left at the menu', 'Missed', 'Voicemail'].includes(r.outcome)
const rows = computed(() => (log.data.value ?? []).filter((r) => filter.value === 'all' || (filter.value === 'missed' ? isMissed(r) : r.direction === filter.value)))
const missed = computed(() => (log.data.value ?? []).filter(isMissed).length)
const callers = computed(() => new Set((log.data.value ?? []).map((r) => r.number)).size)
const show = (p: string): string => (settings.p.mask ? maskPhone(p) : p)
const when = (iso: string): string => shortDate(iso)
const tone = (r: CallLogRow): string => (isMissed(r) ? 'bad' : r.outcome === 'In progress' ? 'vi' : ['Not wrapped up', 'No answer', 'Not connected', 'No outcome recorded'].includes(r.outcome) ? 'ye' : 'ok')
const FILTERS = [{ id: 'all', label: 'All' }, { id: 'missed', label: 'Missed' }, { id: 'inbound', label: 'Incoming' }, { id: 'outbound', label: 'Outgoing' }] as const

const open = ref<CallLogDetail | null>(null)
const audio = ref('')
const saving = ref<{ phone: string; name: string } | null>(null)
function saveContact(c: CallLogDetail): void { saving.value = { phone: c.number, name: c.customerName ?? '' }; open.value = null }
async function view(id: string): Promise<void> {
  audio.value = ''
  try { open.value = await api<CallLogDetail>(`/calls/log/${id}`) } catch { toast.show('Could not open this call') }
}
async function play(id: string): Promise<void> {
  try { audio.value = (await api<{ url: string }>(`/recordings/${id}/url`)).url } catch (e) { toast.show(e instanceof Error && e.message ? e.message : 'The recording is not ready yet') }
}
async function callBack(c: CallLogDetail): Promise<void> {
  try {
    await api('/callbacks', { method: 'POST', body: JSON.stringify({ phone: c.number, customerRef: c.customer?.id, language: c.language, reason: 'From the call log', minutes: 0 }) })
    toast.show('Added to callbacks'); open.value = null; void router.push('/cb')
  } catch { toast.show('Could not add the callback') }
}
function openCustomer(id: string): void { open.value = null; void router.push({ path: '/cust', query: { open: id } }) }

/** Spreadsheet export of what is on screen. A leading = + - @ is neutralised so a cell is never run as a formula. */
function exportCsv(): void {
  const cell = (v: unknown): string => { const s = String(v ?? ''); return `"${(/^[=@\t\r]|^[+-](?!\d+$)/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` }
  const head = ['Date', 'Direction', 'Number', 'Customer', 'Language', 'Agent', 'Outcome', 'Seconds', 'Cost NGN']
  const lines = rows.value.map((r) => [r.startedAt, r.direction, show(r.number), r.customerName, LANGUAGE_NAMES[r.language], r.agentName, r.outcome, r.seconds, r.costNgn].map(cell).join(','))
  const url = URL.createObjectURL(new Blob([[head.map(cell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: `call-log-${new Date().toISOString().slice(0, 10)}.csv` })
  a.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <section>
    <PageHeader title="Call log">
      <div v-if="log.data.value" v-hover-scroll class="kp"><KpiTile icon="phone" :value="log.data.value.length" label="Calls" /><KpiTile icon="alert" :value="missed" label="Missed" dark /><KpiTile icon="users" :value="callers" label="Numbers" /></div>
    </PageHeader>
    <StateBanner :loading="log.loading.value && !log.data.value" :error="log.error.value" what="the call log" />
    <div v-if="log.data.value" class="bento">
      <div class="c s12 w2">
        <div class="ss cl-filters" role="group" aria-label="Show"><button v-for="f in FILTERS" :key="f.id" :class="{ on: filter === f.id }" @click="filter = f.id">{{ f.label }}</button></div>
        <div class="dtb">
          <label class="sch"><Icon name="x-srch" /><input v-model="q" type="search" aria-label="Search calls" placeholder="Search by number or customer" /></label>
          <select v-model.number="days" aria-label="Period" class="cl-days"><option :value="1">Today</option><option :value="7">7 days</option><option :value="30">30 days</option><option :value="0">All time</option></select>
          <button v-if="session.role !== 'agent'" :disabled="!rows.length" @click="exportCsv">Export</button>
        </div>
        <div v-if="rows.length" class="scroll dv-table"><table class="rt"><thead><tr><th>When</th><th>Number</th><th>Direction</th><th>Language</th><th>Agent</th><th>Outcome</th><th>Length</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" tabindex="0" style="cursor: pointer" @click="view(r.id)" @keydown.enter="view(r.id)">
              <td data-label="When">{{ when(r.startedAt) }}</td>
              <td data-label="Number"><b style="font-weight: 400" translate="no">{{ show(r.number) }}</b><small class="cl-sub">{{ r.customerName ?? 'Unknown caller' }}<template v-if="r.callsFromNumber > 1"> · {{ r.callsFromNumber }} calls</template></small></td>
              <td data-label="Direction">{{ r.direction === 'inbound' ? 'Incoming' : 'Outgoing' }}</td>
              <td data-label="Language">{{ LANGUAGE_NAMES[r.language] }}</td>
              <td data-label="Agent">{{ r.agentName ?? '—' }}</td>
              <td data-label="Outcome"><span class="pill" :class="tone(r)">{{ r.outcome }}</span></td>
              <td data-label="Length">{{ r.seconds === null ? '—' : clock(r.seconds) }}</td>
            </tr>
          </tbody></table></div>
        <EmptyState v-else icon="phone" :title="q || filter !== 'all' ? 'No calls match' : 'No calls yet'" hint="Calls appear here as soon as they reach the phone number." />
      </div>
    </div>

    <Modal :open="!!open" :title="open ? show(open.number) : 'Call'" wide @close="open = null">
      <template v-if="open">
        <div class="row"><span>Customer</span><span>{{ open.customer?.name || 'Unknown caller' }}<template v-if="open.customer?.meter"> · {{ open.customer.meter }}</template></span></div>
        <div class="row"><span>When</span><span>{{ when(open.startedAt) }}</span></div>
        <div class="row"><span>Direction</span><span>{{ open.direction === 'inbound' ? 'Incoming' : 'Outgoing' }}</span></div>
        <div class="row"><span>Language</span><span>{{ LANGUAGE_NAMES[open.language] }}</span></div>
        <div class="row"><span>Agent</span><span>{{ open.agentName ?? '—' }}</span></div>
        <div class="row"><span>Outcome</span><span class="pill" :class="tone(open)">{{ open.outcome }}</span></div>
        <div class="row"><span>Length</span><span>{{ open.seconds === null ? '—' : clock(open.seconds) }}</span></div>
        <div v-if="open.costNgn !== null" class="row"><span>Cost</span><span>NGN {{ open.costNgn.toFixed(2) }}</span></div>
        <div v-if="open.rating" class="row"><span>Customer rating</span><span>{{ open.rating }} of 5</span></div>
        <div v-if="open.callbackStatus" class="row"><span>Callback</span><span>{{ open.callbackStatus }}</span></div>
        <div v-if="open.recordingId" class="row"><span>Recording</span><button @click="play(open.recordingId)">Play</button></div>
        <audio v-if="audio" :src="audio" controls autoplay style="width: 100%" aria-label="Call recording"></audio>
        <template v-if="open.wrapNotes || open.notes.length">
          <h3>Notes</h3>
          <p v-if="open.wrapNotes" translate="no">{{ open.wrapNotes }}</p>
          <div v-for="(n, i) in open.notes" :key="i" class="row"><span translate="no">{{ n.body }}<small class="cl-sub">{{ n.author }} · {{ when(n.at) }}</small></span></div>
        </template>
        <h3>Other calls from this number</h3>
        <button v-for="h in open.history" :key="h.id" class="row cl-history" @click="view(h.id)"><span>{{ when(h.startedAt) }}</span><span class="pill" :class="tone(h)">{{ h.outcome }}</span></button>
        <p v-if="!open.history.length" style="color: var(--mut)">This is the only call.</p>
      </template>
      <template #footer>
        <button v-if="open?.customer" @click="openCustomer(open.customer.id)">Open customer</button>
        <button v-if="open" @click="saveContact(open)">Save contact</button>
        <button v-if="open && session.takesCalls" @click="callBack(open)">Call back later</button>
        <button v-if="open && session.takesCalls" @click="callNow(open.number)">Call now</button>
        <button class="y" @click="open = null">Close</button>
      </template>
    </Modal>
    <ContactModal :open="!!saving" :phone="saving?.phone" :name="saving?.name" @close="saving = null" @saved="log.reload()" />
  </section>
</template>

<style scoped>
.cl-filters { max-width: 420px; margin-bottom: var(--sp-3); }
.cl-days { width: auto; }
.cl-sub { display: block; color: var(--mut); }
.cl-history { width: 100%; text-align: left; }
</style>
