<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { LANGUAGE_NAMES, type CoachingEntry, type LanguageCode, type PresenceRow, type WallSnapshot } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import Donut from '@/components/charts/Donut.vue'
import BarChart from '@/components/charts/BarChart.vue'
import EmptyState from '@/components/EmptyState.vue'
import KpiTile from '@/components/KpiTile.vue'
import StateBanner from '@/components/StateBanner.vue'
import FilterPopover, { type FilterGroup } from '@/components/FilterPopover.vue'
import ViewToggle, { type ViewMode } from '@/components/ViewToggle.vue'
import { useViewMode } from '@/lib/use-view-mode'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { clock, pad2, shortDate } from '@/lib/format'
import { maskPhone } from '@/lib/mask'
import { useSettings } from '@/stores/settings'
import { useToast } from '@/stores/toast'

const settings = useSettings()
const toast = useToast()
const wall = useResource(() => api<WallSnapshot>('/wall'))
const roster = useResource(() => api<PresenceRow[]>('/presence'))
const coaching = useResource(() => api<CoachingEntry[]>('/coaching'))
let t = 0
let tick = 0
/** Seconds since the last refresh, so the timers on the page run between refreshes. */
const age = ref(0)
let fetchedAt = Date.now()
watch(() => [wall.data.value, roster.data.value], () => { fetchedAt = Date.now(); age.value = 0 })
const refresh = (): void => { if (!document.hidden) { void wall.reload(); void roster.reload(); void coaching.reload() } }
// Refresh quietly every 10s while the screen is open, and at once on coming back to the tab.
onMounted(() => {
  t = window.setInterval(refresh, 10_000)
  tick = window.setInterval(() => { age.value = Math.round((Date.now() - fetchedAt) / 1000) }, 1000)
  document.addEventListener('visibilitychange', refresh)
})
onBeforeUnmount(() => { clearInterval(t); clearInterval(tick); document.removeEventListener('visibilitychange', refresh) })
const stale = computed(() => !!(wall.error.value || roster.error.value))

/* ---- agents: search, filter, card or table ---- */
const VIEW_KEY = 'bc.wall.view'
const { mode: callsMode, set: setCallsMode } = useViewMode('wall-calls')
const view = ref<ViewMode>((() => { try { return (localStorage.getItem(VIEW_KEY) as ViewMode) || 'cards' } catch { return 'cards' } })())
const setView = (v: ViewMode): void => { view.value = v; try { localStorage.setItem(VIEW_KEY, v) } catch { /* storage blocked */ } }
const q = ref('')
const filters = ref<Record<string, string[]>>({})
const selected = ref<string | null>(null)

interface Row { id: string; name: string; langs: LanguageCode[]; state: 'Busy' | 'Wrap' | 'Free' | 'No phone' | 'Break' | 'Away' | 'Offline'; tone: string; since: number | null; online: boolean }
const STATE: Record<string, { label: Row['state']; tone: string }> = { busy: { label: 'Busy', tone: 'bad' }, acw: { label: 'Wrap', tone: 'ye' }, available: { label: 'Free', tone: 'ok' }, break: { label: 'Break', tone: 'vi' }, away: { label: 'Away', tone: 'vi' } }
// An admin is on the wall only while they have switched on taking calls.
const rows = computed<Row[]>(() => (roster.data.value ?? []).filter((a) => !a.admin || a.takesCalls).map((a) => {
  let s: { label: Row['state']; tone: string } = a.online ? STATE[a.status] ?? { label: 'Away', tone: 'vi' } : { label: 'Offline', tone: 'vi' }
  if (s.label === 'Free' && a.phoneReady === false) s = { label: 'No phone', tone: 'ye' }
  const call = a.status === 'busy' ? wall.data.value?.calls.find((c) => c.agentId === a.agentId) : undefined
  const since = a.online ? (call?.seconds ?? a.sinceSeconds) + age.value : null
  return { id: a.agentId, name: a.name, langs: a.languages, state: s.label, tone: s.tone, since, online: a.online }
}))
const timer = (s: number | null): string => (s === null ? '—' : s >= 3600 ? `${Math.floor(s / 3600)}h ${pad2(Math.floor((s % 3600) / 60))}m` : clock(s))
const groups = computed<FilterGroup[]>(() => [
  { key: 'state', label: 'State', options: ['Free', 'No phone', 'Busy', 'Wrap', 'Break', 'Away', 'Offline'] },
  { key: 'lang', label: 'Language', options: Object.values(LANGUAGE_NAMES) },
])
const shown = computed(() => rows.value.filter((r) =>
  (!q.value || r.name.toLowerCase().includes(q.value.toLowerCase())) &&
  (!(filters.value.state?.length) || filters.value.state.includes(r.state)) &&
  (!(filters.value.lang?.length) || r.langs.some((l) => filters.value.lang!.includes(LANGUAGE_NAMES[l])))))
