<script setup lang="ts">
/** The company contact book: save anyone who calls, and call anyone from here. */
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { Contact, PlacedCall } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import PageHeader from '@/components/PageHeader.vue'
import EmptyState from '@/components/EmptyState.vue'
import ContactModal from '@/components/ContactModal.vue'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/stores/session'
import { useSoftphone } from '@/stores/softphone'
import { useToast } from '@/stores/toast'

const router = useRouter()
const session = useSession()
const phone = useSoftphone()
const toast = useToast()

const q = ref('')
const list = useResource(() => api<Contact[]>(`/contacts?q=${encodeURIComponent(q.value.trim())}`))
let typing = 0
watch(q, () => { clearTimeout(typing); typing = window.setTimeout(() => void list.reload(), 300) })

const editing = ref<Partial<Contact> | null>(null)
const number = ref('')
const rows = computed(() => list.data.value ?? [])

async function call(to: string): Promise<void> {
  try {
    const placed = await api<PlacedCall>('/calls/dial', { method: 'POST', body: JSON.stringify({ phone: to }) })
    if (!phone.call(placed.phone)) toast.show('The browser phone is not ready')
    void router.push('/call')
  } catch (e) { toast.show(e instanceof Error ? e.message : 'Could not start the call') }
}
async function remove(c: Contact): Promise<void> {
  if (!window.confirm(`Delete ${c.name} from the contact book?`)) return
  try { await api(`/contacts/${c.id}`, { method: 'DELETE' }); await list.reload() } catch { toast.show('Could not delete the contact') }
}
</script>

<template>
  <section>
    <PageHeader title="Contacts" />
    <div class="bento">
      <div class="c s12 w2">
        <form v-if="session.takesCalls" class="dtb" @submit.prevent="call(number)">
          <input v-model="number" type="tel" aria-label="Number to call" placeholder="Type a number to call" maxlength="20" />
          <button class="y" type="submit" :disabled="!number.trim()">Call</button>
        </form>
        <div class="dtb">
          <label class="sch"><Icon name="x-srch" /><input v-model="q" type="search" aria-label="Search contacts" placeholder="Search by name, organisation or number" /></label>
          <button @click="editing = {}">Add contact</button>
        </div>
        <p v-if="list.error.value" role="alert" style="color: var(--badt)">Could not load the contacts. If this is new, the database update may not be applied yet.</p>
        <div v-if="rows.length" class="scroll dv-table"><table class="rt"><thead><tr><th>Name</th><th>Phone</th><th>Organisation</th><th class="act">Actions</th></tr></thead>
          <tbody>
            <tr v-for="c in rows" :key="c.id">
              <td data-label="Name" translate="no">{{ c.name }}<small v-if="c.note" style="display: block; color: var(--mut)">{{ c.note }}</small></td>
              <td data-label="Phone" translate="no">{{ c.phone }}</td>
              <td data-label="Organisation" translate="no">{{ c.organisation ?? '—' }}</td>
              <td class="act"><div class="acs">
                <button v-if="session.takesCalls" :aria-label="`Call ${c.name}`" title="Call" @click="call(c.phone)"><Icon name="phone" /></button>
                <button :aria-label="`Edit ${c.name}`" title="Edit" @click="editing = c"><Icon name="note" /></button>
                <button v-if="session.role !== 'agent'" :aria-label="`Delete ${c.name}`" title="Delete" @click="remove(c)"><Icon name="x" /></button>
              </div></td>
            </tr>
          </tbody></table></div>
        <EmptyState v-else-if="list.data.value" icon="users" :title="q ? 'No contacts match' : 'No contacts yet'" hint="Add one here, or save a caller from the call screen or call log." />
      </div>
    </div>
    <ContactModal :open="!!editing" :name="editing?.name" :phone="editing?.phone" :organisation="editing?.organisation" :note="editing?.note" @close="editing = null" @saved="list.reload()" />
  </section>
</template>
