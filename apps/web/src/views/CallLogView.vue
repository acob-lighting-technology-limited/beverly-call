<script setup lang="ts">
/** Every call in and out, who it was first and the number under it, with the full story of each call one tap away. */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { LANGUAGE_NAMES, type CallLogDetail, type CallLogFilter, type CallLogPage, type CallLogRow } from '@beverly-call/shared'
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
import { downloadCsv, initials } from '@/lib/people'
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

const PAGE = 50
const days = ref(7)
const q = ref('')
const filter = ref<CallLogFilter>('all')
const offset = ref(0)
const query = (limit: number, from: number): string => `/calls/log?days=${days.value}&filter=${filter.value}&q=${encodeURIComponent(q.value.trim())}&limit=${limit}&offset=${from}`
const log = useResource(() => api<CallLogPage>(query(PAGE, offset.value)))
const rows = computed(() => log.data.value?.rows ?? [])
let typing = 0, poll = 0
const again = (): void => { offset.value = 0; void log.reload() }
watch([days, filter], again)
watch(q, () => { clearTimeout(typing); typing = window.setTimeout(again, 300) })
onMounted(() => { poll = window.setInterval(() => { if (!document.hidden) void log.reload() }, 15_000) })
onBeforeUnmount(() => { clearInterval(poll); clearTimeout(typing) })
function page(step: number): void { offset.value = Math.max(0, offset.value + step * PAGE); void log.reload() }

const show = (p: string): string => (settings.p.mask ? maskPhone(p) : p)
const title = (r: CallLogRow): string => r.name ?? show(r.number)
const tone = (r: CallLogRow): string => (r.missed ? 'bad' : r.outcome === 'In progress' ? 'vi' : ['Not wrapped up', 'No answer', 'Not connected', 'No outcome recorded'].includes(r.outcome) ? 'ye' : 'ok')
const direction = (r: CallLogRow): string => (r.missed ? 'Missed' : r.direction === 'inbound' ? 'Incoming' : 'Outgoing')
const FILTERS = [{ id: 'all', label: 'All' }, { id: 'missed', label: 'Missed' }, { id: 'inbound', label: 'Incoming' }, { id: 'outbound', label: 'Outgoing' }] as const

const open = ref<CallLogDetail | null>(null)
const audio = ref('')
const saving = ref<{ phone: string; name: string } | null>(null)
function saveContact(r: CallLogRow): void { saving.value = { phone: r.number, name: r.name ?? '' }; open.value = null }
function openContact(id: string): void { open.value = null; void router.push({ path: '/contacts', query: { open: id } }) }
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
async function copy(t: string): Promise<void> { try { await navigator.clipboard.writeText(t); toast.show('Copied') } catch { toast.show('Copy is blocked in this browser') } }

/** Spreadsheet of everything matching the filters, not only the page on screen. */
const exporting = ref(false)
async function exportCsv(): Promise<void> {
  exporting.value = true
  try {
    const all: CallLogRow[] = []
    for (let from = 0; from < 5000; from += 200) {
      const p = await api<CallLogPage>(query(200, from))
      all.push(...p.rows)
      if (all.length >= p.total || !p.rows.length) break
    }
    downloadCsv('call-log', ['Date', 'Direction', 'Name', 'Number', 'Language', 'Agent', 'Outcome', 'Seconds', 'Cost NGN'],
      all.map((r) => [r.startedAt, r.direction, r.name, show(r.number), LANGUAGE_NAMES[r.language], r.agentName, r.outcome, r.seconds, r.costNgn]))
  } catch { toast.show('Could not export the call log') }
  finally { exporting.value = false }
}
</script>

