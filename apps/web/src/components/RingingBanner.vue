<script setup lang="ts">
import { useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import { useSoftphone } from '@/stores/softphone'

const phone = useSoftphone()
const router = useRouter()
function answer(): void { phone.answer(); void router.push('/call') }
</script>

<template>
  <div v-if="phone.ringing" class="ringing" role="alertdialog" aria-label="Incoming call">
    <span><b>Incoming call</b><small>Answer to talk in this browser</small></span>
    <button class="no" aria-label="Decline" @click="phone.hangup()"><Icon name="phone" style="transform: rotate(135deg)" /></button>
    <button class="yes" aria-label="Answer" @click="answer"><Icon name="phone" /></button>
  </div>
</template>

<style scoped>
.ringing { position: fixed; z-index: 90; top: max(12px, env(safe-area-inset-top)); left: 50%; transform: translateX(-50%); width: min(360px, calc(100vw - 24px)); display: flex; align-items: center; gap: 10px; padding: 12px 12px 12px 18px; border-radius: 22px; background: var(--panel); color: var(--ink); box-shadow: 0 10px 30px rgb(0 0 0 / 25%); }
.ringing span { flex: 1; display: grid; } .ringing b { font-weight: 500; } .ringing small { color: var(--mut); font-size: 12px; }
.ringing button { width: 44px; height: 44px; min-width: 44px; border-radius: 99px; display: grid; place-items: center; color: #fff; padding: 0; }
.ringing .no { background: #c0392b; } .ringing .yes { background: #1e8e5a; }
</style>
