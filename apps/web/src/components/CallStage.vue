<script setup lang="ts">
/**
 * The one full-screen call design, used for a call coming in and a call going out: what is happening at the top, who it
 * is in the middle, and the buttons within thumb reach at the bottom. Buttons go in the default slot, using the
 * `cs-tools` (small round) and `cs-act` (large round) classes below.
 */
import { ref } from 'vue'
import type { ActiveCall } from '@beverly-call/shared'
import Icon from '@/components/Icon.vue'
import { initials } from '@/lib/people'

defineProps<{
  status: string
  /** The saved name, or the number when nothing is saved. */
  name: string
  number: string
  named: boolean
  call: ActiveCall | null
  /** Rings spread from the picture while the call has not been answered. */
  pulse?: boolean
  errors?: (string | null | undefined | false)[]
  role: 'dialog' | 'alertdialog'
}>()

const box = ref<HTMLElement>()
defineExpose({ focus: () => box.value?.focus() })
const LANGUAGE: Record<string, string> = { en: 'English', ha: 'Hausa', yo: 'Yoruba', ig: 'Igbo', pcm: 'Pidgin' }
</script>

<template>
  <div ref="box" class="cstage" :role="role" aria-modal="true" aria-labelledby="cs-name" tabindex="-1">
    <div class="cs-card">
      <div class="cs-top">
        <img src="/brand/pue-mark-light.png" alt="" />
        <span class="cs-status" role="status"><i :class="{ live: pulse }" aria-hidden="true"></i>{{ status }}</span>
        <span v-if="call?.language" class="cs-lang">{{ LANGUAGE[call.language] ?? call.language }}</span>
      </div>

      <div class="cs-who">
        <div class="cs-av" :class="{ pulse }" aria-hidden="true"><b>{{ named ? initials(name) : '#' }}</b></div>
        <div id="cs-name" class="cs-name" translate="no">{{ name }}</div>
        <div class="cs-sub" :translate="named ? 'no' : undefined">{{ named ? number : 'Not saved yet' }}</div>
        <template v-for="e in errors" :key="String(e)"><div v-if="e" class="cs-err" role="alert">{{ e }}</div></template>
        <div v-if="call" class="cs-chips">
          <span v-if="call.customer?.meter"><Icon name="bolt" />{{ call.customer.meter }}</span>
          <span v-if="call.customer && call.customer.balance !== null"><Icon name="wallet" />NGN {{ call.customer.balance.toLocaleString('en-US') }}</span>
          <span v-if="call.openTickets" class="warn"><Icon name="flag" />{{ call.openTickets === 1 ? 'Open ticket' : `${call.openTickets} open tickets` }}</span>
          <span v-if="call.outage" class="warn"><Icon name="alert" />{{ call.outage }}</span>
        </div>
      </div>

      <div class="cs-bottom"><slot /></div>
    </div>
  </div>
</template>