<template>
  <section>
    <PageHeader title="Call log">
      <div v-if="log.data.value" v-hover-scroll class="kp"><KpiTile icon="phone" :value="log.data.value.calls" label="Calls" /><KpiTile icon="alert" :value="log.data.value.missed" label="Missed" dark /><KpiTile icon="users" :value="log.data.value.numbers" label="Numbers" /></div>
    </PageHeader>
    <StateBanner :loading="log.loading.value && !log.data.value" :error="log.error.value" what="the call log" />
    <div v-if="log.data.value" class="bento">
      <div class="c s12 w2">
        <div class="ss cl-filters" role="group" aria-label="Show"><button v-for="f in FILTERS" :key="f.id" :class="{ on: filter === f.id }" :aria-pressed="filter === f.id" @click="filter = f.id">{{ f.label }}</button></div>
        <div class="cl-bar">
          <label class="cl-search"><Icon name="x-srch" /><input v-model="q" type="search" aria-label="Search calls" placeholder="Search name or number" /></label>
          <select v-model.number="days" aria-label="Period"><option :value="1">Today</option><option :value="7">7 days</option><option :value="30">30 days</option><option :value="0">All time</option></select>
          <button v-if="session.role !== 'agent'" :disabled="!rows.length || exporting" aria-label="Export" title="Export" class="cl-icon" @click="exportCsv"><Icon name="dl" /></button>
        </div>

        <ul v-if="rows.length" class="cl-list">
          <li v-for="r in rows" :key="r.id" :class="{ missed: r.missed }">
            <button class="cl-main" @click="view(r.id)">
              <span class="cl-av" aria-hidden="true">{{ initials(r.name) }}</span>
              <span class="cl-who">
                <b translate="no">{{ title(r) }}<em v-if="r.callsFromNumber > 1">{{ r.callsFromNumber }}</em></b>
                <small><template v-if="r.name"><span translate="no">{{ show(r.number) }}</span> · </template><span class="cl-dir">{{ direction(r) }}</span></small>
              </span>
              <span class="cl-agent">{{ r.agentName ?? '—' }}<small>{{ LANGUAGE_NAMES[r.language] }}</small></span>
              <span class="cl-outcome"><span class="pill" :class="tone(r)">{{ r.outcome }}</span></span>
              <span class="cl-when">{{ shortDate(r.startedAt) }}<small>{{ r.seconds === null ? '' : clock(r.seconds) }}</small></span>
            </button>
            <span class="cl-actions">
              <button v-if="!r.contactId" class="cl-icon" :aria-label="`Save ${title(r)} to contacts`" title="Save contact" @click="saveContact(r)"><Icon name="plus" /></button>
              <button v-if="session.takesCalls" class="cl-icon y" :aria-label="`Call ${title(r)}`" title="Call" @click="callNow(r.number)"><Icon name="phone" /></button>
            </span>
          </li>
        </ul>
        <EmptyState v-else icon="phone" :title="q || filter !== 'all' ? 'No calls match' : 'No calls yet'" hint="Calls appear here as soon as they reach the phone number." />
        <div v-if="log.data.value.total > PAGE" class="cl-pager"><button :disabled="!offset" @click="page(-1)">Newer</button><span>{{ offset + 1 }}–{{ offset + rows.length }} of {{ log.data.value.total }}</span><button :disabled="offset + PAGE >= log.data.value.total" @click="page(1)">Older</button></div>
      </div>
    </div>

    <Modal :open="!!open" :title="open ? title(open) : 'Call'" wide @close="open = null">
      <template v-if="open">
        <div class="cl-card">
          <span class="cl-av big" aria-hidden="true">{{ initials(open.name) }}</span>
          <span class="cl-who"><b translate="no">{{ title(open) }}</b><small translate="no">{{ open.name ? show(open.number) : 'Not saved yet' }}</small></span>
          <button class="cl-icon" aria-label="Copy number" title="Copy number" @click="copy(open.number)"><Icon name="copy" /></button>
        </div>
        <div class="cl-quick">
          <button @click="saveContact(open)">{{ open.contactId ? 'Edit contact' : 'Save contact' }}</button>
          <button v-if="open.contactId" @click="openContact(open.contactId)">Open contact</button>
          <button v-if="open.customer" @click="openCustomer(open.customer.id)">Open customer</button>
        </div>
        <div v-if="open.customer" class="row"><span>Customer</span><span translate="no">{{ open.customer.name }}<template v-if="open.customer.meter"> · {{ open.customer.meter }}</template></span></div>
        <div class="row"><span>When</span><span>{{ shortDate(open.startedAt) }}</span></div>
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
          <div v-for="(n, i) in open.notes" :key="i" class="row"><span translate="no">{{ n.body }}<small class="cl-sub">{{ n.author }} · {{ shortDate(n.at) }}</small></span></div>
        </template>
        <h3>Other calls from this number</h3>
        <button v-for="h in open.history" :key="h.id" class="row cl-history" @click="view(h.id)"><span>{{ h.direction === 'inbound' ? 'Incoming' : 'Outgoing' }} · {{ shortDate(h.startedAt) }}</span><span class="pill" :class="tone(h)">{{ h.outcome }}</span></button>
        <p v-if="!open.history.length" class="cl-sub">This is the only call.</p>
      </template>
      <template #footer>
        <button v-if="open && session.takesCalls" @click="callBack(open)">Call back later</button>
        <button v-if="open && session.takesCalls" class="y" @click="callNow(open.number)">Call now</button>
        <button v-else class="y" @click="open = null">Close</button>
      </template>
    </Modal>
    <ContactModal :open="!!saving" :phone="saving?.phone" :name="saving?.name" @close="saving = null" @saved="log.reload()" />
  </section>
