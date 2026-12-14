<script setup lang="ts">
import { humanStatus, purchaseTone } from '@/lib/status'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { ActiveCall, CustomerDetail, PendingWrapUp, WalletInfo } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import Modal from '@/components/Modal.vue'
import CallDesk from '@/components/CallDesk.vue'
import BindNumberModal from '@/components/BindNumberModal.vue'
import ContactModal from '@/components/ContactModal.vue'
import WaitingCallers from '@/components/WaitingCallers.vue'
import { api } from '@/lib/api'
import { clock, shortDate } from '@/lib/format'
import { maskPhone } from '@/lib/mask'
import { playDtmf } from '@/lib/tones'
import { useSession } from '@/stores/session'
import { useSettings } from '@/stores/settings'
import { useToast } from '@/stores/toast'
import { useUi } from '@/stores/ui'
import { usePresence } from '@/stores/presence'
import { useSoftphone } from '@/stores/softphone'
import { askToNotify, canFloat, notifyPermission, openFloat } from '@/lib/call-alerts'

const router = useRouter()
const settings = useSettings()
const toast = useToast()
const ui = useUi()
const presence = usePresence()
const session = useSession()
const phone = useSoftphone()

const call = ref<ActiveCall | null>(null)
const loading = ref(true)
/** Held in wrap-up after a call that is no longer on screen. */
const owed = ref<PendingWrapUp | null>(null)
const bindOpen = ref(false)
const saveOpen = ref(false)
const held = computed({ get: () => phone.held, set: (v: boolean) => phone.setHeld(v) })
const muted = computed({ get: () => phone.muted, set: (v: boolean) => phone.setMuted(v) })
const popup = ref<'keypad' | 'transfer' | null>(null)
const dialled = ref('')
const colleagues = ref<{ agentId: string; name: string; languages: string[] }[]>([])
const wrapOpen = ref(false)
const outcome = ref('Resolved on the call')
const notes = ref('')
/** This call had audio in the browser, so it stays on screen until wrapped up even after the carrier reports it over. */
const talked = ref(phone.connected)
watch(() => phone.connected, (on) => { if (on) talked.value = true })
watch(() => phone.ended, async () => {
  popup.value = null
  outcome.value = phone.unanswered ? 'No answer' : 'Resolved on the call'
  if (!call.value) await load()
  if (call.value || owed.value?.call) wrapOpen.value = true
})
/* A new call from this browser (including "Call again") puts any open wrap-up away. */
watch(() => phone.dialling, (on) => { if (on) { wrapOpen.value = false; talked.value = false; talk.value = 0; void load() } })
/** Placing or ringing: nobody has been marked as answering yet. */
const waiting = computed(() => !!phone.outgoing && !phone.outgoing.answeredAt && phone.busy)
/**
 * A call routed to me that I have not picked up. The server names me as its agent before my phone rings, so until the
 * audio is on this browser it is an incoming call to answer, not one in progress.
 */
const ringingIn = computed(() => call.value?.direction === 'inbound' && !phone.connected && !phone.dialling && !talked.value && phone.state !== 'off')
/** Talk time: starts when the other person is on the line, and holds after the call ends. */
const talk = ref(0)
function countTalk(): void {
  const at = call.value?.direction === 'inbound' ? phone.connectedAt : phone.outgoing?.answeredAt
  if (at && phone.connected) talk.value = Math.floor((Date.now() - at) / 1000)
}
function dial(): void { if (call.value && !phone.call(call.value.number)) toast.show('The browser phone is not ready') }
const alerts = ref(notifyPermission())
async function allowAlerts(): Promise<void> { alerts.value = await askToNotify() }
function float(): void { void openFloat(phone).catch(() => toast.show('Could not open the floating window')) }
function endCall(): void {
  if (phone.outgoing) { phone.finishOutgoing(); return }
  phone.hangup(); wrapOpen.value = true
}
let tick = 0
let poll = 0

