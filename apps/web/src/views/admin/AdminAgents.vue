<script setup lang="ts">
/** Agent performance: who is online and how they are doing. Data: /presence, /reports/extras. Used by: AdminView. */
import { computed, ref, watch } from 'vue'
import { LANGUAGE_NAMES, type LanguageCode, type PresenceRow, type ReportExtras, type ReportRange } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import StateBanner from '@/components/StateBanner.vue'
import BarList from '@/components/charts/BarList.vue'
import Modal from '@/components/Modal.vue'
import AgentProfileCard from '@/components/AgentProfileCard.vue'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { clock } from '@/lib/format'
import { useSession } from '@/stores/session'
import { useToast } from '@/stores/toast'

const range = ref<ReportRange>('7')
const opened = ref<PresenceRow | null>(null)
const presence = useResource(() => api<PresenceRow[]>('/presence'))
const extras = useResource(() => api<ReportExtras>(`/reports/extras?range=${range.value}`))
watch(range, () => void extras.reload())

const session = useSession()
const toast = useToast()
const picked = ref<LanguageCode[]>([])
watch(opened, (p) => { picked.value = [...(p?.languages ?? [])] })
async function assign(languages: LanguageCode[] | null): Promise<void> {
  if (!opened.value) return
  try {
    await api(`/admin/agents/${opened.value.agentId}/languages`, { method: 'PUT', body: JSON.stringify({ languages }) })
    toast.show(languages ? 'Languages saved' : 'The agent now chooses their languages')
    opened.value = null
    await presence.reload()
  } catch { toast.show('Could not save the languages') }
}

const STATUS_LABEL: Record<string, string> = { available: 'Available', busy: 'On a call', acw: 'Wrap-up', break: 'Break', away: 'Away' }
const STATUS_TONE: Record<string, string> = { available: 'ok', busy: 'vi', acw: 'vi', break: 'ye', away: 'bad' }
const rows = computed(() => [...(presence.data.value ?? [])].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)))
const board = computed(() => (extras.data.value?.leaderboard ?? []).map((l) => ({ label: l.name, value: l.calls, sub: l.avgRating === null ? 'No ratings yet' : `Rated ${l.avgRating} of 5` })))
const counts = computed(() => {
  const n = { available: 0, busy: 0, acw: 0, break: 0, offline: 0 }
  for (const p of rows.value) { if (!p.online) n.offline++; else if (p.status === 'away') n.break++; else n[p.status as 'available' | 'busy' | 'acw' | 'break']++ }
  return [
    { id: 'available', label: 'Available', n: n.available, tone: 'ok' }, { id: 'busy', label: 'On a call', n: n.busy, tone: 'vi' },
    { id: 'acw', label: 'Wrap-up', n: n.acw, tone: 'vi' }, { id: 'break', label: 'Break / away', n: n.break, tone: 'ye' }, { id: 'off', label: 'Offline', n: n.offline, tone: 'off' },
  ]
})
const RANGES: { id: ReportRange; label: string }[] = [{ id: '1', label: 'Today' }, { id: '7', label: '7 days' }, { id: '30', label: '30 days' }]
</script>

<template>
  <div class="bento">
    <div class="c s5 w2">
      <div class="hd"><Icon name="chart" /><b>Calls handled</b></div>
      <div class="ss ag-range" role="group" aria-label="Range"><button v-for="r in RANGES" :key="r.id" :class="{ on: range === r.id }" @click="range = r.id">{{ r.label }}</button></div>
      <StateBanner :loading="extras.loading.value && !extras.data.value" :error="extras.error.value" what="the leaderboard" />
      <BarList v-if="board.length" :rows="board" />
      <p v-else-if="extras.data.value" class="ag-empty">No calls handled in this period.</p>
    </div>

    <div class="c s7 w2">
      <div class="hd"><Icon name="users" /><b>Team right now</b></div>
      <StateBanner :loading="presence.loading.value && !presence.data.value" :error="presence.error.value" what="the team" />
      <div v-if="rows.length" class="tm-stats"><div v-for="c in counts" :key="c.id" class="tm-stat" :class="c.tone"><b>{{ c.n }}</b><span>{{ c.label }}</span></div></div>
      <ul v-if="rows.length" class="tm-list">
        <li v-for="p in rows" :key="p.agentId">
          <button class="tm-row" :class="{ off: !p.online }" @click="opened = p">
            <span class="tm-av" aria-hidden="true">{{ p.name.slice(0, 1).toUpperCase() }}<i class="tm-dot" :class="p.online ? STATUS_TONE[p.status] : 'vi'"></i></span>
            <span class="tm-txt"><b>{{ p.name }}<span v-if="p.admin" class="pill vi">Admin</span></b><small>{{ p.languages.map((l) => LANGUAGE_NAMES[l] ?? l).join(', ') || 'No languages set' }}</small></span>
            <span class="tm-st"><span class="pill" :class="p.online ? STATUS_TONE[p.status] : 'vi'">{{ p.online ? STATUS_LABEL[p.status] : 'Offline' }}</span><small>{{ p.online ? clock(p.sinceSeconds) : 'View profile' }}</small></span>
          </button>
        </li>
      </ul>
      <p v-else-if="presence.data.value" class="ag-empty">Nobody has signed in yet.</p>
    </div>
    <Modal :open="!!opened" :title="opened?.name ?? 'Agent'" wide @close="opened = null">
      <fieldset v-if="opened && !opened.admin && session.role === 'admin'" class="ag-lang">
        <legend>Languages this agent speaks on calls</legend>
        <label v-for="(name, code) in LANGUAGE_NAMES" :key="code"><input v-model="picked" type="checkbox" :value="code" />{{ name }}</label>
        <div class="btns">
          <button class="y" :disabled="!picked.length" @click="assign(picked)">Save languages</button>
          <button v-if="opened.assigned" @click="assign(null)">Let the agent choose</button>
        </div>
      </fieldset>
      <AgentProfileCard v-if="opened" :agent-id="opened.agentId" />
    </Modal>
  </div>
