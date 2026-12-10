import type { Role, ScreenId } from '@/types'

/** Screens each role may open. UX only: the API must enforce the same rules server-side. */
export const ROLE_SCREENS: Record<Role, ScreenId[]> = {
  agent: ['call', 'cust', 'contacts', 'bind', 'log', 'cb', 'tix', 'cases'],
  supervisor: ['call', 'cust', 'contacts', 'sms', 'bind', 'log', 'wall', 'cases', 'cb', 'tix', 'rec', 'rep'],
  admin: ['cust', 'contacts', 'sms', 'bind', 'log', 'wall', 'cases', 'tix', 'rec', 'rep', 'admin'],
}
export const DEFAULT_SCREEN: Record<Role, ScreenId> = { agent: 'call', supervisor: 'wall', admin: 'admin' }

/** Navigation groups: the first reachable screen of each group is the nav target. */
export const GROUPS: { label: string; icon: string; screens: ScreenId[] }[] = [
  { label: 'Calls', icon: 'phone', screens: ['call', 'log', 'cb', 'tix'] },
  { label: 'Customers', icon: 'user', screens: ['cust', 'contacts', 'sms', 'bind'] },
  { label: 'Monitor', icon: 'grid', screens: ['wall', 'cases'] },
  { label: 'Review', icon: 'chart', screens: ['rec', 'rep'] },
  { label: 'Admin', icon: 'sliders', screens: ['admin'] },
]
export const SCREEN_TITLES: Record<ScreenId, string> = {
  call: 'Call', contacts: 'Contacts', sms: 'Bulk SMS', log: 'Call log', cb: 'Callbacks', tix: 'Support tickets', cust: 'Customers', bind: 'Number bindings', wall: 'Live wall',
  cases: 'Escalations', rec: 'Recordings', rep: 'Reports', admin: 'Admin',
}
export const canOpen = (role: Role, s: ScreenId) => ROLE_SCREENS[role].includes(s)
