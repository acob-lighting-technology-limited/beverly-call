<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { RINGTONES, customSound, saveCustomSound, startRingtone, stopRingtone } from '@/lib/ringtone'
import { askToNotify } from '@/lib/call-alerts'
import { useSettings } from '@/stores/settings'

const s = useSettings()
const own = ref(customSound()?.name ?? '')
const note = ref('')
let stopTimer: ReturnType<typeof setTimeout> | undefined

function preview(): void {
  clearTimeout(stopTimer)
  startRingtone(s.p.ringtone)
  stopTimer = setTimeout(stopRingtone, 4000)
}
async function choose(): Promise<void> {
  note.value = ''
  stopRingtone()
  if (s.p.ringtone === 'device') {
    if ((await askToNotify()) !== 'granted') note.value = 'Allow notifications for this site, or the call will be silent.'
  } else if (s.p.ringtone !== 'custom' || own.value) preview()
}
async function pick(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const why = await saveCustomSound(file)
  note.value = why ?? ''
  if (!why) { own.value = file.name; preview() }
}
onBeforeUnmount(() => { clearTimeout(stopTimer); stopRingtone() })
</script>

<template>
  <div class="sw"><span>Incoming call ringtone</span>
    <select v-model="s.p.ringtone" aria-label="Incoming call ringtone" style="width: 55%" @change="choose"><option v-for="r in RINGTONES" :key="r.id" :value="r.id">{{ r.label }}</option></select></div>
  <label v-if="s.p.ringtone === 'custom'" class="sw"><span>{{ own || 'No file yet: the classic tone plays' }}</span><input type="file" accept="audio/*" aria-label="Choose a sound file" style="width: 55%" @change="pick" /></label>
  <div v-if="s.p.ringtone !== 'device'" class="btns"><button @click="preview">Play ringtone</button></div>
  <p v-if="note" role="status" style="color: var(--mut); font-size: 12px; margin: 4px 0">{{ note }}</p>
  <p v-if="!s.p.sounds" style="color: var(--mut); font-size: 12px; margin: 4px 0">Alert sounds are off, so calls will not ring.</p>
</template>