</template>

<style scoped>
.ag-lang { border: 0; padding: 0; margin: 0 0 var(--sp-4); display: flex; flex-wrap: wrap; gap: var(--sp-3); }
.ag-lang legend { margin-bottom: var(--sp-2); }
.ag-lang label { display: inline-flex; gap: 6px; align-items: center; }
.ag-lang .btns { flex-basis: 100%; }
.ag-range { margin: 0 0 var(--sp-3); max-width: 340px; }
.ag-empty { color: var(--text-muted); margin: 0; }
.bento > .c > .hd { gap: var(--sp-3); margin-bottom: var(--sp-3); }
.bento > .c > .hd > .i { box-sizing: content-box; width: 20px; height: 20px; padding: 10px; border-radius: 12px; background: color-mix(in srgb, var(--accent) 16%, transparent); }
.bento > .c > .hd > b { font-weight: var(--fw-medium); }
.tm-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--sp-2); margin-bottom: var(--sp-3); }
.tm-stat { display: grid; gap: 2px; padding: 10px 12px; border-radius: var(--r-lg); background: var(--panel); border: 1px solid var(--line); border-top: 3px solid var(--text-muted); }
.tm-stat b { font-size: 24px; font-weight: var(--fw-medium); line-height: 1; font-variant-numeric: tabular-nums; }
.tm-stat span { color: var(--text-muted); font-size: var(--fs-xs); }
.tm-stat.ok { border-top-color: var(--st-on, #50C23B); } .tm-stat.ye { border-top-color: var(--st-break, #e6a700); } .tm-stat.vi { border-top-color: #8b7cf6; }
@media (max-width: 639px) { .tm-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (min-width: 1100px) { .tm-list { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.tm-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); }
.tm-row { display: grid; grid-template-columns: 44px 1fr auto; align-items: center; gap: var(--sp-3); width: 100%; height: auto; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--panel); text-align: left; font: inherit; color: inherit; cursor: pointer; transition: border-color var(--dur-fast), box-shadow var(--dur-fast); }
.tm-row:hover { border-color: color-mix(in srgb, var(--accent) 55%, var(--line)); box-shadow: var(--sh-1); }
.tm-row.off { opacity: .72; }
.tm-av { position: relative; display: grid; place-items: center; width: 44px; height: 44px; border-radius: 14px; background: color-mix(in srgb, var(--accent) 18%, transparent); font-weight: var(--fw-medium); font-size: 18px; }
.tm-dot { position: absolute; right: -3px; bottom: -3px; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--panel); background: var(--text-muted); }
.tm-dot.ok { background: var(--st-on, #50C23B); } .tm-dot.vi { background: var(--text-muted); } .tm-dot.ye { background: var(--st-break, #e6a700); } .tm-dot.bad { background: #ff6363; }
.tm-txt, .tm-st { width: 100%; display: grid; gap: 3px; min-width: 0; justify-items: start; text-align: left; }
.tm-st { width: auto; justify-items: end; text-align: right; }
.tm-txt > *, .tm-st > * { text-align: inherit; justify-self: start; }
.tm-st > * { justify-self: end; }
.tm-txt b { display: flex; justify-content: flex-start; align-items: center; gap: 6px; font-weight: var(--fw-medium); }
.tm-txt small, .tm-st small { color: var(--text-muted); font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
</style>
