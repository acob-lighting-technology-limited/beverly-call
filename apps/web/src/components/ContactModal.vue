<script setup lang="ts">
/** Add or edit a saved contact. Used by the contact book, the call screen and the call log. */
import { computed, ref, watch } from 'vue'
import type { Contact, ContactGroups } from '@beverly-call/shared'
import Modal from '@/components/Modal.vue'
import Icon from '@/components/Icon.vue'
import { api } from '@/lib/api'
import { useToast } from '@/stores/toast'

const props = defineProps<{ open: boolean; contact?: Contact | null; phone?: string; name?: string }>()
const emit = defineEmits<{ close: []; saved: [Contact] }>()
const toast = useToast()

const blank = () => ({ name: '', phone: '', organisation: '', note: '', categories: [] as string[], stationId: '', smsOptOut: false, smsMarketingOptIn: false })
const form = ref(blank())
/** The saved contact being changed. A new number that turns out to be saved already becomes an edit of it. */
const editing = ref<Contact | null>(null)
const found = ref(false)
const groups = ref<ContactGroups | null>(null)
const saving = ref(false)
const byStation = computed(() => (groups.value?.categories ?? []).some((c) => c.byStation && form.value.categories.includes(c.id)))

function fill(c: Contact): void {
  editing.value = c
  form.value = { name: c.name, phone: c.phone, organisation: c.organisation ?? '', note: c.note ?? '', categories: [...c.categories], stationId: c.stationId ?? '', smsOptOut: c.smsOptOut, smsMarketingOptIn: c.smsMarketingOptIn }
}

watch(() => props.open, async (on) => {
  if (!on) return
  editing.value = null; found.value = false
  if (props.contact) fill(props.contact)
  else form.value = { ...blank(), name: props.name ?? '', phone: props.phone ?? '' }
  void api<ContactGroups>('/contacts/groups').then((g) => { groups.value = g }).catch(() => { groups.value = null })
  if (!props.contact && props.phone) await check()
}, { immediate: true })

/** Tell the person the number is already in the book before they overwrite it. */
async function check(): Promise<void> {
  if (props.contact || editing.value || form.value.phone.replace(/\D/g, '').length < 7) return
  const asked = form.value.phone
  try {
    const r = await api<{ contact: Contact | null }>(`/contacts/lookup?phone=${encodeURIComponent(asked)}`)
    if (r?.contact && form.value.phone === asked) { fill(r.contact); found.value = true }
  } catch { /* saving still works */ }
}

function toggle(id: string): void {
  const at = form.value.categories.indexOf(id)
  if (at < 0) form.value.categories.push(id)
  else form.value.categories.splice(at, 1)
}

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  const body = JSON.stringify({ ...form.value, stationId: byStation.value ? form.value.stationId || null : null })
  try {
    const c = editing.value
      ? await api<Contact>(`/contacts/${editing.value.id}`, { method: 'PUT', body })
      : await api<Contact>('/contacts', { method: 'POST', body })
    toast.show('Contact saved'); emit('saved', c); emit('close')
  } catch (e) { toast.show(e instanceof Error && e.message ? e.message : 'Could not save the contact') }
  finally { saving.value = false }
}
</script>

<template>
  <Modal :open="open" :title="editing ? 'Edit contact' : 'New contact'" @close="emit('close')">
    <p v-if="found" class="cm-note" role="status"><Icon name="user" />This number is already saved. Saving updates it.</p>
    <div class="cm-grid">
      <label class="fl">Name<input v-model="form.name" maxlength="80" autocomplete="off" data-autofocus /></label>
      <label class="fl">Phone number<input v-model="form.phone" type="tel" maxlength="20" autocomplete="off" @change="check" /></label>
    </div>
    <label class="fl">Organisation<input v-model="form.organisation" maxlength="80" autocomplete="off" /></label>

    <fieldset v-if="groups?.categories.length" class="cm-cats">
      <legend>Categories <small>choose any that apply</small></legend>
      <button v-for="c in groups.categories" :key="c.id" type="button" :class="{ on: form.categories.includes(c.id) }" :aria-pressed="form.categories.includes(c.id)" @click="toggle(c.id)">
        <Icon v-if="form.categories.includes(c.id)" name="check" />{{ c.label }}
      </button>
    </fieldset>
    <label v-if="byStation" class="fl">Station
      <select v-model="form.stationId"><option value="">Not set</option><option v-for="s in groups?.allStations ?? []" :key="s" :value="s">{{ s }}</option></select>
    </label>

    <label class="fl">Note<textarea v-model="form.note" rows="2" maxlength="500"></textarea></label>
    <label class="sw"><span>They agreed to receive marketing texts</span><input v-model="form.smsMarketingOptIn" type="checkbox" /></label>
    <label class="sw"><span>Do not send bulk SMS to this contact</span><input v-model="form.smsOptOut" type="checkbox" /></label>
    <template #footer><button @click="emit('close')">Cancel</button><button class="y" :disabled="saving || !form.name.trim() || !form.phone.trim()" @click="save">Save</button></template>
  </Modal>
</template>

<style scoped>
.cm-grid { display: grid; gap: 0 var(--sp-3); }
@media (min-width: 560px) { .cm-grid { grid-template-columns: 1fr 1fr; } }
.cm-note { display: flex; align-items: center; gap: var(--sp-2); margin: 0 0 var(--sp-1); padding: var(--sp-2) var(--sp-3); border-radius: var(--r-md); background: var(--warn-bg); color: var(--warn-fg); font-size: var(--fs-sm); }
.cm-cats { display: flex; flex-wrap: wrap; gap: 6px; margin: var(--sp-3) 0 0; padding: 0; border: 0; }
.cm-cats legend { padding: 0; margin-bottom: 6px; font-size: var(--fs-xs); color: var(--text-muted); }
.cm-cats button { display: inline-flex; align-items: center; gap: 4px; height: auto; min-height: 30px; padding: 5px 12px; font-size: var(--fs-sm); background: var(--surface-muted); color: var(--text); }
.cm-cats button.on { background: var(--accent); color: var(--on-accent-text); }
.cm-cats :deep(.i) { width: 13px; height: 13px; }
</style>
