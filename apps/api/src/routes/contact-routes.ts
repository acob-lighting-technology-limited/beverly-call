import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import type { Pool } from 'pg'
import { contactSchema, dialSchema, type Contact, type PlacedCall } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireCallTaker, requireRole } from '../auth/guards.js'
import { auditAs } from '../audit/audit-request.js'
import { phoneTail } from '../beverly/beverly-api.js'
import { toE164 } from '../telephony/provider.js'

/** The table arrives with a migration; until it is applied, calls must keep working without names. */
const missingTable = (e: unknown): boolean => (e as { code?: string }).code === '42P01'

/** Saved names for these numbers, keyed by the last ten digits. */
export async function contactNames(pool: Pool, numbers: string[]): Promise<Map<string, string>> {
  try {
    const r = await pool.query<{ phone_tail: string; name: string }>('select phone_tail, name from call_centre.contacts where phone_tail = any($1)', [numbers.map(phoneTail)])
    return new Map(r.rows.map((x) => [x.phone_tail, x.name]))
  } catch (e) { if (missingTable(e)) return new Map(); throw e }
}

interface Row { id: string; name: string; phone: string; organisation: string | null; note: string | null; updated_at: Date }
const toContact = (x: Row): Contact => ({ id: x.id, name: x.name, phone: x.phone, organisation: x.organisation, note: x.note, updatedAt: x.updated_at.toISOString() })
const notReady = (reply: FastifyReply, e: unknown): FastifyReply => {
  if (!missingTable(e)) throw e
  return reply.code(503).send({ error: 'Contacts are waiting for a database update.' })
}

/** One shared contact book for the whole company, and calling any Nigerian number from it. */
export const contactRoutes = ({ pool }: AppDeps): FastifyPluginAsync => async (app) => {
  const staff = requireRole('agent', 'supervisor', 'admin')
  const caller = requireCallTaker(pool)

  app.get<{ Querystring: { q?: string } }>('/contacts', { preHandler: staff }, async (req, reply) => {
    const q = String(req.query.q ?? '').trim().slice(0, 60)
    const digits = q.replace(/\D/g, '').replace(/^0/, '')
    try {
      const r = await pool.query<Row>(
        `select id, name, phone, organisation, note, updated_at from call_centre.contacts
         where $1 = '' or name ilike '%' || $1 || '%' or organisation ilike '%' || $1 || '%' or ($2 <> '' and phone like '%' || $2 || '%')
         order by lower(name) limit 500`, [q, digits])
      return r.rows.map(toContact)
    } catch (e) { return notReady(reply, e) }
  })

  /** Saving a number that is already in the book updates it, so one number never has two names. */
  app.post('/contacts', { preHandler: staff }, async (req, reply) => {
    const body = contactSchema.safeParse(req.body)
    if (!body.success || phoneTail(body.data.phone).length < 7) return reply.code(400).send({ error: 'Enter a name and a phone number' })
    const { name, phone, organisation, note } = body.data
    try {
      const r = await pool.query<Row>(
        `insert into call_centre.contacts (name, phone, phone_tail, organisation, note, created_by) values ($1,$2,$3,$4,$5,$6)
         on conflict (phone_tail) do update set name = excluded.name, phone = excluded.phone, organisation = excluded.organisation, note = excluded.note, updated_at = now()
         returning id, name, phone, organisation, note, updated_at`,
        [name, toE164(phone), phoneTail(phone), organisation || null, note || null, req.session!.user.id])
      await auditAs(pool, req, 'contact.save', 'contact', r.rows[0]!.id)
      return reply.code(201).send(toContact(r.rows[0]!))
    } catch (e) { return notReady(reply, e) }
  })

  app.delete<{ Params: { id: string } }>('/contacts/:id', { preHandler: requireRole('supervisor', 'admin') }, async (req, reply) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: 'Contact not found' })
    try {
      const r = await pool.query('delete from call_centre.contacts where id = $1', [req.params.id])
      if (!r.rowCount) return reply.code(404).send({ error: 'Contact not found' })
      await auditAs(pool, req, 'contact.delete', 'contact', req.params.id)
      return reply.code(204).send()
    } catch (e) { return notReady(reply, e) }
  })

  /**
   * Call a number that need not belong to a Beverly customer. Opens an outbound call that the browser phone then dials;
   * the carrier only connects the number recorded here. Nigerian numbers only, to keep international charges off the bill.
   */
  app.post('/calls/dial', { preHandler: caller, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply): Promise<PlacedCall | void> => {
    const body = dialSchema.safeParse(req.body)
    const phone = body.success ? toE164(body.data.phone) : ''
    if (!/^\+234\d{7,10}$/.test(phone)) return reply.code(422).send({ error: 'Enter a Nigerian phone number.' })
    const me = req.session!.user
    const name = (await contactNames(pool, [phone])).get(phoneTail(phone)) ?? null
    const r = await pool.query<{ id: string }>(
      `insert into call_centre.calls (at_session_id, direction, caller_number, queue, agent_crm_id, customer_name, started_at, answered_at)
       select 'out-' || gen_random_uuid()::text, 'outbound', $2, 'outbound', $1, $3, now(), now()
       where not exists (select 1 from call_centre.calls where agent_crm_id = $1 and ended_at is null)
       returning id`, [me.id, phone, name])
    const call = r.rows[0]
    if (!call) return reply.code(409).send({ error: 'You are already on a call. Wrap it up first.' })
    await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1`, [me.id])
    await auditAs(pool, req, 'call.dial', 'call', call.id)
    return reply.code(201).send({ callId: call.id, phone, name: name ?? phone })
  })
}
