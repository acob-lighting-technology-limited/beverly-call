/**
 * The one way every screen starts an outgoing call: check the browser phone first (so no call is opened that cannot be
 * dialled), open the call on the server, dial it and go to the call screen. The calling screen follows from the store.
 */
import { useRouter } from 'vue-router'
import type { PlacedCall } from '@beverly-call/shared'
import { api } from '@/lib/api'
import { useSoftphone } from '@/stores/softphone'
import { useToast } from '@/stores/toast'

export function useOutgoingCall() {
  const phone = useSoftphone()
  const toast = useToast()
  const router = useRouter()
  let starting = false

  const ready = (): boolean => phone.state === 'ready' && !phone.busy

  async function place(path: string, body?: object): Promise<boolean> {
    if (starting) return false
    if (!ready()) { toast.show(phone.busy ? 'You are already on a call. Wrap it up first.' : 'The browser phone is not ready'); return false }
    starting = true
    try {
      const placed = await api<PlacedCall>(path, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) })
      await router.push('/call')
      if (!phone.call(placed.phone)) toast.show('The browser phone is not ready')
      return true
    } catch (e) {
      toast.show(e instanceof Error && e.message ? e.message : 'Could not start the call')
      return false
    } finally { starting = false }
  }

  return {
    ready,
    dialNumber: (number: string) => place('/calls/dial', { phone: number }),
    dialCustomer: (id: string) => place(`/customers/${encodeURIComponent(id)}/call`),
    dialCallback: (id: string) => place(`/callbacks/${encodeURIComponent(id)}/start`, { via: 'browser' }),
  }
}
