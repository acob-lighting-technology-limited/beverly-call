<script setup lang="ts">
/**
 * Desk settings an admin tunes, as a searchable list of rows. Each row shows its current value and opens in place.
 * Used by: AdminView.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { DEFAULT_RING, type AlertLimits, type CallBack, type CallBackMode, type Outage, type RingSettings, type StaffUser } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import StateBanner from '@/components/StateBanner.vue'
import PhoneMenuSettings from '@/components/PhoneMenuSettings.vue'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/stores/session'
import { useToast } from '@/stores/toast'

const session = useSession()
const toast = useToast()
// Only a real admin can change settings; an admin previewing another view sees them read-only.
const canEdit = computed(() => session.user?.role === 'admin' && !session.viewAs)

const number = useResource(() => api<{ virtualNumber: string | null; retentionDays: number | null }>('/admin/number'))
const limitsRes = useResource(() => api<AlertLimits>('/admin/settings/alert_limits'))
const outagesRes = useResource(() => api<Outage[]>('/admin/settings/outages'))
const repliesRes = useResource(() => api<string[]>('/admin/settings/saved_replies'))

const callBackRes = useResource(() => api<CallBack>('/admin/settings/call_back'))
const callBack = ref<CallBackMode>('off')
const central = ref<string[]>([])
const tellCallers = ref(true)
const ring = ref<RingSettings>({ ...DEFAULT_RING })
watch(() => callBackRes.data.value, (v) => { if (v) { callBack.value = v.mode; central.value = [...v.central]; ring.value = { ...(v.ring ?? DEFAULT_RING) }; tellCallers.value = v.announceOutages ?? true } }, { immediate: true })
const staffRes = useResource(() => api<StaffUser[]>('/admin/users'))
const staff = computed(() => (staffRes.data.value ?? []).filter((u) => u.active).sort((a, b) => a.name.localeCompare(b.name)))
const CALL_BACK_OPTIONS: { id: CallBackMode; label: string; hint: string }[] = [
  { id: 'off', label: 'Off', hint: 'Every call is answered: menu first, then an agent.' },
  { id: 'no_agent', label: 'When no agent is free', hint: 'The call is not answered and goes to Callbacks.' },
  { id: 'always', label: 'Always', hint: 'No call is answered. Every caller goes to Callbacks.' },
]
const saveCallBack = (): Promise<void> => save('call_back', { mode: callBack.value, central: central.value, ring: ring.value, announceOutages: tellCallers.value }, 'Call handling')
async function toggleMember(id: string, on: boolean): Promise<void> {
  ring.value.members = on ? [...new Set([...ring.value.members, id])] : ring.value.members.filter((x) => x !== id)
  await saveCallBack()
}
async function toggleCentral(id: string, on: boolean): Promise<void> {
  central.value = on ? [...new Set([...central.value, id])] : central.value.filter((x) => x !== id)
  await saveCallBack()
}
const limits = ref<AlertLimits | null>(null)
const outages = ref<Outage[]>([])
const replies = ref<string[]>([])
watch(() => limitsRes.data.value, (v) => { if (v) limits.value = { ...v } }, { immediate: true })
watch(() => outagesRes.data.value, (v) => { if (v) outages.value = v.map((o) => ({ ...o })) }, { immediate: true })
watch(() => repliesRes.data.value, (v) => { if (v) replies.value = [...v] }, { immediate: true })

async function save<T>(key: string, value: T, label: string): Promise<void> {
  try { await api(`/admin/settings/${key}`, { method: 'PUT', body: JSON.stringify(value) }); toast.show(`${label} saved`) }
  catch { toast.show(`Could not save ${label.toLowerCase()}. Check the values.`) }
}
const addOutage = (): void => { outages.value.push({ area: '', message: '', until: '' }) }
const addReply = (): void => { replies.value.push('') }

interface LimitRow { key: keyof AlertLimits; label: string; hint: string; unit: string; min: number; max: number }
const LIMIT_ROWS: LimitRow[] = [
  { key: 'longestWaitSeconds', label: 'Longest wait', hint: 'Alert when a caller waits longer', unit: 's', min: 20, max: 180 },
  { key: 'abandonRatePct', label: 'Abandon rate', hint: 'Alert above this share of calls', unit: '%', min: 1, max: 15 },
  { key: 'creditDays', label: 'Credit left', hint: 'Warn when credit lasts fewer days', unit: 'd', min: 1, max: 14 },
]
/** Fill position of the slider track, 0 to 100%. */
const limitPct = (r: LimitRow): string => (limits.value ? `${((limits.value[r.key] - r.min) / (r.max - r.min)) * 100}%` : '0%')
const limitsDirty = computed(() => !!limits.value && !!limitsRes.data.value && JSON.stringify(limits.value) !== JSON.stringify(limitsRes.data.value))
async function saveLimits(): Promise<void> {
  if (!limits.value) return
  await save('alert_limits', limits.value, 'Alert limits')
  void limitsRes.reload()
}

