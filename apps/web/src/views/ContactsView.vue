<script setup lang="ts">
/** The company contact book, filed by ACOB service and mini grid station. Open a contact to see every call with them. */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { CallLogPage, Contact, ContactGroups, ContactPage } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'
import PageHeader from '@/components/PageHeader.vue'
import EmptyState from '@/components/EmptyState.vue'
import ContactModal from '@/components/ContactModal.vue'
import ContactSettingsModal from '@/components/ContactSettingsModal.vue'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { categoryLabelList } from '@/lib/categories'
import { initials } from '@/lib/people'
import { shortDate } from '@/lib/format'
import { maskPhone } from '@/lib/mask'
import { useSession } from '@/stores/session'
import { useSettings } from '@/stores/settings'
import { useOutgoingCall } from '@/lib/outgoing'
import { useToast } from '@/stores/toast'

const session = useSession()
const settings = useSettings()
const toast = useToast()
const route = useRoute()
const router = useRouter()
const lead = computed(() => session.role !== 'agent')
const show = (p: string): string => (settings.p.mask ? maskPhone(p) : p)

const PAGE = 60
const q = ref('')
const category = ref('')
const station = ref('')
const offset = ref(0)
const list = useResource(() => api<ContactPage>(`/contacts?q=${encodeURIComponent(q.value.trim())}&category=${category.value}&station=${encodeURIComponent(station.value)}&limit=${PAGE}&offset=${offset.value}`))
const rows = computed(() => list.data.value?.contacts ?? [])
const total = computed(() => list.data.value?.total ?? 0)
const filtered = computed(() => !!(q.value.trim() || category.value || station.value))

const groups = ref<ContactGroups | null>(null)
async function loadGroups(): Promise<void> { try { groups.value = await api<ContactGroups>('/contacts/groups') } catch { groups.value = null } }
onMounted(loadGroups)
const categories = computed(() => groups.value?.categories ?? [])
const stationFilter = computed(() => categories.value.find((c) => c.id === category.value)?.byStation ?? false)
const stations = computed(() => Object.entries(groups.value?.stations ?? {}).sort(([a], [b]) => a.localeCompare(b)))

let typing = 0
const again = (): void => { offset.value = 0; void list.reload() }
watch(q, () => { clearTimeout(typing); typing = window.setTimeout(again, 300) })
watch(category, () => { if (!stationFilter.value) station.value = ''; again() })
watch(station, again)
function page(step: number): void { offset.value = Math.max(0, offset.value + step * PAGE); void list.reload() }
async function refresh(): Promise<void> {
  await Promise.all([list.reload(), loadGroups()])
  if (category.value && category.value !== 'none' && !categories.value.some((c) => c.id === category.value)) category.value = ''
}

const outgoing = useOutgoingCall()
const number = ref('')
const call = (to: string): Promise<boolean> => outgoing.dialNumber(to)

/* ---- one contact and its calls ---- */
const open = ref<Contact | null>(null)
const history = ref<CallLogPage | null>(null)
async function view(c: Contact): Promise<void> {
  open.value = c; history.value = null
  try { const h = await api<CallLogPage>(`/calls/log?days=0&limit=20&number=${encodeURIComponent(c.phone)}`); if (open.value?.id === c.id) history.value = h }
  catch { toast.show('Could not load the call history') }
}
/* A link from the call log opens the contact it names. */
onMounted(async () => {
  const id = String(route.query.open ?? '')
  if (!id) return
  void router.replace({ query: {} })
  try { await view(await api<Contact>(`/contacts/${encodeURIComponent(id)}`)) } catch { toast.show('That contact is no longer saved') }
})

const editing = ref<{ contact: Contact | null } | null>(null)
function edit(c: Contact | null): void { open.value = null; editing.value = { contact: c } }
const deleting = ref<Contact | null>(null)
async function remove(): Promise<void> {
  const c = deleting.value
  if (!c) return
  try { await api(`/contacts/${c.id}`, { method: 'DELETE' }); deleting.value = null; toast.show('Contact deleted'); await refresh() }
  catch { toast.show('Could not delete the contact') }
}
async function copy(t: string): Promise<void> { try { await navigator.clipboard.writeText(t); toast.show('Copied') } catch { toast.show('Copy is blocked in this browser') } }
const settingsOpen = ref(false)
</script>

