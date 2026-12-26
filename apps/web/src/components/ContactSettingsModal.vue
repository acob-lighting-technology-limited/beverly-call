<script setup lang="ts">
/** Contact settings: the categories a contact can be saved under, and bringing contacts in and out as a spreadsheet. */
import { computed, ref, watch } from 'vue'
import { categoryLabelList } from '@/lib/categories'
import type { ContactCategory, ContactGroups, ContactImportResult, ContactPage } from '@beverly-call/shared'
import Modal from '@/components/Modal.vue'
import Icon from '@/components/Icon.vue'
import { api } from '@/lib/api'
import { downloadCsv, parseCsv, rowsToContacts } from '@/lib/people'
import { useSession } from '@/stores/session'
import { useToast } from '@/stores/toast'

const props = defineProps<{ open: boolean; groups: ContactGroups | null }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const session = useSession()
const toast = useToast()
const lead = computed(() => session.role !== 'agent')
const tab = ref<'categories' | 'data'>('categories')
const categories = computed(() => props.groups?.categories ?? [])

const adding = ref({ label: '', byStation: false })
const editing = ref<{ id: string; label: string; byStation: boolean } | null>(null)
const removing = ref<string | null>(null)
watch(() => props.open, (on) => { if (on) { tab.value = 'categories'; editing.value = null; removing.value = null; result.value = '' } })

const failed = (e: unknown, fallback: string): void => toast.show(e instanceof Error && e.message ? e.message : fallback)
async function add(): Promise<void> {
  if (!adding.value.label.trim()) return
  try { await api('/contacts/categories', { method: 'POST', body: JSON.stringify(adding.value) }); adding.value = { label: '', byStation: false }; toast.show('Category added'); emit('changed') }
  catch (e) { failed(e, 'Could not add the category') }
}
async function saveEdit(): Promise<void> {
  const c = editing.value
  if (!c?.label.trim()) return
  try { await api(`/contacts/categories/${c.id}`, { method: 'PUT', body: JSON.stringify({ label: c.label, byStation: c.byStation }) }); editing.value = null; emit('changed') }
  catch (e) { failed(e, 'Could not save the category') }
}
async function remove(c: ContactCategory): Promise<void> {
  try { await api(`/contacts/categories/${c.id}`, { method: 'DELETE' }); removing.value = null; toast.show('Category deleted'); emit('changed') }
  catch (e) { failed(e, 'Could not delete the category') }
}

/* ---- spreadsheet ---- */
const busy = ref(false)
const result = ref('')
const HEAD = ['Name', 'Phone', 'Organisation', 'Categories', 'Station', 'Note', 'Marketing consent']
async function exportAll(): Promise<void> {
  busy.value = true
  try {
    const rows: unknown[][] = []
    for (let offset = 0; ; offset += 500) {
      const page = await api<ContactPage>(`/contacts?limit=500&offset=${offset}`)
      rows.push(...page.contacts.map((c) => [c.name, c.phone, c.organisation, categoryLabelList(c.categories, categories.value).join('; '), c.stationId, c.note, c.smsMarketingOptIn ? 'yes' : '']))
      if (offset + page.contacts.length >= page.total || !page.contacts.length) break
    }
    downloadCsv('contacts', HEAD, rows)
  } catch (e) { failed(e, 'Could not export the contacts') }
  finally { busy.value = false }
}
const template = (): void => downloadCsv('contacts-template', HEAD, [['Ada Obi', '08030000000', 'Example Ltd', categories.value.slice(0, 2).map((c) => c.label).join('; '), '', '', '']])

async function importFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  result.value = ''
  if (file.size > 2_000_000) { result.value = 'That file is too large. Split it into files under 2 MB.'; return }
  const contacts = rowsToContacts(parseCsv(await file.text()), categories.value)
  if (!contacts) { result.value = 'The first row needs a "Name" column and a "Phone" column.'; return }
  if (!contacts.length) { result.value = 'There are no rows under the headings.'; return }
  busy.value = true
  const total = { added: 0, existing: 0, invalid: 0 }
  try {
    for (let i = 0; i < contacts.length; i += 200) {
      const r = await api<ContactImportResult>('/contacts/import', { method: 'POST', body: JSON.stringify({ contacts: contacts.slice(i, i + 200) }) })
      total.added += r.added; total.existing += r.existing; total.invalid += r.invalid
      result.value = `Importing… ${Math.min(i + 200, contacts.length)} of ${contacts.length}`
    }
    result.value = `${total.added} added. ${total.existing} already saved, left unchanged. ${total.invalid} skipped without a valid name and number.`
  } catch (err) { result.value = `Stopped after adding ${total.added}. ${err instanceof Error ? err.message : ''}` }
  finally { busy.value = false; emit('changed') }
}
</script>

