<script setup lang="ts">
/** What callers hear and when the line is open. Used by: AdminSettings. */
import { computed, ref, watch } from 'vue'
import { DEFAULT_MESSAGES, DEFAULT_PHONE_MENU, defaultMenuText, MENU_CHOICES, type MessageKey, type PhoneMenu } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import StateBanner from '@/components/StateBanner.vue'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useToast } from '@/stores/toast'

defineProps<{ canEdit: boolean }>()
const toast = useToast()
const res = useResource(() => api<PhoneMenu>('/admin/settings/phone_menu'))
const copy = (m: PhoneMenu): PhoneMenu => JSON.parse(JSON.stringify(m)) as PhoneMenu
const menu = ref<PhoneMenu>(copy(DEFAULT_PHONE_MENU))
watch(() => res.data.value, (v) => { if (v) menu.value = copy(v) }, { immediate: true })

const FIELDS: { key: MessageKey; label: string }[] = [
  { key: 'menu', label: 'Greeting and language menu' },
  { key: 'hold', label: 'Connecting to an agent' },
  { key: 'waiting', label: 'Before holding' },
  { key: 'noAgent', label: 'No agent free' },
  { key: 'voicemail', label: 'Leave a message' },
  { key: 'thanks', label: 'After a message' },
  { key: 'closed', label: 'Outside opening hours' },
]
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const standard = (key: MessageKey): string => (key === 'menu' ? defaultMenuText(menu.value.languages) : DEFAULT_MESSAGES[key])
const spoken = (key: MessageKey): string => menu.value.messages[key]?.trim() || standard(key)
const canPreview = computed(() => typeof window !== 'undefined' && 'speechSynthesis' in window)
/** The browser's voice, so only a guide to how the phone line will sound. */
function hear(key: MessageKey): void {
  window.speechSynthesis.cancel()
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(spoken(key)))
}

async function save(): Promise<void> {
  try { await api('/admin/settings/phone_menu', { method: 'PUT', body: JSON.stringify(menu.value) }); toast.show('Phone menu saved'); void res.reload() }
  catch { toast.show('Could not save the phone menu. Check that a language is ticked.') }
}
const reset = (): void => { menu.value = copy(DEFAULT_PHONE_MENU); toast.show('Standard menu restored. Save to use it.') }
</script>

<template>
  <StateBanner :loading="res.loading.value && !res.data.value" :error="res.error.value" what="the phone menu" />
  <template v-if="res.data.value">
    <p class="pm-note">Languages offered. Each keeps its key.</p>
    <label v-for="c in MENU_CHOICES" :key="c.language" class="adm-pick"><input v-model="menu.languages" type="checkbox" :value="c.language" :disabled="!canEdit" /><span>{{ c.digit }}. {{ c.label }}</span></label>

    <p class="pm-note">Leave a message empty to keep the standard words. Changed words are read by the computer voice in English, in place of any English recording.</p>
    <div v-for="f in FIELDS" :key="f.key" class="pm-msg">
      <label :for="`pm-${f.key}`">{{ f.label }}</label>
      <textarea :id="`pm-${f.key}`" v-model="menu.messages[f.key]" rows="3" maxlength="500" :placeholder="standard(f.key)" :disabled="!canEdit"></textarea>
      <button v-if="canPreview" type="button" @click="hear(f.key)"><Icon name="play" />Preview</button>
    </div>

    <label class="adm-pick"><input v-model="menu.hours.enabled" type="checkbox" :disabled="!canEdit" /><span>Use opening hours<small>Outside them callers hear the closed message and go to Callbacks. Nigerian time.</small></span></label>
    <template v-if="menu.hours.enabled">
      <div class="pm-days" role="group" aria-label="Days open"><label v-for="(d, i) in DAYS" :key="d"><input v-model="menu.hours.days" type="checkbox" :value="i" :disabled="!canEdit" />{{ d }}</label></div>
      <label class="st-opt"><span>Opens</span><input v-model="menu.hours.open" type="time" :disabled="!canEdit" /></label>
      <label class="st-opt"><span>Closes</span><input v-model="menu.hours.close" type="time" :disabled="!canEdit" /></label>
    </template>

    <div v-if="canEdit" class="btns"><button type="button" @click="reset">Reset to standard</button><button type="button" class="y" @click="save"><Icon name="check" />Save</button></div>
  </template>
</template>

<style scoped>
.adm-pick { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-1) 0; }
.adm-pick small { display: block; color: var(--text-muted); font-size: var(--fs-xs); font-weight: var(--fw-light); }
.adm-pick input { width: 18px; height: 18px; flex: none; }
.st-opt { display: flex; align-items: flex-start; gap: var(--sp-3); padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-md); cursor: pointer; transition: border-color var(--dur-fast), background var(--dur-fast); }
.st-opt:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.st-opt small { display: block; color: var(--text-muted); font-size: var(--fs-xs); font-weight: var(--fw-light); }
.st-opt input { margin-top: 3px; accent-color: var(--accent); width: 18px; height: 18px; flex: none; }
.adm-pick { padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--r-md); cursor: pointer; }
.adm-pick:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.adm-pick input { accent-color: var(--accent); }
.pm-days { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-4); margin: var(--sp-2) 0; }
.pm-days label { display: inline-flex; align-items: center; gap: var(--sp-1); }
.pm-note { color: var(--text-muted); font-size: var(--fs-sm); margin: var(--sp-3) 0 var(--sp-1); }
.pm-msg { display: grid; gap: var(--sp-1); margin-bottom: var(--sp-3); }
.pm-msg textarea { width: 100%; resize: vertical; }
.pm-msg button { justify-self: start; display: inline-flex; align-items: center; gap: var(--sp-2); }
.pm-msg button .i { width: 16px; height: 16px; }
</style>
