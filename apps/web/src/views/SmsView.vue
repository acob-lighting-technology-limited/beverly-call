<script setup lang="ts">
/** Bulk SMS: choose who, write the message, check the count and cost, send, and see what reached whom. */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { smsParts, SMS_MARKETING_HOURS, SMS_MAX_LENGTH, type ContactGroups, type SmsAudience, type SmsCampaign, type SmsCampaignDetail, type SmsPreview } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'
import PageHeader from '@/components/PageHeader.vue'
import EmptyState from '@/components/EmptyState.vue'
import { api } from '@/lib/api'
import { shortDate } from '@/lib/format'
import { maskPhone } from '@/lib/mask'
import { downloadCsv } from '@/lib/people'
import { useSettings } from '@/stores/settings'
import { useToast } from '@/stores/toast'

const settings = useSettings()
const toast = useToast()
const show = (p: string): string => (settings.p.mask ? maskPhone(p) : p)
const said = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)

const groups = ref<ContactGroups | null>(null)
const campaigns = ref<SmsCampaign[]>([])
const loadError = ref('')
async function loadCampaigns(): Promise<void> { try { campaigns.value = await api<SmsCampaign[]>('/sms/campaigns'); loadError.value = '' } catch (e) { loadError.value = said(e, 'Could not load the messages.') } }
onMounted(async () => {
  void loadCampaigns()
  try { groups.value = await api<ContactGroups>('/contacts/groups') } catch { groups.value = null }
})

/* ---- who ---- */
const kind = ref<SmsAudience['kind']>('marketing')
const categories = ref<string[]>([])
const contactStations = ref<string[]>([])
const stations = ref<string[]>([])
const typed = ref('')
const numbers = computed(() => typed.value.split(/[\n,;]+/).map((n) => n.trim()).filter((n) => n.replace(/\D/g, '').length >= 7))
const audience = computed<SmsAudience>(() => ({ kind: kind.value, categories: categories.value, contactStations: contactStations.value, stations: stations.value, numbers: numbers.value.slice(0, 2000) }))
const chosen = computed(() => !!(categories.value.length || contactStations.value.length || stations.value.length || numbers.value.length))
const toggle = (list: string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])
const savedStations = computed(() => Object.entries(groups.value?.stations ?? {}).sort(([a], [b]) => a.localeCompare(b)))

const preview = ref<SmsPreview | null>(null)
const previewError = ref('')
let waiting = 0, asked = 0
watch(audience, () => {
  preview.value = null; previewError.value = ''
  clearTimeout(waiting)
  if (!chosen.value) return
  const mine = ++asked
  waiting = window.setTimeout(async () => {
    try { const p = await api<SmsPreview>('/sms/preview', { method: 'POST', body: JSON.stringify(audience.value) }); if (mine === asked) preview.value = p }
    catch (e) { if (mine === asked) previewError.value = said(e, 'Could not count the recipients.') }
  }, 400)
})

/* ---- what ---- */
const title = ref('')
const message = ref('')
const parts = computed(() => smsParts(message.value))
const example = computed(() => message.value.replace(/\{name\}/gi, preview.value?.sample[0]?.name?.split(' ')[0] || 'Customer'))
const canSend = computed(() => !!(preview.value?.ready && preview.value.open && preview.value.recipients && preview.value.recipients <= preview.value.limit && title.value.trim() && message.value.trim()))

/* ---- send ---- */
const confirming = ref(false)
const sending = ref<SmsCampaign | null>(null)
const starting = ref(false)
let leaving = false
onBeforeUnmount(() => { leaving = true; clearTimeout(waiting) })

async function create(): Promise<void> {
  if (!preview.value || starting.value) return
  starting.value = true
  try {
    const c = await api<SmsCampaign>('/sms/campaigns', { method: 'POST', body: JSON.stringify({ title: title.value, message: message.value, audience: audience.value, expected: preview.value.recipients }) })
    confirming.value = false; title.value = ''; message.value = ''; categories.value = []; contactStations.value = []; stations.value = []; typed.value = ''
    void run(c)
  } catch (e) { toast.show(said(e, 'Could not send the message')); confirming.value = false }
  finally { starting.value = false }
}