<template>
  <section>
    <PageHeader title="Contacts">
      <template #actions>
        <button class="cx-set" aria-label="Contact settings" title="Contact settings" @click="settingsOpen = true"><Icon name="sliders" /></button>
        <button class="y cx-new" @click="edit(null)"><Icon name="plus" />New contact</button>
      </template>
    </PageHeader>
    <div class="bento">
      <div class="c s12 w2">
        <div class="cx-bar">
          <label class="cx-search"><Icon name="x-srch" /><input v-model="q" type="search" aria-label="Search contacts" placeholder="Search name, organisation or number" /></label>
          <form v-if="session.takesCalls" class="cx-dial" @submit.prevent="call(number)">
            <input v-model="number" type="tel" aria-label="Number to call" placeholder="Dial a number" maxlength="20" />
            <button class="y" type="submit" :disabled="!number.trim()" aria-label="Call this number"><Icon name="phone" /></button>
          </form>
        </div>
        <div v-if="groups" v-hover-scroll class="cx-chips" role="group" aria-label="Category">
          <button :class="{ on: !category }" :aria-pressed="!category" @click="category = ''">All<b>{{ groups.total }}</b></button>
          <button v-for="c in categories" :key="c.id" :class="{ on: category === c.id }" :aria-pressed="category === c.id" @click="category = c.id"><span translate="no">{{ c.label }}</span><b>{{ c.contacts }}</b></button>
          <button :class="{ on: category === 'none' }" :aria-pressed="category === 'none'" @click="category = 'none'">No category</button>
        </div>
        <label v-if="stationFilter" class="cx-station">Station
          <select v-model="station"><option value="">All stations</option><option v-for="[s, n] in stations" :key="s" :value="s">{{ s }} ({{ n }})</option></select>
        </label>

        <p v-if="list.error.value" role="alert" class="cx-error">{{ list.error.value }}</p>
        <ul v-if="rows.length" class="cx-list">
          <li v-for="c in rows" :key="c.id">
            <button class="cx-main" @click="view(c)">
              <span class="cx-av" aria-hidden="true">{{ initials(c.name) }}</span>
              <span class="cx-text">
                <b translate="no">{{ c.name }}</b>
                <small translate="no">{{ show(c.phone) }}<template v-if="c.organisation"> · {{ c.organisation }}</template></small>
                <span v-if="c.categories.length || c.smsOptOut || c.smsMarketingOptIn" class="cx-tags">
                  <i v-for="l in categoryLabelList(c.categories, categories)" :key="l" translate="no">{{ l }}</i>
                  <i v-if="c.stationId" class="st" translate="no">{{ c.stationId }}</i>
                  <i v-if="c.smsOptOut" class="off">No SMS</i>
          <i v-else-if="c.smsMarketingOptIn">Marketing OK</i>
                </span>
              </span>
            </button>
            <button v-if="session.takesCalls" class="cx-call" :aria-label="`Call ${c.name}`" title="Call" @click="call(c.phone)"><Icon name="phone" /></button>
          </li>
        </ul>
        <EmptyState v-else-if="list.data.value" icon="users" :title="filtered ? 'No contacts match' : 'No contacts yet'" :hint="filtered ? 'Try another name, number or category.' : 'Add one here, or save a caller from the call screen or call log.'" />
        <div v-if="total > PAGE" class="cx-pager"><button :disabled="!offset" @click="page(-1)">Previous</button><span>{{ offset + 1 }}–{{ offset + rows.length }} of {{ total }}</span><button :disabled="offset + PAGE >= total" @click="page(1)">Next</button></div>
      </div>
    </div>

    <Modal :open="!!open" :title="open?.name ?? 'Contact'" wide @close="open = null">
      <template v-if="open">
        <div class="cx-card">
          <span class="cx-av big" aria-hidden="true">{{ initials(open.name) }}</span>
          <div class="cx-text"><b translate="no">{{ open.name }}</b><small translate="no">{{ show(open.phone) }}</small><small v-if="open.organisation" translate="no">{{ open.organisation }}</small></div>
          <button aria-label="Copy number" title="Copy number" class="cx-copy" @click="copy(open.phone)"><Icon name="copy" /></button>
        </div>
        <div v-if="open.categories.length || open.stationId || open.smsOptOut || open.smsMarketingOptIn" class="cx-tags">
          <i v-for="l in categoryLabelList(open.categories, categories)" :key="l" translate="no">{{ l }}</i>
          <i v-if="open.stationId" class="st" translate="no">{{ open.stationId }}</i>
          <i v-if="open.smsOptOut" class="off">No SMS</i>
          <i v-else-if="open.smsMarketingOptIn">Marketing OK</i>
        </div>
        <p v-if="open.note" class="cx-notes" translate="no">{{ open.note }}</p>
        <h3>Calls<template v-if="history?.total"> ({{ history.total }})</template></h3>
        <div v-for="h in history?.rows ?? []" :key="h.id" class="row">
          <span>{{ h.direction === 'inbound' ? 'Incoming' : 'Outgoing' }} · {{ shortDate(h.startedAt) }}<small class="cx-sub">{{ h.agentName ?? 'No agent' }}</small></span>
          <span class="pill" :class="h.missed ? 'bad' : 'ok'">{{ h.outcome }}</span>
        </div>
        <p v-if="history && !history.rows.length" class="cx-sub">No calls with this number yet.</p>
        <p v-if="!history" class="cx-sub">Loading calls…</p>
      </template>
      <template #footer>
        <button v-if="open && lead" class="cx-del" @click="deleting = open; open = null">Delete</button>
        <button v-if="open" @click="edit(open)">Edit</button>
        <button v-if="open && session.takesCalls" class="y" @click="call(open.phone)">Call</button>
      </template>
    </Modal>

    <Modal :open="!!deleting" title="Delete contact" @close="deleting = null">
      <p>Delete <b translate="no">{{ deleting?.name }}</b> from the contact book? Their calls stay in the call log.</p>
      <template #footer><button @click="deleting = null">Cancel</button><button class="cx-del" @click="remove">Delete</button></template>
    </Modal>
    <ContactModal :open="!!editing" :contact="editing?.contact" @close="editing = null" @saved="refresh" />
    <ContactSettingsModal :open="settingsOpen" :groups="groups" @close="settingsOpen = false" @changed="refresh" />
  </section>