async function load(): Promise<void> {
  try {
    const c = await api<ActiveCall | null>('/calls/active')
    if (!c && call.value && talked.value) return
    if (c && c.id !== call.value?.id) { talked.value = phone.connected; talk.value = 0 }
    call.value = c
    owed.value = c ? null : await api<PendingWrapUp>('/calls/wrap-up').catch(() => null)
  } finally { loading.value = false }
}
onMounted(() => {
  void load()
  tick = window.setInterval(countTalk, 1000)
  poll = window.setInterval(() => { if (!document.hidden && !wrapOpen.value) void load() }, 3000)
  document.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => { clearInterval(tick); clearInterval(poll); document.removeEventListener('keydown', onKey) })

const initials = computed(() => (call.value?.name ?? '').replace(/[^A-Za-z ]/g, '').split(' ').map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '#')
const number = computed(() => (call.value ? (settings.p.mask ? maskPhone(call.value.number) : call.value.number) : ''))
/** Whether anyone has named this number. If not, the number takes the top line. */
const named = computed(() => !!call.value && call.value.name !== call.value.number)
/** Offered at wrap-up for a caller nobody has saved yet. */
const saveAs = ref('')
watch(() => call.value?.id, () => { saveAs.value = '' })

/* ---- clickable context chips open detail modals ---- */
type Chip = 'meter' | 'wallet' | 'ticket' | 'outage' | null
const chip = ref<Chip>(null)
const detail = ref<CustomerDetail | null>(null)
const wallet = ref<WalletInfo | null>(null)
const detailErr = ref('')
async function openChip(c: Exclude<Chip, null>): Promise<void> {
  chip.value = c
  if (c === 'wallet' && call.value?.customer && !wallet.value) { try { wallet.value = await api<WalletInfo>(`/customers/${encodeURIComponent(call.value.customer.id)}/wallet`) } catch { wallet.value = null } }
  if ((c === 'wallet' || c === 'ticket') && call.value?.customer && !detail.value) {
    detailErr.value = ''
    try { detail.value = await api<CustomerDetail>(`/customers/${encodeURIComponent(call.value.customer.id)}/detail`) }
    catch { detailErr.value = 'Could not load the details.' }
  }
}
const openTickets = computed(() => (detail.value?.tickets ?? []).filter((t) => t.status !== 'RESOLVED' && t.status !== 'CLOSED'))
const chipTitle = computed(() => ({ meter: 'Meter', wallet: 'Wallet', ticket: 'Open cases', outage: 'Outage', '': '' })[chip.value ?? ''])
function openCustomer(): void { if (call.value?.customer) void router.push({ path: '/cust', query: { open: call.value.customer.id } }) }

/* ---- controls ---- */
async function togglePopup(p: 'keypad' | 'transfer'): Promise<void> {
  popup.value = popup.value === p ? null : p
  if (popup.value === 'transfer') { try { colleagues.value = await api('/presence/available') } catch { colleagues.value = [] } }
  if (popup.value === 'keypad') dialled.value = ''
}
function press(k: string): void { dialled.value += k; playDtmf(k, settings.p.sounds); phone.dtmf(k) }
const outside = ref('')
async function transferOut(): Promise<void> {
  if (!call.value) return
  try { await api(`/calls/${call.value.id}/transfer-number`, { method: 'POST', body: JSON.stringify({ phone: outside.value }) }); toast.show('Call transferred'); popup.value = null; outside.value = '' }
  catch (e) { toast.show(e instanceof Error ? e.message : 'Could not transfer the call') }
}
async function transfer(agentId: string, name: string, warm: boolean): Promise<void> {
  if (!call.value) return
  try { await api(`/calls/${call.value.id}/transfer`, { method: 'POST', body: JSON.stringify({ toAgentId: agentId, warm }) }); toast.show(warm ? `Warm transfer to ${name}` : `Transferred to ${name}`); popup.value = null; talked.value = false; call.value = null; await load() }
  catch { toast.show(`${name} is no longer available`); popup.value = null }
}
async function skipWrap(): Promise<void> {
  try { await api('/calls/wrap-up/skip', { method: 'POST' }); owed.value = null; await presence.beat() }
  catch { toast.show('Could not set you to Available') }
}
async function saveWrap(): Promise<void> {
  const id = call.value?.id ?? owed.value?.call?.id
  if (!id) return
  try {
    await api(`/calls/${id}/wrap-up`, { method: 'POST', body: JSON.stringify({ outcome: outcome.value, notes: notes.value }) })
    const number = call.value?.number ?? owed.value?.call?.number
    let unsaved = false
    if (saveAs.value.trim() && number) await api('/contacts', { method: 'POST', body: JSON.stringify({ name: saveAs.value.trim(), phone: number }) }).catch(() => { unsaved = true })
    saveAs.value = ''
    toast.show(unsaved ? 'Wrap-up saved, but the contact was not' : 'Wrap-up saved'); owed.value = null; void presence.beat(); wrapOpen.value = false; talked.value = false; call.value = null; notes.value = ''; detail.value = null; wallet.value = null
    await presence.set('available'); await load()
  } catch { toast.show('Could not save the wrap-up') }
}
function onKey(e: KeyboardEvent): void {
  if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) || e.ctrlKey || e.metaKey || e.altKey || !call.value) return
  const k = e.key.toLowerCase()
  if (k === 'm') muted.value = !muted.value
  else if (k === 'h') held.value = !held.value
  else if (k === 'k') void togglePopup('keypad')
  else if (k === 't') void togglePopup('transfer')
  else if (k === 'n') ui.openDesk('notes')
}
let touchY = 0
const onTouchStart = (e: TouchEvent) => { touchY = e.touches[0]!.clientY }
const onTouchEnd = (e: TouchEvent) => { if (touchY - e.changedTouches[0]!.clientY > 70 && call.value) ui.openDesk('contact') }
</script>