/** Sends batch after batch while this screen is open. Leaving only pauses it; Resume carries on where it stopped. */
async function run(c: SmsCampaign): Promise<void> {
  if (sending.value) return
  sending.value = c
  try {
    while (!leaving && sending.value && sending.value.status === 'sending' && sending.value.queued > 0) {
      const next: SmsCampaign = await api<SmsCampaign>(`/sms/campaigns/${c.id}/send`, { method: 'POST' })
      if (sending.value) sending.value = next
    }
    if (sending.value?.status === 'done') toast.show(`Sent ${sending.value.sent} of ${sending.value.total}`)
  } catch (e) { toast.show(said(e, 'Sending paused. Press Resume to carry on.')) }
  finally { sending.value = null; await loadCampaigns() }
}

const open = ref<SmsCampaignDetail | null>(null)
async function view(id: string): Promise<void> { try { open.value = await api<SmsCampaignDetail>(`/sms/campaigns/${id}`) } catch (e) { toast.show(said(e, 'Could not open this message')) } }
async function cancel(id: string): Promise<void> {
  try { await api(`/sms/campaigns/${id}/cancel`, { method: 'POST' }); if (sending.value?.id === id) sending.value = null; open.value = null; toast.show('Stopped. Texts already sent cannot be recalled.'); await loadCampaigns() }
  catch (e) { toast.show(said(e, 'Could not stop it')) }
}
async function retry(id: string): Promise<void> {
  try { const c = await api<SmsCampaign>(`/sms/campaigns/${id}/retry`, { method: 'POST' }); open.value = null; void run(c) }
  catch (e) { toast.show(said(e, 'Could not try again')) }
}
function exportOne(c: SmsCampaignDetail): void {
  downloadCsv('sms-report', ['Name', 'Phone', 'Status', 'Reason'], c.recipients.map((r) => [r.name, show(r.phone), r.status, r.error]))
}
const WORDS: Record<string, string> = { queued: 'Waiting', sending: 'Unconfirmed', sent: 'Sent', failed: 'Failed', skipped: 'Left out', cancelled: 'Stopped' }
const TONE: Record<string, string> = { sent: 'ok', failed: 'bad', queued: 'vi', sending: 'ye', skipped: 'ye', cancelled: 'ye' }
</script>