const sel = computed(() => rows.value.find((r) => r.id === selected.value) ?? null)
const firstName = (n: string): string => n.split(' ')[0] ?? n

/* ---- coaching ---- */
/** Listening in needs the carrier to join a third person to a call, which this phone line does not do yet. */
const NO_LISTEN = 'Listen, whisper and barge in are not available on this phone line yet.'
const prompt = ref('')
const sending = ref(false)
const coachInput = ref<HTMLInputElement | null>(null)
function coach(id: string): void { selected.value = id; coachInput.value?.focus() }
async function sendPrompt(): Promise<void> {
  if (sending.value) return
  if (!sel.value) { toast.show('Choose an agent first'); return }
  if (!prompt.value.trim()) { toast.show('Type a prompt first'); return }
  sending.value = true
  const to = sel.value
  try { await api('/coaching', { method: 'POST', body: JSON.stringify({ agentId: to.id, text: prompt.value.trim() }) }); toast.show(`Prompt sent to ${to.name}`); prompt.value = ''; void coaching.reload() }
  catch (e) { toast.show(e instanceof Error && e.message ? e.message : 'Could not send the prompt') }
  finally { sending.value = false }
}

/* ---- charts ---- */
const langCounts = computed(() => {
  const m = new Map<LanguageCode, number>()
  for (const r of rows.value.filter((x) => x.online)) for (const l of r.langs) m.set(l, (m.get(l) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1])
})
const PALETTE = ['var(--accent)', 'var(--t1)', 'var(--t2)', 'var(--st-break)', 'var(--st-away)']
const langSegments = computed(() => langCounts.value.map(([l, c], i) => ({ label: LANGUAGE_NAMES[l], value: c, color: PALETTE[i % PALETTE.length]! })))
const hourly = computed(() => (wall.data.value?.hourly ?? []).map((n, h) => ({ label: pad2(h), value: n })))
const free = computed(() => (roster.data.value ? pad2(rows.value.filter((r) => r.state === 'Free').length) : '—'))
const show = (p: string) => (settings.p.mask ? maskPhone(p) : p)
</script>