<template>
  <Modal :open="open" title="Contact settings" wide @close="emit('close')">
    <div class="ss" role="tablist">
      <button role="tab" :aria-selected="tab === 'categories'" :class="{ on: tab === 'categories' }" @click="tab = 'categories'">Categories</button>
      <button role="tab" :aria-selected="tab === 'data'" :class="{ on: tab === 'data' }" @click="tab = 'data'">Import and export</button>
    </div>

    <template v-if="tab === 'categories'">
      <p v-if="!lead" class="cs-hint">Supervisors and admins can change these.</p>
      <form v-if="lead" class="cs-add" @submit.prevent="add">
        <input v-model="adding.label" maxlength="60" aria-label="New category name" placeholder="New category name" />
        <label class="cs-check"><input v-model="adding.byStation" type="checkbox" />Split by station</label>
        <button class="y" type="submit" :disabled="!adding.label.trim()"><Icon name="plus" />Add</button>
      </form>
      <ul class="cs-list">
        <li v-for="c in categories" :key="c.id">
          <template v-if="editing?.id === c.id">
            <form class="cs-add cs-edit" @submit.prevent="saveEdit">
              <input v-model="editing.label" maxlength="60" :aria-label="`Name of ${c.label}`" />
              <label class="cs-check"><input v-model="editing.byStation" type="checkbox" />Split by station</label>
              <button class="y" type="submit" :disabled="!editing.label.trim()">Save</button>
              <button type="button" @click="editing = null">Cancel</button>
            </form>
          </template>
          <template v-else-if="removing === c.id">
            <span class="cs-name">Delete “{{ c.label }}”?<small>{{ c.contacts }} contact{{ c.contacts === 1 ? '' : 's' }} will lose this category. The contacts stay.</small></span>
            <button class="cs-del" @click="remove(c)">Delete</button><button @click="removing = null">Keep</button>
          </template>
          <template v-else>
            <span class="cs-tile"><Icon :name="c.byStation ? 'bolt' : 'users'" /></span>
            <span class="cs-name" translate="no">{{ c.label }}<small>{{ c.contacts }} contact{{ c.contacts === 1 ? '' : 's' }}<template v-if="c.byStation"> · split by station</template></small></span>
            <span v-if="lead" class="acs">
              <button :aria-label="`Edit ${c.label}`" title="Edit" @click="editing = { id: c.id, label: c.label, byStation: c.byStation }; removing = null"><Icon name="pencil" /></button>
              <button :aria-label="`Delete ${c.label}`" title="Delete" @click="removing = c.id; editing = null"><Icon name="x" /></button>
            </span>
          </template>
        </li>
      </ul>
      <p v-if="!categories.length" class="cs-hint">No categories yet.</p>
    </template>

    <template v-else>
      <ul class="cs-list">
        <li><span class="cs-tile"><Icon name="dl" /></span><span class="cs-name">Export contacts<small>Every contact as a spreadsheet (CSV).</small></span><button :disabled="busy" @click="exportAll">Export</button></li>
        <li v-if="lead"><span class="cs-tile"><Icon name="plus" /></span><span class="cs-name">Import contacts<small>A CSV with Name and Phone columns. Organisation, Categories, Station and Note are optional.</small></span>
          <label class="cs-file" :class="{ off: busy }">Choose file<input type="file" accept=".csv,text/csv" :disabled="busy" @change="importFile" /></label></li>
        <li v-if="lead"><span class="cs-tile"><Icon name="note" /></span><span class="cs-name">Template<small>An example sheet with the right headings.</small></span><button @click="template">Download</button></li>
      </ul>
      <p v-if="result" class="cs-hint" role="status">{{ result }}</p>
    </template>
    <template #footer><button class="y" @click="emit('close')">Done</button></template>
  </Modal>
</template>

<style scoped>
.cs-add { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; margin: var(--sp-2) 0; }
.cs-add > input { flex: 1 1 180px; }
.cs-add button { display: inline-flex; align-items: center; gap: 4px; }
.cs-edit { flex: 1; margin: 0; }
.cs-check { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-sm); color: var(--text-muted); white-space: nowrap; }
.cs-check input { width: auto; }
.cs-list { list-style: none; margin: var(--sp-2) 0 0; padding: 0; display: grid; gap: 6px; }
.cs-list li { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-md); }
.cs-tile { flex: none; width: 34px; height: 34px; display: grid; place-items: center; border-radius: 12px; background: color-mix(in srgb, var(--accent) 16%, transparent); }
.cs-name { flex: 1; min-width: 0; }
.cs-name small { display: block; color: var(--text-muted); font-size: var(--fs-sm); }
.cs-del { background: var(--danger-bg); color: var(--danger-fg); }
.cs-hint { color: var(--text-muted); font-size: var(--fs-sm); }
.cs-file { flex: none; position: relative; display: inline-flex; align-items: center; height: 34px; padding: 0 14px; border-radius: var(--r-pill); background: var(--accent); color: var(--on-accent-text); cursor: pointer; font-size: var(--fs-sm); }
.cs-file.off { opacity: .5; }
.cs-file input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.cs-file:focus-within { outline: var(--focus-ring); }
</style>