<template>
  <section>
    <PageHeader title="Bulk SMS" />
    <div class="bento">
      <div class="c s7 w2">
        <div class="hd"><Icon name="users" /><b>1. Who gets it</b></div>
        <p class="sm-label">Type of message</p>
        <div class="sm-chips">
          <button :class="{ on: kind === 'marketing' }" :aria-pressed="kind === 'marketing'" @click="kind = 'marketing'">Marketing</button>
          <button :class="{ on: kind === 'service' }" :aria-pressed="kind === 'service'" @click="kind = 'service'">Service notice</button>
        </div>
        <p class="sm-label">{{ kind === 'marketing' ? `Offers and promotions. Only contacts who agreed get it, between ${SMS_MARKETING_HOURS.from}:00 and ${SMS_MARKETING_HOURS.to}:00.` : 'Outages, payments, safety and account news. Not for selling anything.' }}</p>
        <template v-if="groups">
          <p class="sm-label">Contact categories</p>
          <div class="sm-chips">
            <button v-for="c in groups.categories" :key="c.id" :class="{ on: categories.includes(c.id) }" :aria-pressed="categories.includes(c.id)" :disabled="!c.contacts" @click="categories = toggle(categories, c.id)"><span translate="no">{{ c.label }}</span><b>{{ c.contacts }}</b></button>
          </div>
          <template v-if="savedStations.length">
            <p class="sm-label">Contacts by station</p>
            <div class="sm-chips"><button v-for="[s, n] in savedStations" :key="s" :class="{ on: contactStations.includes(s) }" :aria-pressed="contactStations.includes(s)" @click="contactStations = toggle(contactStations, s)"><span translate="no">{{ s }}</span><b>{{ n }}</b></button></div>
          </template>
          <template v-if="groups.allStations.length">
            <p class="sm-label">All Beverly mini grid customers at a station</p>
            <div class="sm-chips sm-scroll"><button v-for="s in groups.allStations" :key="s" :class="{ on: stations.includes(s) }" :aria-pressed="stations.includes(s)" @click="stations = toggle(stations, s)"><span translate="no">{{ s }}</span></button></div>
          </template>
        </template>
        <label class="fl">Other numbers<textarea v-model="typed" rows="2" placeholder="One per line, or separated by commas"></textarea></label>

        <div class="hd sm-step"><Icon name="mail" /><b>2. Message</b></div>
        <label class="fl">Title (only your team sees this)<input v-model="title" maxlength="80" placeholder="Planned outage, Saturday" /></label>
        <label class="fl">Text<textarea v-model="message" rows="4" :maxlength="SMS_MAX_LENGTH" placeholder="Dear {name}, …"></textarea></label>
        <div class="sm-count"><button type="button" @click="message += '{name}'">Insert first name</button><span>{{ message.length }}/{{ SMS_MAX_LENGTH }} · {{ parts }} SMS each</span></div>
        <div v-if="message" class="sm-bubble" translate="no">{{ example }}</div>

        <div class="sm-summary" role="status">
          <template v-if="previewError"><span class="sm-bad">{{ previewError }}</span></template>
          <template v-else-if="!chosen">Choose who gets it.</template>
          <template v-else-if="!preview">Counting…</template>
          <template v-else>
            <b>{{ preview.recipients }} {{ preview.recipients === 1 ? 'person' : 'people' }}</b> · {{ preview.recipients * parts }} SMS in total
            <small v-if="preview.optedOut || preview.duplicates || preview.invalid || preview.noConsent">Left out: <template v-if="preview.noConsent">{{ preview.noConsent }} not agreed to marketing, </template>{{ preview.optedOut }} opted out, {{ preview.duplicates }} repeated, {{ preview.invalid }} not a Nigerian mobile number.</small>
            <small v-if="preview.recipients > preview.limit" class="sm-bad">At most {{ preview.limit }} at a time. Choose fewer groups.</small>
            <small v-if="!preview.open" class="sm-bad">Marketing texts can only go out between 8am and 8pm.</small>
            <small v-if="!preview.ready" class="sm-bad">SMS is not set up on the phone service yet.</small>
          </template>
        </div>
        <div class="btns"><button class="y sm-send" :disabled="!canSend || !!sending" @click="confirming = true"><Icon name="send" />Review and send</button></div>
      </div>

      <div class="c s5 w2">
        <div class="hd"><Icon name="clock" /><b>Sent messages</b></div>
        <div v-if="sending" class="sm-progress" role="status">
          <b translate="no">{{ sending.title }}</b>
          <progress :max="sending.total" :value="sending.total - sending.queued"></progress>
          <span>{{ sending.total - sending.queued }} of {{ sending.total }}. Keep this screen open.</span>
          <button @click="cancel(sending.id)">Stop</button>
        </div>
        <p v-if="loadError" role="alert" class="sm-bad">{{ loadError }}</p>
        <ul v-if="campaigns.length" class="sm-list">
          <li v-for="c in campaigns" :key="c.id">
            <button class="sm-item" @click="view(c.id)">
              <span><b translate="no">{{ c.title }}</b><small>{{ shortDate(c.createdAt) }} · <span translate="no">{{ c.by }}</span></small></span>
              <span class="sm-nums"><span class="pill" :class="c.failed ? 'bad' : c.status === 'done' ? 'ok' : 'ye'">{{ c.status === 'cancelled' ? 'Stopped' : c.queued ? 'Not finished' : c.failed ? `${c.failed} failed` : 'Sent' }}</span><small>{{ c.sent }} of {{ c.total }}</small></span>
            </button>
            <button v-if="c.status === 'sending' && c.queued && sending?.id !== c.id" class="y" :disabled="!!sending" @click="run(c)">Resume</button>
          </li>
        </ul>
        <EmptyState v-else-if="!loadError" compact icon="mail" title="Nothing sent yet" hint="Messages you send appear here with who received them." />
      </div>
    </div>

    <Modal :open="confirming" title="Send this message?" @close="confirming = false">
      <div class="row"><span>Type</span><b>{{ kind === 'marketing' ? 'Marketing' : 'Service notice' }}</b></div>
      <div class="row"><span>Recipients</span><b>{{ preview?.recipients }}</b></div>
      <div class="row"><span>SMS to be charged</span><b>{{ (preview?.recipients ?? 0) * parts }}</b></div>
      <div v-if="preview?.sample.length" class="row"><span>Including</span><span translate="no">{{ preview.sample.slice(0, 3).map((p) => p.name || show(p.phone)).join(', ') }}</span></div>
      <div class="sm-bubble" translate="no">{{ example }}</div>
      <p class="sm-label">Sent texts cannot be recalled.</p>
      <template #footer><button @click="confirming = false">Cancel</button><button class="y" :disabled="starting" @click="create">Send to {{ preview?.recipients }}</button></template>
    </Modal>

    <Modal :open="!!open" :title="open?.title ?? 'Message'" wide @close="open = null">
      <template v-if="open">
        <div class="sm-bubble" translate="no">{{ open.body }}</div>
        <div class="row"><span>Sent by</span><span translate="no">{{ open.by }} · {{ shortDate(open.createdAt) }}</span></div>
        <div class="row"><span>Delivered to the network</span><span>{{ open.sent }} of {{ open.total }}</span></div>
        <div v-if="open.failed" class="row"><span>Failed</span><span>{{ open.failed }}</span></div>
        <h3>Recipients</h3>
        <div v-for="r in open.recipients" :key="r.phone" class="row">
          <span translate="no">{{ r.name || show(r.phone) }}<small class="sm-sub"><template v-if="r.name">{{ show(r.phone) }}</template><template v-if="r.error"> · {{ r.error }}</template></small></span>
          <span class="pill" :class="TONE[r.status]">{{ WORDS[r.status] ?? r.status }}</span>
        </div>
      </template>
      <template #footer>
        <button v-if="open" @click="exportOne(open)">Export</button>
        <button v-if="open?.status === 'sending'" @click="cancel(open.id)">Stop</button>
        <button v-if="open?.failed" :disabled="!!sending" @click="retry(open.id)">Retry failed</button>
        <button class="y" @click="open = null">Close</button>
      </template>
    </Modal>
  </section>
