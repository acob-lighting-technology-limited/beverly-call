<script setup lang="ts">
/** Add or edit a saved contact. Used by the contact book, the call screen and the call log. */
import { ref, watch } from 'vue'
import Modal from '@/components/Modal.vue'
import { api } from '@/lib/api'
import { useToast } from '@/stores/toast'

const props = defineProps<{ open: boolean; phone?: string; name?: string; organisation?: string | null; note?: string | null }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const toast = useToast()
const form = ref({ name: '', phone: '', organisation: '', note: '' })
watch(() => props.open, (on) => { if (on) form.value = { name: props.name ?? '', phone: props.phone ?? '', organisation: props.organisation ?? '', note: props.note ?? '' } }, { immediate: true })

async function save(): Promise<void> {
  try {
    await api('/contacts', { method: 'POST', body: JSON.stringify(form.value) })
    toast.show('Contact saved'); emit('saved'); emit('close')
  } catch (e) { toast.show(e instanceof Error ? e.message : 'Could not save the contact') }
}
</script>

<template>
  <Modal :open="open" title="Save contact" @close="emit('close')">
    <label class="fl">Name<input v-model="form.name" maxlength="80" autocomplete="off" /></label>
    <label class="fl">Phone number<input v-model="form.phone" type="tel" maxlength="20" autocomplete="off" /></label>
    <label class="fl">Organisation<input v-model="form.organisation" maxlength="80" autocomplete="off" /></label>
    <label class="fl">Note<textarea v-model="form.note" rows="2" maxlength="500"></textarea></label>
    <template #footer><button @click="emit('close')">Cancel</button><button class="y" :disabled="!form.name.trim() || !form.phone.trim()" @click="save">Save</button></template>
  </Modal>
</template>