</template>

<style scoped>
.cl-filters { max-width: 420px; margin-bottom: var(--sp-3); }
.cl-bar { display: flex; gap: var(--sp-2); align-items: center; }
.cl-bar select { width: auto; flex: none; }
.cl-search { flex: 1; min-width: 0; max-width: 360px; display: flex; align-items: center; gap: var(--sp-2); height: 38px; padding: 0 14px; border-radius: var(--r-pill); background: var(--surface-muted); border: 1px solid var(--border); }
.cl-search input { flex: 1; min-width: 0; background: none; border: 0; outline: 0; color: inherit; font: inherit; height: 100%; padding: 0; }
.cl-list { list-style: none; margin: var(--sp-3) 0 0; padding: 0; display: grid; gap: 6px; }
.cl-list li { display: flex; align-items: center; gap: var(--sp-2); padding: 4px var(--sp-2) 4px 4px; border: 1px solid var(--border); border-radius: var(--r-lg); min-width: 0; }
.cl-list li:hover { background: color-mix(in srgb, var(--accent) 7%, transparent); }
.cl-main { flex: 1; min-width: 0; display: grid; justify-items: stretch; justify-content: stretch; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: 'av who when' 'av outcome when'; column-gap: var(--sp-3); row-gap: 3px; align-items: center; height: auto; padding: 6px; background: none; color: inherit; text-align: left; border-radius: var(--r-md); }
.cl-av { grid-area: av; flex: none; width: 40px; height: 40px; display: grid; place-items: center; border-radius: 14px; background: color-mix(in srgb, var(--accent) 22%, transparent); font-size: var(--fs-md); }
.cl-list li.missed .cl-av { background: var(--danger-bg); color: var(--danger-fg); }
.cl-av.big { width: 56px; height: 56px; border-radius: 18px; font-size: var(--fs-xl); }
.cl-who { grid-area: who; flex: 1; min-width: 0; display: grid; gap: 1px; }
.cl-who b { display: flex; align-items: center; gap: 6px; font-weight: var(--fw-medium); font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cl-list li.missed .cl-who b { color: var(--danger-fg); }
.cl-who em { font-style: normal; font-weight: var(--fw-regular); font-size: 10px; padding: 0 6px; border-radius: var(--r-pill); background: var(--surface-muted); color: var(--text-muted); }
.cl-who small, .cl-when small, .cl-agent small, .cl-sub { color: var(--text-muted); font-size: var(--fs-sm); }
.cl-who small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cl-sub { display: block; }
.cl-agent { grid-area: agent; display: none; }
.cl-outcome { grid-area: outcome; }
.cl-when { grid-area: when; display: grid; justify-items: end; font-size: var(--fs-sm); white-space: nowrap; font-variant-numeric: tabular-nums; }
.cl-actions { flex: none; display: flex; gap: 4px; }
.cl-icon { flex: none; width: 36px; height: 36px; min-width: 0; padding: 0; display: grid; place-items: center; }
@media (max-width: 479px) { .cl-actions .cl-icon:not(.y) { display: none; } .cl-when { font-size: var(--fs-xs); } }
/* Wide screens: one line per call, in columns. */
@media (min-width: 900px) {
  .cl-main { grid-template-columns: auto minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) 130px; grid-template-areas: 'av who agent outcome when'; }
  .cl-agent { display: grid; font-size: var(--fs-md); }
  .cl-actions { width: 76px; justify-content: flex-end; }
}
.cl-card { display: flex; align-items: center; gap: var(--sp-3); }
.cl-card .cl-who b { font-size: var(--fs-lg); }
.cl-quick { display: flex; flex-wrap: wrap; gap: 6px; margin: var(--sp-3) 0 var(--sp-2); }
.cl-history { width: 100%; text-align: left; }
.cl-pager { display: flex; justify-content: center; align-items: center; gap: var(--sp-3); margin-top: var(--sp-3); font-size: var(--fs-sm); color: var(--text-muted); }
</style>