</template>

<style scoped>
.cx-set { width: 36px; height: 36px; min-width: 0; padding: 0; display: grid; place-items: center; margin-left: auto; }
.cx-new { display: inline-flex; align-items: center; gap: 5px; }
.cx-bar { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.cx-search { flex: 1 1 240px; display: flex; align-items: center; gap: var(--sp-2); height: 38px; padding: 0 14px; border-radius: var(--r-pill); background: var(--surface-muted); border: 1px solid var(--border); }
.cx-search input { flex: 1; min-width: 0; background: none; border: 0; outline: 0; color: inherit; font: inherit; height: 100%; padding: 0; }
.cx-dial { display: flex; gap: 6px; flex: 0 1 260px; }
.cx-dial input { min-width: 0; }
.cx-dial button { flex: none; width: 38px; min-width: 0; padding: 0; display: grid; place-items: center; }
@media (max-width: 639px) { .cx-dial { flex: 1 1 100%; } }
.cx-chips { display: flex; gap: 6px; overflow-x: auto; padding: var(--sp-3) 0 var(--sp-1); scrollbar-width: none; }
.cx-chips button { flex: none; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; font-size: var(--fs-sm); background: var(--surface-muted); color: var(--text); white-space: nowrap; }
.cx-chips button.on { background: var(--accent); color: var(--on-accent-text); }
.cx-chips b { font-weight: var(--fw-regular); font-size: var(--fs-xs); opacity: .7; }
.cx-station { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-2); font-size: var(--fs-sm); color: var(--text-muted); }
.cx-station select { width: auto; max-width: 70%; }
.cx-list { list-style: none; margin: var(--sp-3) 0 0; padding: 0; display: grid; gap: var(--sp-2); grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); }
.cx-list li { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3) var(--sp-2) var(--sp-2); border: 1px solid var(--border); border-radius: var(--r-lg); min-width: 0; }
.cx-list li:hover { background: color-mix(in srgb, var(--accent) 7%, transparent); }
.cx-main { flex: 1; min-width: 0; display: flex; justify-content: flex-start; align-items: center; gap: var(--sp-3); height: auto; padding: 4px; background: none; color: inherit; text-align: left; border-radius: var(--r-md); }
.cx-av { flex: none; width: 40px; height: 40px; display: grid; place-items: center; border-radius: 14px; background: color-mix(in srgb, var(--accent) 22%, transparent); font-size: var(--fs-md); }
.cx-av.big { width: 56px; height: 56px; border-radius: 18px; font-size: var(--fs-xl); }
.cx-text { flex: 1; min-width: 0; display: grid; gap: 1px; }
.cx-text b { font-weight: var(--fw-medium); font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cx-text small, .cx-sub { color: var(--text-muted); font-size: var(--fs-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cx-sub { display: block; white-space: normal; }
.cx-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 3px; }
.cx-tags i { font-style: normal; font-size: 10px; padding: 1px 8px; border-radius: var(--r-pill); background: var(--surface-muted); border: 1px solid var(--border); }
.cx-tags i.st { background: var(--info-bg); color: var(--info-fg); border-color: transparent; }
.cx-tags i.off { background: var(--warn-bg); color: var(--warn-fg); border-color: transparent; }
.cx-call { flex: none; width: 38px; height: 38px; min-width: 0; padding: 0; display: grid; place-items: center; background: var(--accent); color: var(--on-accent-text); }
.cx-card { display: flex; align-items: center; gap: var(--sp-3); margin-bottom: var(--sp-2); }
.cx-card .cx-text b { font-size: var(--fs-lg); }
.cx-copy { flex: none; width: 36px; height: 36px; min-width: 0; padding: 0; display: grid; place-items: center; }
.cx-notes { white-space: pre-wrap; }
.cx-del { background: var(--danger-bg); color: var(--danger-fg); }
.cx-error { color: var(--danger-fg); }
.cx-pager { display: flex; justify-content: center; align-items: center; gap: var(--sp-3); margin-top: var(--sp-3); font-size: var(--fs-sm); color: var(--text-muted); }
</style>