const SUMMARY_MODE: Record<CallBackMode, string> = { off: 'Answer every call', no_agent: 'Call back when no agent is free', always: 'Always call back' }
const staffName = (id: string): string => staff.value.find((u) => u.id === id)?.name.split(' ')[0] ?? 'Someone'

interface Row { id: string; group: 'Calls' | 'Team and alerts'; icon: string; title: string; summary: string; words: string }
const rows = computed<Row[]>(() => [
  { id: 'number', group: 'Calls', icon: 'phone', title: 'Virtual number', summary: number.data.value?.virtualNumber ?? 'Not set', words: 'phone line carrier africa talking' },
  { id: 'phonemenu', group: 'Calls', icon: 'phone', title: 'Phone menu', summary: 'Messages, languages and opening hours', words: 'greeting ivr voice closed hours wording recording' },
  { id: 'callback', group: 'Calls', icon: 'phone', title: 'Call back instead of answering', summary: SUMMARY_MODE[callBack.value], words: 'credit cost charge reject answer callback' },
  { id: 'ring', group: 'Calls', icon: 'bell', title: 'Who a call rings', summary: ring.value.mode === 'all' ? 'Everyone at once' : 'One agent at a time', words: 'ring all everyone first to answer break away language group' },
  { id: 'central', group: 'Calls', icon: 'users', title: 'Central desk', summary: central.value.length ? central.value.map(staffName).join(', ') : 'Nobody chosen', words: 'receptionist front desk break away always ring first' },
  { id: 'limits', group: 'Team and alerts', icon: 'bell', title: 'Alert limits', summary: limits.value ? `${limits.value.longestWaitSeconds}s wait, ${limits.value.abandonRatePct}% abandon, ${limits.value.creditDays} days credit` : 'Loading', words: 'wait abandon credit warning threshold' },
  { id: 'outages', group: 'Team and alerts', icon: 'alert', title: 'Outages', summary: outages.value.length ? `${outages.value.length} active` : 'None active', words: 'power area message notice callers agents announcement' },
  { id: 'replies', group: 'Team and alerts', icon: 'note', title: 'Saved replies', summary: `${replies.value.length} ${replies.value.length === 1 ? 'reply' : 'replies'}`, words: 'canned messages template text' },
])
const query = ref('')
const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? rows.value.filter((r) => `${r.title} ${r.summary} ${r.words}`.toLowerCase().includes(q)) : rows.value
})
const groups = computed(() => (['Calls', 'Team and alerts'] as const).map((g) => ({ name: g, rows: shown.value.filter((r) => r.group === g) })).filter((g) => g.rows.length))
const wide = ref(false)
const ready = ref(false)
let mq: MediaQueryList | null = null
const onMq = (): void => { wide.value = !!mq?.matches; if (wide.value && !openId.value) openId.value = 'callback' }
onMounted(() => { mq = window.matchMedia('(min-width: 1024px)'); mq.addEventListener('change', onMq); ready.value = true; onMq() })
onUnmounted(() => mq?.removeEventListener('change', onMq))
const openId = ref<string | null>(null)
const toggle = (id: string): void => { openId.value = openId.value === id && !wide.value ? null : id }
</script>