</template>

<style scoped>
.sm-label { margin: var(--sp-3) 0 6px; font-size: var(--fs-xs); color: var(--text-muted); }
.sm-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.sm-scroll { max-height: 132px; overflow-y: auto; }
.sm-chips button { display: inline-flex; align-items: center; gap: 6px; height: auto; min-height: 32px; padding: 5px 12px; font-size: var(--fs-sm); background: var(--surface-muted); color: var(--text); }
.sm-chips button.on { background: var(--accent); color: var(--on-accent-text); }
.sm-chips b { font-weight: var(--fw-regular); font-size: var(--fs-xs); opacity: .7; }
.sm-step { margin-top: var(--sp-4); }
.sm-count { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); margin-top: 6px; font-size: var(--fs-sm); color: var(--text-muted); }
.sm-count button { height: 28px; font-size: var(--fs-xs); }
.sm-bubble { margin: var(--sp-3) 0; max-width: 340px; padding: var(--sp-2) var(--sp-3); border-radius: 18px 18px 18px 6px; background: color-mix(in srgb, var(--accent) 18%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; }
.sm-summary { margin-top: var(--sp-3); padding: var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-md); }
.sm-summary b { font-weight: var(--fw-medium); }
.sm-summary small, .sm-sub { display: block; color: var(--text-muted); font-size: var(--fs-sm); }
.sm-summary small.sm-bad, .sm-bad { color: var(--danger-fg); }
.sm-send { display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-2); }
.sm-progress { display: grid; gap: 6px; padding: var(--sp-3); margin-bottom: var(--sp-3); border: 1px solid var(--accent); border-radius: var(--r-md); font-size: var(--fs-sm); }
.sm-progress progress { width: 100%; accent-color: var(--accent); }
.sm-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.sm-list li { display: flex; align-items: center; gap: var(--sp-2); border: 1px solid var(--border); border-radius: var(--r-md); padding: 4px; }
.sm-item { flex: 1; min-width: 0; text-align: left; display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); height: auto; padding: var(--sp-2); background: none; color: inherit; text-align: left; border-radius: var(--r-sm); }
.sm-item > span { display: grid; gap: 2px; min-width: 0; }
.sm-item b { font-weight: var(--fw-medium); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sm-item small { color: var(--text-muted); font-size: var(--fs-sm); }
.sm-nums { justify-items: end; flex: none; }
</style>