<template>
  <section>
    <div v-sticky-head class="head"><div class="ht"><h1>Live wall</h1><span class="chip" id="live" role="status"><i v-if="!stale" class="ld2"></i><span>{{ stale ? 'Not updating' : 'Live' }}</span></span></div>
      <div v-if="wall.data.value" v-hover-scroll class="kp">
        <KpiTile icon="phone" :value="pad2(wall.data.value.activeCalls)" label="Active calls" />
        <KpiTile icon="wait" :value="pad2(wall.data.value.waitingCallbacks)" label="Callbacks waiting" dark />
        <KpiTile icon="users" :value="free" label="Agents free" />
        <KpiTile icon="check" :value="`${wall.data.value.serviceLevelPct}%`" label="Service level" metric="service_level" dark />
        <KpiTile icon="alert" :value="`${wall.data.value.abandonedPct}%`" label="Abandoned" metric="abandoned" />
        <KpiTile icon="flag" :value="pad2(wall.data.value.overdueCases)" label="Overdue cases" metric="overdue_cases" dark />
      </div>
    </div>
    <StateBanner :loading="wall.loading.value && !wall.data.value" :error="wall.error.value" what="the live wall" />
    <StateBanner :loading="false" :error="roster.error.value" what="the agents" />
    <div v-if="wall.data.value" class="bento">
      <div class="c s8 w2">
        <div class="hd"><Icon name="users" /><b>Agents</b></div>
        <div class="dtb">
          <label class="sch"><Icon name="x-srch" /><input v-model="q" type="search" aria-label="Search agents" placeholder="Search agents" /></label>
          <span class="n" aria-live="polite">{{ shown.length }} {{ shown.length === 1 ? 'agent' : 'agents' }}</span>
          <FilterPopover v-model="filters" :groups="groups" /><ViewToggle :model-value="view" @update:model-value="setView" />
        </div>

        <div v-if="view === 'cards'" class="cgrid" role="list">
          <div v-for="r in shown" :key="r.id" class="cc2 agc" role="listitem" tabindex="0" :class="{ sel: r.id === selected }" :aria-label="`${r.name}, ${r.state}`" @click="selected = r.id" @keydown.enter="selected = r.id">
            <span class="cav" style="background: var(--yel)">{{ r.name.split(' ').map((w) => w[0]).join('').slice(0, 2) }}</span>
            <b>{{ r.name }}</b>
            <span class="wl"><span class="pill" :class="r.tone">{{ r.state }}</span><small>{{ timer(r.since) }}</small></span>
            <small>{{ r.langs.map((l) => l.toUpperCase()).join(' ') }}</small>
            <span class="ft">
              <button aria-label="Send coaching prompt" title="Coach" @click.stop="coach(r.id)"><Icon name="send" /></button>
            </span>
          </div>
        </div>
        <div v-else class="scroll dv-table"><table class="rt"><thead><tr><th>Agent</th><th>Lang</th><th>State</th><th>Since</th><th class="act">Actions</th></tr></thead>
          <tbody><tr v-for="r in shown" :key="r.id" tabindex="0" :class="{ sel: r.id === selected }" @click="selected = r.id" @keydown.enter="selected = r.id">
            <td data-label="Agent">{{ r.name }}</td><td data-label="Lang">{{ r.langs.map((l) => l.toUpperCase()).join(' ') }}</td>
            <td data-label="State"><span class="pill" :class="r.tone">{{ r.state }}</span></td><td data-label="Since">{{ timer(r.since) }}</td>
            <td class="act"><div class="acs"><button aria-label="Send coaching prompt" title="Coach" @click.stop="coach(r.id)"><Icon name="send" /></button></div></td></tr></tbody></table></div>
        <div v-if="!shown.length" class="ban" style="margin-top: 8px">{{ rows.length ? 'No agent matches. Clear the search or filters.' : roster.data.value ? 'No agents are signed in right now.' : 'Agents are not loaded yet.' }}</div>

        <div style="display: flex; gap: 6px; margin-top: 8px">
          <input ref="coachInput" v-model="prompt" aria-label="Coach prompt" :placeholder="`Coach prompt for ${sel ? firstName(sel.name) : 'an agent'}`" maxlength="300" @keydown.enter.prevent="sendPrompt" />
          <button class="y" aria-label="Send prompt" title="Send prompt" :disabled="sending" @click="sendPrompt"><Icon name="send" /></button></div>
        <p class="wl-note">{{ NO_LISTEN }}</p>
      </div>

      <div class="c s4 w2 stick">
        <div class="hd"><Icon name="alert" /><b>Alerts</b></div>
        <div v-for="a in wall.data.value.alerts" :key="a" class="row wl-alert"><Icon name="alert" /><span>{{ a }}</span></div>
        <div v-if="!wall.data.value.alerts.length" class="row"><span>Nothing needs attention</span><span class="pill ok">Clear</span></div>
        <div class="hd" style="margin-top: var(--sp-4)"><Icon name="globe" /><b>Agent languages</b></div>
        <Donut v-if="langSegments.length" :segments="langSegments" :center="String(langSegments.length)" sub="languages" />
        <EmptyState v-else compact icon="globe" title="No agents signed in" hint="Languages appear when agents go available." />
      </div>

      <div class="c s8 w2">
        <div class="hd"><Icon name="chart" /><b>Calls per hour, today</b></div>
        <BarChart :items="hourly" :height="150" trend label="Calls per hour today" />
      </div>
      <div class="c s4 w2">
        <div class="hd"><Icon name="note" /><b>Coaching log</b></div>
        <div v-for="(c, i) in coaching.data.value ?? []" :key="i" class="row"><span><b style="font-weight: 400">{{ c.agentName }}</b> · {{ c.text }}</span><small>{{ shortDate(c.at) }}</small></div>
        <EmptyState v-if="coaching.data.value && !coaching.data.value.length" compact icon="note" title="No coaching yet" hint="Prompts you send to agents show here." />
        <StateBanner :loading="false" :error="coaching.error.value" what="the coaching log" />
      </div>
      <div v-if="wall.data.value.calls.length" class="c s12 w2">
        <div class="hd"><Icon name="phone" /><b>Calls in progress</b><span style="margin-left: auto"><ViewToggle :model-value="callsMode" @update:model-value="setCallsMode" /></span></div>
        <div class="scroll" :class="callsMode === 'cards' ? 'dv-cards' : 'dv-table'"><table class="rt"><thead><tr><th>Agent</th><th>Caller</th><th>Duration</th></tr></thead>
          <tbody><tr v-for="c in wall.data.value.calls" :key="c.id"><td data-label="Agent">{{ c.agentName }}</td><td data-label="Caller"><span translate="no">{{ c.callerName || show(c.caller) }}</span><small v-if="c.callerName" style="display: block; color: var(--mut)">{{ show(c.caller) }}</small></td><td data-label="Duration">{{ timer(c.seconds + age) }}</td></tr></tbody></table></div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.agc { cursor: pointer; }
.agc.sel { outline: 2px solid var(--yel); }
.agc .ft button { width: 34px; height: 34px; min-width: 0; padding: 0; }
.wl-note { margin: 8px 2px 0; color: var(--mut); font-size: 12px; }
.wl-alert { align-items: center; gap: var(--sp-2); justify-content: flex-start; }
.wl-alert .i { flex: none; width: 16px; height: 16px; color: var(--warn-fg); }
</style>
