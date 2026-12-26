import type { Pool } from 'pg'

export type Stage = 'menu_done_at' | 'queued_at' | 'queue_left_at' | 'rang_at' | 'connected_at'

/** The timing columns come from a migration applied by hand, so the app must run without them. */
export const isMissingColumn = (e: unknown): boolean => (e as { code?: string }).code === '42703'

/** Notes the first time a call reached a stage. Does nothing until the columns exist. */
export async function stamp(pool: Pool, callId: string, stage: Stage): Promise<void> {
  // A call can only leave a queue it joined.
  const joined = stage === 'queue_left_at' ? ' and queued_at is not null' : ''
  await pool.query(`update call_centre.calls set ${stage} = coalesce(${stage}, now()) where id = $1${joined}`, [callId])
    .catch((e: unknown) => { if (!isMissingColumn(e)) throw e })
}