<style>
/* Always dark green, in light and dark theme alike, so a call is unmistakable the moment it takes over the screen. */
.cstage { position: fixed; inset: 0; z-index: 90; display: flex; justify-content: center; align-items: stretch; background: radial-gradient(120% 80% at 50% 0%, #1f5a2c 0%, #0d1d12 55%, #070d09 100%); color: #fff; text-align: center; overflow-y: auto; outline: none; }
.cs-card { display: flex; flex-direction: column; align-items: center; gap: 16px; width: 100%; max-width: 440px; min-height: 100%; padding: max(20px, env(safe-area-inset-top)) 20px max(28px, env(safe-area-inset-bottom)); }
.cs-card > * { flex: none; }
.cs-top { display: grid; grid-template-columns: 32px 1fr 32px; align-items: center; width: 100%; gap: 8px; }
.cs-top img { width: 28px; height: 28px; object-fit: contain; }
.cs-status { justify-self: center; display: inline-flex; align-items: center; gap: 8px; padding: 7px 16px; border-radius: 99px; background: rgb(255 255 255 / .1); border: 1px solid rgb(255 255 255 / .16); font-size: 13px; }
.cs-status i { width: 8px; height: 8px; border-radius: 50%; background: rgb(255 255 255 / .55); }
.cs-status i.live { background: #50c23b; box-shadow: 0 0 0 3px rgb(80 194 59 / .3); }
.cs-lang { grid-column: 1 / -1; font-size: 12px; opacity: .7; }
.cs-who { margin: auto 0; display: grid; justify-items: center; gap: 8px; width: 100%; }
.cs-av { position: relative; width: 120px; height: 120px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 20px; background: linear-gradient(160deg, #6fd95b, #2f8f22); box-shadow: inset 0 1px 2px rgb(255 255 255 / .5), 0 14px 40px rgb(80 194 59 / .35); }
.cs-av b { font-size: 40px; font-weight: 500; }
.cs-av.pulse::before, .cs-av.pulse::after { content: ''; position: absolute; inset: 0; border-radius: 50%; border: 2px solid rgb(80 194 59 / .65); animation: cs-ripple 2s ease-out infinite; }
.cs-av.pulse::after { animation-delay: 1s; }
@keyframes cs-ripple { from { transform: scale(1); opacity: 1; } to { transform: scale(1.65); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .cs-av.pulse::before, .cs-av.pulse::after { animation: none; transform: scale(1.18); opacity: .5; } .cs-av.pulse::after { display: none; } }
.cs-name { font-size: 30px; font-weight: 500; line-height: 1.2; overflow-wrap: anywhere; }
.cs-sub { color: rgb(255 255 255 / .68); font-size: 15px; font-variant-numeric: tabular-nums; }
.cs-err { background: rgb(255 99 99 / .2); border: 1px solid rgb(255 99 99 / .5); border-radius: 14px; padding: 8px 14px; font-size: 13px; max-width: 360px; }
.cs-chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 12px; }
.cs-chips span { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 99px; font-size: 12px; background: rgb(255 255 255 / .1); border: 1px solid rgb(255 255 255 / .12); }
.cs-chips span.warn { background: rgb(255 99 99 / .22); border-color: rgb(255 99 99 / .45); }
.cs-chips .i { width: 14px; height: 14px; }
.cs-bottom { display: grid; justify-items: center; gap: 22px; width: 100%; }
.cstage .cs-tools { display: flex; flex-wrap: wrap; justify-content: center; gap: 14px; }
.cstage .cs-tools button, .cstage .cs-act button { display: grid; justify-items: center; align-content: start; gap: 8px; background: none; border: 0; box-shadow: none; padding: 0; height: auto; min-height: 0; color: #fff; font-size: 12px; cursor: pointer; }
.cstage .cs-tools button { width: 78px; }
.cstage button:disabled { opacity: .45; cursor: default; }
.cstage .cs-tools i { width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center; background: rgb(255 255 255 / .11); border: 1px solid rgb(255 255 255 / .16); }
.cstage .cs-tools button[aria-pressed='true'] i { background: #fff; color: #0d1d12; }
.cstage .cs-act { display: flex; justify-content: space-evenly; width: 100%; gap: 32px; }
.cstage .cs-act:has(> :only-child) { justify-content: center; }
.cstage .cs-act button { font-size: 14px; min-width: 96px; }
.cstage .cs-act i { width: 76px; height: 76px; border-radius: 50%; display: grid; place-items: center; background: rgb(255 255 255 / .16); box-shadow: inset 0 1px 1px rgb(255 255 255 / .45), 0 10px 26px rgb(0 0 0 / .35); transition: transform .15s; }
.cstage .cs-act i .i { width: 30px; height: 30px; }
.cstage .cs-act button:hover:not(:disabled) i { transform: translateY(-2px); }
.cstage .cs-act button:active:not(:disabled) i { transform: scale(.95); }
.cstage .cs-act .yes i { background: #3aa82a; } .cstage .cs-act .no i { background: #f04f4f; }
.cstage button:focus-visible { outline: 2px solid #fff; outline-offset: 4px; border-radius: 16px; }
.cstage .cs-pad .typed { min-height: 24px; font-size: 20px; margin-bottom: 6px; }
.cstage .cs-pad .kg { display: grid; grid-template-columns: repeat(3, 62px); gap: 10px; }
.cstage .cs-pad .kg button { height: 48px; border-radius: 99px; background: rgb(255 255 255 / .12); border: 1px solid rgb(255 255 255 / .14); color: #fff; font-size: 18px; }
@media (max-height: 800px) {
  .cs-card { gap: 8px; padding-top: 12px; padding-bottom: 14px; }
  .cs-av { width: 72px; height: 72px; margin-bottom: 10px; } .cs-av b { font-size: 26px; } .cs-name { font-size: 22px; } .cs-who { gap: 4px; }
  .cs-bottom { gap: 12px; } .cstage .cs-tools i { width: 46px; height: 46px; } .cstage .cs-act i { width: 62px; height: 62px; }
}
</style>