<template>
  <div class="st">
    <p v-if="!canEdit" class="ban" role="status">Read-only{{ session.viewAs ? ' while previewing another role' : '' }}.</p>
    <div class="st-find"><Icon name="search" /><input v-model="query" type="search" placeholder="Search settings" aria-label="Search settings" autocomplete="off" /></div>

    <div class="st-list">
    <section v-for="g in groups" :key="g.name" class="st-group" :aria-label="g.name">
      <h3 class="st-gh">{{ g.name }}</h3>
      <div v-for="r in g.rows" :key="r.id" class="st-row" :class="{ open: openId === r.id }">
        <button class="st-head" :aria-expanded="openId === r.id" :aria-controls="`st-${r.id}`" @click="toggle(r.id)">
          <span class="st-ico" aria-hidden="true"><Icon :name="r.icon" /></span><span class="st-txt"><b>{{ r.title }}</b><span class="st-sum">{{ r.summary }}</span></span><Icon name="rgt" class="st-chev" />
        </button>
        <Teleport v-if="ready" to="#st-detail" :disabled="!wide">
        <div v-show="openId === r.id" :id="`st-${r.id}`" class="st-body">
          <header class="st-dh"><span class="st-ico" aria-hidden="true"><Icon :name="r.icon" /></span><span class="st-txt"><b>{{ r.title }}</b><span class="st-sum">{{ r.summary }}</span></span></header>

          <template v-if="r.id === 'number'">
            <p class="adm-sub">The number customers call. It is set where the phone line is connected, so it cannot be changed here.</p>
          </template>

          <PhoneMenuSettings v-else-if="r.id === 'phonemenu'" :can-edit="canEdit" />

          <template v-else-if="r.id === 'callback'">
            <p class="adm-sub">A call that is never answered costs the caller nothing while they wait. Callers who are turned away go to Callbacks.</p>
            <label v-for="o in CALL_BACK_OPTIONS" :key="o.id" class="st-opt"><input v-model="callBack" type="radio" name="call-back" :value="o.id" :disabled="!canEdit || !callBackRes.data.value" @change="saveCallBack" /><span>{{ o.label }}<small>{{ o.hint }}</small></span></label>
          </template>

          <template v-else-if="r.id === 'ring'">
            <label class="st-opt"><input v-model="ring.mode" type="radio" name="ring-mode" value="one" :disabled="!canEdit || !callBackRes.data.value" @change="saveCallBack" /><span>One agent at a time<small>The free agent who has waited longest is rung. Central desk first.</small></span></label>
            <label class="st-opt"><input v-model="ring.mode" type="radio" name="ring-mode" value="all" :disabled="!canEdit || !callBackRes.data.value" @change="saveCallBack" /><span>Everyone at once<small>All of them ring and the first to answer takes the call. Picking up is their choice.</small></span></label>
            <template v-if="ring.mode === 'all'">
              <p class="adm-sub">Beverly Call must be open for someone's browser to ring. Anyone already on a call or in wrap-up is left alone.</p>
              <label class="adm-pick"><input v-model="ring.onBreak" type="checkbox" :disabled="!canEdit" @change="saveCallBack" /><span>Ring people on Break</span></label>
              <label class="adm-pick"><input v-model="ring.onAway" type="checkbox" :disabled="!canEdit" @change="saveCallBack" /><span>Ring people who are Away</span></label>
              <label class="st-opt"><span>Caller's language</span><select v-model="ring.language" :disabled="!canEdit" @change="saveCallBack"><option value="preferred">Speakers first, else everyone</option><option value="required">Speakers only</option><option value="ignore">Ring everyone</option></select></label>
              <p class="adm-sub">Who is rung. Tick nobody to ring everyone who takes calls.</p>
              <label v-for="u in staff" :key="u.id" class="adm-pick"><input type="checkbox" :checked="ring.members.includes(u.id)" :disabled="!canEdit" :aria-label="`${u.name} is rung`" @change="toggleMember(u.id, ($event.target as HTMLInputElement).checked)" /><span>{{ u.name }}<small>{{ u.roleLabel ?? u.role }}</small></span></label>
            </template>
          </template>

          <template v-else-if="r.id === 'central'">
            <p class="adm-sub">These people are rung first, even on Break or Away and whatever language the caller chose. Keep Beverly Call open and the phone connected on their computer. If all of them are on a call, others are tried as usual.</p>
            <StateBanner :loading="staffRes.loading.value && !staffRes.data.value" :error="staffRes.error.value" what="the staff list" />
            <label v-for="u in staff" :key="u.id" class="adm-pick"><input type="checkbox" :checked="central.includes(u.id)" :disabled="!canEdit || !callBackRes.data.value" :aria-label="`${u.name} is on the central desk`" @change="toggleCentral(u.id, ($event.target as HTMLInputElement).checked)" /><span>{{ u.name }}<small>{{ u.roleLabel ?? u.role }}</small></span></label>
            <p v-if="!staff.length && staffRes.data.value" class="adm-sub">No staff found.</p>
          </template>

          <template v-else-if="r.id === 'limits'">
            <StateBanner :loading="limitsRes.loading.value" :error="limitsRes.error.value" what="alert limits" />
            <template v-if="limits">
              <div v-for="l in LIMIT_ROWS" :key="l.key" class="lim-row">
                <label :for="`lim-${l.key}`">{{ l.label }}<small>{{ l.hint }}</small></label>
                <output class="lim-val" :for="`lim-${l.key}`">{{ limits[l.key] }}{{ l.unit }}</output>
                <input :id="`lim-${l.key}`" v-model.number="limits[l.key]" class="lim-range" type="range" :min="l.min" :max="l.max" :disabled="!canEdit" :aria-label="l.label" :style="{ '--pct': limitPct(l) }" />
              </div>
              <div v-if="canEdit" class="btns"><button class="y st-save" :disabled="!limitsDirty" @click="saveLimits"><Icon name="check" />Save changes</button><span v-if="limitsDirty" class="pill ye">Unsaved</span></div>
            </template>
          </template>

          <template v-else-if="r.id === 'outages'">
            <p class="adm-sub">Agents see these on calls from the area.</p>
            <label class="adm-pick"><input v-model="tellCallers" type="checkbox" :disabled="!canEdit || !callBackRes.data.value" @change="saveCallBack" /><span>Tell callers too<small>Every caller hears the first three, in English, before the menu. Write them as you would say them to a customer.</small></span></label>
            <div v-for="(o, i) in outages" :key="i" class="adm-outage">
              <input v-model="o.area" placeholder="Area" aria-label="Outage area" :disabled="!canEdit" maxlength="80" /><input v-model="o.message" placeholder="Message" aria-label="Outage message" :disabled="!canEdit" maxlength="200" />
              <input v-model="o.until" placeholder="Until" aria-label="Back by" :disabled="!canEdit" maxlength="40" /><button v-if="canEdit" class="st-x" :aria-label="`Remove outage ${i + 1}`" @click="outages.splice(i, 1)"><Icon name="x" /></button></div>
            <p v-if="!outages.length" class="adm-sub">No active outages.</p>
            <div v-if="canEdit" class="btns"><button class="st-add" @click="addOutage"><Icon name="plus" />Add outage</button><button class="y st-save" @click="save('outages', outages.filter((o) => o.area && o.message), 'Outages')"><Icon name="check" />Save</button></div>
          </template>

          <template v-else-if="r.id === 'replies'">
            <div v-for="(_, i) in replies" :key="i" class="adm-reply"><input v-model="replies[i]" :aria-label="`Reply ${i + 1}`" :disabled="!canEdit" maxlength="300" /><button v-if="canEdit" class="st-x" :aria-label="`Remove reply ${i + 1}`" @click="replies.splice(i, 1)"><Icon name="x" /></button></div>
            <div v-if="canEdit" class="btns"><button class="st-add" @click="addReply"><Icon name="plus" />Add reply</button><button class="y st-save" @click="save('saved_replies', replies.filter(Boolean), 'Saved replies')"><Icon name="check" />Save</button></div>
          </template>
        </div>
        </Teleport>
      </div>
    </section>
    </div>
    <aside id="st-detail" class="st-detail" aria-live="polite"></aside>
    <p v-if="!groups.length" class="adm-sub st-none" role="status">No settings match "{{ query }}".</p>
  </div>
