import type { Pool } from 'pg'
import type { Customer } from '@beverly-call/shared'
import { phoneTail } from './beverly-api.js'
import type { beverlyData } from './beverly-data.js'

/**
 * The customer a calling number belongs to: a number bound through Beverly Call first (it need not be the one on the
 * customer's record), then the customer's own phone.
 */
export async function customerByNumber(pool: Pool, data: ReturnType<typeof beverlyData>, number: string): Promise<Customer | null> {
  const tail = phoneTail(number)
  if (tail.length < 7) return null
  const bound = await pool.query<{ customer_id: string }>(
    `select customer_id from call_centre.phone_bindings where phone_tail = $1 and status = 'applied' order by applied_at desc limit 1`, [tail])
    .catch((e: unknown) => { if ((e as { code?: string }).code === '42P01') return { rows: [] as { customer_id: string }[] }; throw e })
  const id = bound.rows[0]?.customer_id
  // Station limits still apply: a customer outside the agent's stations is not returned.
  if (id) { const c = await data.customerById(id); if (c) return c }
  return (await data.customers(tail, 5)).find((c) => phoneTail(c.phone) === tail) ?? null
}
