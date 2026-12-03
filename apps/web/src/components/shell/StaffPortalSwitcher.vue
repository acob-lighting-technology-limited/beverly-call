<template>
  <label v-if="destinations.length" class="portal-switch">
    <span class="portal-switch-label">Switch portal</span>
    <select data-testid="staff-portal-switch" @change="switchPortal" @keydown.stop>
      <option value="" selected disabled>Select a portal</option>
      <option v-for="portal in destinations" :key="portal.key" :value="portal.key">{{ portal.label }}</option>
    </select>
  </label>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '@/lib/api';

const crm = import.meta.env.DEV ? 'http://localhost:9311' : 'https://beverly.acoblighting.com';
const portals = [
  { key: 'crm', label: 'Beverly CRM', href: import.meta.env.VITE_CRM_URL || crm + '/' },
  { key: 'staff_wallet', label: 'Wallet Admin', href: import.meta.env.VITE_ADMIN_URL || (import.meta.env.DEV ? 'http://localhost:5175/' : crm + '/wallet-admin/') },
  { key: 'pue', label: 'Beverly PUE', href: import.meta.env.VITE_BATTERY_SWAP_URL || (import.meta.env.DEV ? 'http://localhost:5177/' : crm + '/pue/') },
];
const destinations = ref<typeof portals>([]);

function switchPortal(event: Event) {
  const select = event.currentTarget as HTMLSelectElement;
  const portal = destinations.value.find(({ key }) => key === select.value);
  select.value = '';
  if (portal) window.location.assign(portal.href);
}

onMounted(async () => {
  try {
    const { portal_access: grants = [] } = await api<{ portal_access?: string[] }>('/session');
    destinations.value = portals.filter(portal => grants.includes(portal.key) && /^https?:\/\//i.test(portal.href));
  } catch { destinations.value = []; }
});
</script>

<style scoped>
.portal-switch { display: grid; gap: 5px; margin-block: 6px; padding: 7px 8px; border-top: 1px solid var(--acob-line, color-mix(in srgb, currentColor 22%, transparent)); }
.portal-switch-label { font-size: 12px; font-weight: 650; }
.portal-switch select { width: 100%; min-width: 0; min-height: 44px; padding-inline: 10px; border: 1px solid var(--acob-line, color-mix(in srgb, currentColor 30%, transparent)); border-radius: 12px; color: inherit; background: var(--surface-inset, color-mix(in srgb, currentColor 7%, transparent)); font: inherit; font-size: 14px; cursor: pointer; }
.portal-switch select:focus-visible { outline: 2px solid var(--acob-focus, currentColor); outline-offset: 2px; }
</style>