<template>
  <section id="call" :class="{ hold: held }">
    <WaitingCallers @taken="load" />
    <div class="cf" @touchstart.passive="onTouchStart" @touchend="onTouchEnd">
      <div class="ct"><span v-if="call && phone.connected && !waiting && call.recorded !== false" class="rec" role="status">REC</span><span v-else-if="call && phone.connected && !waiting" class="rec rec-off" role="status" title="Calls taken from the hold queue are not recorded.">Not recorded</span><span v-else-if="call?.direction === 'outbound' && !talked" class="rec rec-off" title="Not recorded unless you call from this browser.">Outgoing</span></div>
      <div v-if="loading" class="mid"><div class="sub">Checking for your active call…</div></div>
      <div v-else-if="presence.elsewhere && session.takesCalls && !phone.busy" class="mid" role="status">
        <div class="sub">Your calls are on another device, so this one will not ring.</div>
        <button class="chipb" @click="presence.useThisDevice()"><Icon name="phone" />Use this device</button>
      </div>
      <div v-else-if="!call && owed?.pending" class="mid">
        <div class="nm">Finish your last call</div>
        <div v-if="owed.call?.name" class="sub" translate="no">{{ owed.call.name }}</div>
        <div v-if="owed.call" class="sub">{{ settings.p.mask ? maskPhone(owed.call.number) : owed.call.number }}</div>
        <div class="sub" role="status">You are in wrap-up and will not get calls until you finish.</div>
        <div class="ctx">
          <button v-if="owed.call" class="chipb" @click="wrapOpen = true"><Icon name="note" />Write call notes</button>
          <button class="chipb" @click="skipWrap"><Icon name="phone" />Back to Available</button>
        </div>
      </div>
      <div v-else-if="!call" class="mid"><div class="nm">No active call</div><div class="sub">{{ presence.status === 'available' ? 'You are available. Calls will appear here.' : 'Set yourself to Available to receive calls.' }}</div>
        <div v-if="phone.state !== 'off'" class="ctx">
          <button v-if="alerts === 'default'" class="chipb" @click="allowAlerts"><Icon name="alert" />Alert me when I am in another app</button>
          <button v-if="canFloat()" class="chipb" @click="float"><Icon name="phone" />Float call window</button>
        </div>
        <div v-if="phone.state === 'unavailable'" class="sub" role="status">Browser phone not connected. Reconnecting…</div>
        <div v-if="alerts === 'denied'" class="sub">Notifications are blocked for this site, so calls cannot alert you from other apps.</div></div>
      <div v-else-if="ringingIn" class="mid">
        <div class="av" aria-hidden="true">{{ initials }}</div>
        <div class="nm" translate="no">{{ named ? call.name : number }}</div><div v-if="named" class="sub">{{ number }}</div>
        <div class="sub" role="status">Incoming call</div>
        <div class="ctx">
          <button class="chipb" :disabled="!phone.ringing" @click="phone.hangup()"><Icon name="phone" style="transform: rotate(135deg)" />Decline</button>
          <button class="chipb" :disabled="!phone.ringing || phone.answering" @click="phone.answer()"><Icon name="phone" />{{ phone.answering ? 'Connecting…' : 'Answer' }}</button>
        </div>
      </div>
      <template v-else>
        <div class="mid">
          <div class="av" aria-hidden="true">{{ initials }}</div>
          <div class="nm" translate="no">{{ named ? call.name : number }}</div><div v-if="named" class="sub">{{ number }}</div>
          <div class="tm">{{ clock(talk) }}</div>
          <div v-if="held" id="hd2">On hold</div>
          <button v-if="call.direction === 'outbound' && phone.state === 'ready' && !phone.busy && !talked" class="chipb" @click="dial"><Icon name="phone" />Call from this browser</button>
          <button v-else-if="waiting" class="chipb" @click="phone.minimise(false)"><Icon name="phone" />Show the calling screen</button>
          <div v-else-if="phone.audioWarning" class="sub" role="alert">{{ phone.audioWarning }}</div>
          <div v-else-if="phone.failure" class="sub" role="alert">{{ phone.failure }}</div>
          <div v-else-if="phone.state === 'unavailable'" class="sub" role="status">Browser phone not connected. Reconnecting…</div>
          <div v-hover-scroll class="ctx" role="group" aria-label="Caller context">
            <button v-if="call.customer" class="chipb" @click="openChip('meter')"><Icon name="bolt" />{{ call.customer.meter }}</button>
            <button v-if="call.customer" class="chipb" @click="openChip('wallet')"><Icon name="wallet" />{{ call.customer.balance === null ? 'Bill account' : `NGN ${call.customer.balance.toLocaleString('en-US')}` }}</button>
            <button v-if="!call.customer" class="chipb w" @click="bindOpen = true"><Icon name="users" />Unknown caller: bind number</button>
            <button class="chipb" @click="saveOpen = true"><Icon name="user" />{{ call.contactId ? 'Edit contact' : 'Save contact' }}</button>
            <button v-if="call.openTickets" class="chipb w" @click="openChip('ticket')"><Icon name="flag" />{{ call.openTickets === 1 ? 'Open ticket' : `${call.openTickets} open tickets` }}</button>
            <button v-if="call.outage" class="chipb" @click="openChip('outage')"><Icon name="alert" />{{ call.outage }}</button>
          </div>
        </div>
        <div v-if="popup" class="pop on" role="dialog" :aria-label="popup === 'keypad' ? 'Keypad' : 'Transfer'">
          <template v-if="popup === 'keypad'">
            <div style="min-height: 26px; text-align: center; font-size: 22px" aria-live="polite">{{ dialled }}</div>
            <div class="kg"><button v-for="k in '123456789*0#'.split('')" :key="k" @click="press(k)">{{ k }}</button></div>
          </template>
          <template v-else>
            <div v-for="a in colleagues" :key="a.agentId" class="row"><span>{{ a.name }}<small style="display: block; color: var(--mut)">{{ a.languages.join(' ').toUpperCase() }}, free</small></span>
              <span><button :aria-label="`Warm transfer to ${a.name}, talk first`" title="Warm transfer, talk first" @click="transfer(a.agentId, a.name, true)"><Icon name="phone" /></button>
                <button :aria-label="`Transfer to ${a.name} now`" title="Transfer now" @click="transfer(a.agentId, a.name, false)"><Icon name="fwd" /></button></span></div>
            <p v-if="!colleagues.length" style="color: var(--mut); margin: 6px">No colleague is free right now.</p>
            <form class="row" @submit.prevent="transferOut"><input v-model="outside" type="tel" aria-label="Outside number" placeholder="Outside number" maxlength="20" /><button type="submit" :disabled="!outside.trim()">Transfer</button></form>
          </template>
        </div>
        <div class="ctl">
          <button aria-label="More" title="More (N for notes)" @click="ui.openDesk('contact')"><Icon name="more" /></button>
          <button aria-label="Hold" title="Hold (H)" :aria-pressed="held" @click="held = !held"><Icon name="pause" /></button>
          <button aria-label="Mute" title="Mute (M)" :aria-pressed="muted" @click="muted = !muted"><Icon name="mic" /></button>
          <button aria-label="Keypad" title="Keypad (K)" :aria-pressed="popup === 'keypad'" @click="togglePopup('keypad')"><Icon name="keys" /></button>
          <button aria-label="Transfer" title="Transfer (T)" :aria-pressed="popup === 'transfer'" @click="togglePopup('transfer')"><Icon name="fwd" /></button>
          <button class="end" aria-label="End call" title="End call" @click="endCall"><Icon name="phone" style="transform: rotate(135deg)" /></button>
        </div>
      </template>
    </div>

    <CallDesk :call="call" @changed="load" />

    <Modal :open="chip !== null" :title="chipTitle" @close="chip = null">
      <template v-if="chip === 'meter' && call?.customer">
        <div class="row"><span>Customer</span><span>{{ call.customer.name }}</span></div>
        <div class="row"><span>Meter number</span><b style="font-weight: 400">{{ call.customer.meter }}</b></div>
        <div class="row"><span>Account</span><span>{{ call.customer.balance === null ? 'Postpaid' : 'Prepaid' }}</span></div>
        <div class="row"><span>Caller</span><span>{{ number }}</span></div>
      </template>
      <template v-else-if="chip === 'wallet' && call?.customer">
        <div class="row"><span>{{ call.customer.balance === null ? 'Account' : 'Wallet balance' }}</span><b style="font-weight: 400">{{ call.customer.balance === null ? 'Bill account' : `NGN ${call.customer.balance.toLocaleString('en-US')}` }}</b></div>
        <template v-if="wallet"><div class="row"><span>On hold</span><span>NGN {{ wallet.holds.toLocaleString('en-US') }}</span></div><div class="row"><span>Available</span><span>NGN {{ wallet.available.toLocaleString('en-US') }}</span></div><div class="row"><span>Wallet status</span><span class="pill" :class="wallet.status === 'active' ? 'ok' : 'ye'">{{ wallet.status }}</span></div></template>
        <p v-if="detailErr" role="alert" style="color: var(--badt)">{{ detailErr }}</p>
        <div v-for="p in detail?.purchases ?? []" :key="p.id" class="row"><span>{{ shortDate(p.at) }} · NGN {{ p.amount.toLocaleString('en-US') }}<small style="display: block; color: var(--mut)">{{ p.tokenMasked }}</small></span><span class="pill" :class="purchaseTone(p.status)">{{ humanStatus(p.status) }}</span></div>
        <p v-if="detail && !detail.purchases.length" style="color: var(--mut)">No recent purchases.</p>
      </template>
      <template v-else-if="chip === 'ticket'">
        <p v-if="detailErr" role="alert" style="color: var(--badt)">{{ detailErr }}</p>
        <div v-for="t in openTickets" :key="t.ref" class="row"><span>{{ t.ref }}<small style="display: block; color: var(--mut)">{{ t.category }} · {{ shortDate(t.createdAt) }}</small></span><span class="pill bad">{{ t.status.toLowerCase() }}</span></div>
        <p v-if="detail && !openTickets.length" style="color: var(--mut)">No open cases.</p>
      </template>
      <template v-else-if="chip === 'outage' && call"><div class="ban"><Icon name="alert" />{{ call.outage }}</div><p style="color: var(--mut)">Tell the caller when power is due back.</p></template>
      <template #footer>
        <button v-if="call?.customer && chip !== 'outage'" @click="openCustomer">Open customer</button>
        <button class="y" @click="chip = null">Close</button>
      </template>
    </Modal>

    <Modal :open="wrapOpen" title="After-call wrap-up" @close="wrapOpen = false">
      <label class="fl">Outcome<select v-model="outcome"><option>Resolved on the call</option><option>Escalated to wallet staff</option><option>Callback needed</option><option>Customer dropped</option><option>No answer</option></select></label>
      <label class="fl">Notes<textarea v-model="notes" rows="3" placeholder="What happened?" maxlength="2000"></textarea></label>
      <label v-if="(call && !named) || (!call && owed?.call && !owed.call.name)" class="fl">Save this caller to contacts as (optional)<input v-model="saveAs" maxlength="80" placeholder="Their name" autocomplete="off" /></label>
      <template #footer><button @click="wrapOpen = false">Cancel</button><button class="y" @click="saveWrap">Save</button></template>
    </Modal>
    <ContactModal :open="saveOpen" :phone="call?.number" :name="named ? call?.name : ''" @close="saveOpen = false" @saved="load" />
    <BindNumberModal :open="bindOpen" :phone="call?.number" :call-id="call?.id" @close="bindOpen = false" />
  </section>
</template>

<style scoped>
.chipb { height: auto; min-height: 30px; padding: 5px 11px; font-size: 11px; display: inline-flex; gap: 5px; align-items: center; background: var(--call-chip); color: var(--ink); border-radius: 99px; flex: none; white-space: nowrap; }
.chipb.w { background: var(--bad); color: var(--badt); }
.chipb:hover { filter: brightness(0.95); }
.chipb :deep(.i) { width: 14px; height: 14px; }
.ctx { flex-wrap: nowrap; overflow-x: auto; max-width: 100%; padding: 2px; }
</style>

<style scoped>
/* An outgoing call from the agent's own phone is not recorded, so it shows a plain label, not the recording light. */
.rec-off::before { animation: none; background: var(--mut); }
</style>
