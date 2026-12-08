<script setup lang="ts">
/** Number bindings: request a new one, and follow or decide the requests. */
import { ref } from 'vue'
import BindingsPanel from '@/components/BindingsPanel.vue'
import BindNumberModal from '@/components/BindNumberModal.vue'

const binding = ref(false)
const list = ref<InstanceType<typeof BindingsPanel> | null>(null)
</script>

<template>
  <section>
    <div v-sticky-head class="head"><div class="ht"><h1>Number bindings</h1><button @click="binding = true">Bind a number</button></div></div>
    <BindingsPanel ref="list" />
    <BindNumberModal :open="binding" @close="binding = false" @done="list?.load()" />
  </section>
</template>