</template>

<style scoped>
.st-save .i, .st-add .i, .st-x .i { width: 18px; height: 18px; flex: none; }
.st-save { display: inline-flex; height: 40px; align-items: center; gap: var(--sp-2); padding: 0 var(--sp-4); }
.st-save:disabled { opacity: .45; cursor: default; }
.lim-row { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 0 var(--sp-3); padding: var(--sp-2) 0 var(--sp-1); }
.lim-row label { display: grid; gap: 1px; font-weight: var(--fw-regular); }
.lim-row label small { color: var(--text-muted); font-size: var(--fs-xs); font-weight: var(--fw-light); }
.lim-val { min-width: 52px; text-align: center; padding: 3px 10px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--accent) 24%, transparent); font-weight: var(--fw-medium); font-variant-numeric: tabular-nums; }
.lim-range { grid-column: 1 / -1; width: 100%; height: 22px; margin: var(--sp-1) 0 0; padding: 0; border: 0; background: transparent; -webkit-appearance: none; appearance: none; cursor: pointer; }
.lim-range:disabled { opacity: .55; cursor: default; }
.lim-range::-webkit-slider-runnable-track { height: 6px; border-radius: var(--r-pill); background: linear-gradient(90deg, var(--accent) var(--pct), color-mix(in srgb, var(--text) 14%, transparent) var(--pct)); }
.lim-range::-webkit-slider-thumb { -webkit-appearance: none; width: 20px; height: 20px; margin-top: -7px; border-radius: 50%; background: #fff; border: 1px solid color-mix(in srgb, var(--text) 18%, transparent); box-shadow: var(--sh-2); transition: transform var(--dur-fast) var(--ease-spring); }
.lim-range:active::-webkit-slider-thumb { transform: scale(1.12); }
.lim-range::-moz-range-track { height: 6px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--text) 14%, transparent); }
.lim-range::-moz-range-progress { height: 6px; border-radius: var(--r-pill); background: var(--accent); }
.lim-range::-moz-range-thumb { width: 18px; height: 18px; border-radius: 50%; background: #fff; border: 1px solid color-mix(in srgb, var(--text) 18%, transparent); box-shadow: var(--sh-2); }
.lim-range:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); border-radius: var(--r-pill); }
.adm-sub { display: block; color: var(--text-muted); font-size: var(--fs-sm); margin: var(--sp-1) 0 0; }
.adm-outage { display: grid; grid-template-columns: 1fr 1.6fr 80px auto; gap: 6px; margin-bottom: 6px; }
.adm-pick { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-1) 0; }
.adm-pick small { display: block; color: var(--text-muted); font-size: var(--fs-xs); font-weight: var(--fw-light); }
.adm-pick input { width: 18px; height: 18px; flex: none; }
.adm-reply { display: flex; gap: 6px; margin-bottom: 6px; }
.c.dk .adm-sub { color: color-mix(in srgb, var(--text-inverse) 70%, transparent); }
@media (max-width: 639px) { .adm-outage { grid-template-columns: 1fr 1fr; } .adm-outage input:nth-child(2) { grid-column: 1 / -1; } }
.st { max-width: 780px; display: grid; gap: var(--sp-4); }
.st-find { display: flex; align-items: center; gap: var(--sp-2); padding: 0 var(--sp-4); border-radius: var(--r-pill); background: var(--panel); border: 1px solid var(--line); box-shadow: var(--sh-1); transition: box-shadow var(--dur-fast); }
.st-find .i { flex: none; opacity: .55; }
.st-find input { flex: 1; min-width: 0; height: 44px; border: 0; background: transparent; outline: none; font: inherit; }
.st-find:focus-within { box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent); }
.st-group { display: grid; gap: var(--sp-2); }
.st-gh { margin: 0 var(--sp-2); font-size: var(--fs-xs); font-weight: var(--fw-medium); letter-spacing: .08em; text-transform: uppercase; color: var(--text-muted); }
.st-row { background: var(--panel); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--sh-1); transition: box-shadow var(--dur-fast), border-color var(--dur-fast); }
.st-row:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.st-row.open { border-color: color-mix(in srgb, var(--accent) 60%, var(--line)); box-shadow: var(--sh-2); }
.st-head { display: grid; grid-template-columns: 40px 1fr 20px; align-items: center; gap: var(--sp-3); width: 100%; height: auto; overflow: visible; min-height: 64px; padding: 12px 16px; border: 0; background: transparent; text-align: left; font: inherit; color: inherit; cursor: pointer; border-radius: inherit; }
.st-ico { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--text); transition: background var(--dur-fast); }
.st-ico .i { width: 20px; height: 20px; }
.st-row.open .st-ico { background: var(--accent); color: #fff; }
.st-txt { justify-self: stretch; width: 100%; display: grid; justify-items: start; text-align: left; gap: 2px; min-width: 0; }
.st-txt b, .st-txt .st-sum { text-align: left; justify-self: start; font-weight: var(--fw-medium); }
.st-sum { color: var(--text-muted); font-size: var(--fs-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-chev { width: 20px; height: 20px; justify-self: end; opacity: .5; transition: transform var(--dur-fast) var(--ease-spring); }
.st-row.open .st-chev { transform: rotate(90deg); opacity: .9; }
.st-head:focus-visible { outline: var(--focus-ring); outline-offset: -2px; }
.st-body { margin: 0 16px; padding: 14px 0 16px; border-top: 1px solid var(--line); display: grid; gap: var(--sp-2); }
.st-body .adm-sub { margin: 0 0 var(--sp-1); line-height: 1.45; }
.st-opt { display: flex; align-items: flex-start; gap: var(--sp-3); padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-md); cursor: pointer; transition: border-color var(--dur-fast), background var(--dur-fast); }
.st-opt:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.st-opt small { display: block; color: var(--text-muted); font-size: var(--fs-xs); font-weight: var(--fw-light); }
.st-opt input { margin-top: 3px; accent-color: var(--accent); width: 18px; height: 18px; flex: none; }
.adm-pick { padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--r-md); cursor: pointer; }
.adm-pick:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.adm-pick input { accent-color: var(--accent); }
.st-add, .st-x { display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-2); min-height: 40px; padding: 0 var(--sp-4); border-radius: var(--r-pill); border: 1px solid var(--line); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.st-x { padding: 0; width: 40px; flex: none; }
.st-add:hover, .st-x:hover { border-color: var(--accent); }
.st-body .btns { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-2); }
.st-none { text-align: center; padding: var(--sp-5); }
@media (max-width: 639px) { .st-head { padding: 10px 12px; } .st-body { margin: 0 12px; } }
.st-dh { display: none; }
.st-detail { display: none; }
@media (min-width: 1024px) {
  .st { max-width: 1120px; grid-template-columns: 380px minmax(0, 1fr); align-items: start; column-gap: var(--sp-5); }
  .st > .ban, .st > .st-none { grid-column: 1 / -1; }
  .st-find { grid-column: 1; }
  .st-list { grid-column: 1; display: grid; gap: var(--sp-4); }
  .st-detail { display: block; grid-column: 2; grid-row: 1 / span 3; position: sticky; top: var(--sp-4); min-height: 360px; padding: var(--sp-5); border-radius: var(--r-xl, 24px); background: var(--panel); border: 1px solid var(--line); box-shadow: var(--sh-2); }
  .st-row { border-radius: var(--r-lg); }
  .st-row.open { background: color-mix(in srgb, var(--accent) 10%, var(--panel)); box-shadow: none; }
  .st-row .st-body { display: none !important; }
  .st-detail .st-body { margin: 0; padding: 0; border: 0; gap: var(--sp-3); max-width: 560px; }
  .st-detail .st-body[style*="display: none"] { display: none !important; }
  .st-dh { display: flex; align-items: center; gap: var(--sp-3); padding-bottom: var(--sp-4); margin-bottom: var(--sp-2); border-bottom: 1px solid var(--line); }
  .st-dh .st-txt b { font-size: var(--fs-lg, 18px); }
  .st-chev { transform: none !important; }
}
</style>
