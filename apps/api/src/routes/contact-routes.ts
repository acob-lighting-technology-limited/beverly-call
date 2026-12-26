import { randomBytes } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { contactSchema, contactQuerySchema, contactImportSchema, dialSchema, type Contact, type ContactGroups, type ContactImportResult, type ContactPage, categoryInputSchema, type PlacedCall } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireCallTaker, requireRole } from '../auth/guards.js'
import { auditAs } from '../audit/audit-request.js'
import { phoneTail } from '../beverly/beverly-api.js'
import { beverlyData } from '../beverly/beverly-data.js'
import { callerNames, likeText, searchDigits, SQL_TAIL } from '../beverly/caller-names.js'
import { toE164 } from '../telephony/provider.js'

/** The table and its newer columns arrive with migrations; until they are applied, calls must keep working. */
const notMigrated = (e: unknown): boolean => ['42P01', '42703'].includes((e as { code?: string }).code ?? '')
const notReady = (reply: FastifyReply, e: unknown): FastifyReply => {
  if (!notMigrated(e)) throw e
  return reply.code(503).send({ error: 'Contacts are waiting for a database update.' })
}

interface Row { id: string; name: string; phone: string; organisation: string | null; note: string | null; categories: string[]; station_id: string | null; sms_opt_out: boolean; sms_marketing_opt_in: boolean; updated_at: Date; calls?: string; last_call_at?: Date | null }
const COLS = 'id, name, phone, organisation, note, categories, station_id, sms_opt_out, sms_marketing_opt_in, updated_at'
const toContact = (x: Row): Contact => ({
  id: x.id, name: x.name, phone: x.phone, organisation: x.organisation, note: x.note,
  categories: x.categories, stationId: x.station_id, smsOptOut: x.sms_opt_out, smsMarketingOptIn: x.sms_marketing_opt_in,
  updatedAt: x.updated_at.toISOString(), calls: Number(x.calls ?? 0), lastCallAt: x.last_call_at ? x.last_call_at.toISOString() : null,
})
const isId = (s: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)

interface Clean { name: string; phone: string; tail: string; organisation: string | null; note: string | null; categories: string[]; stationId: string | null; smsOptOut: boolean; smsMarketingOptIn: boolean | null }
/** A name and a number that could be dialled: digits with the usual punctuation, at least seven of them. */
function readContact(body: unknown): Clean | null {
  const parsed = contactSchema.safeParse(body)
  if (!parsed.success) return null
  const { name, phone, organisation, note, categories, stationId, smsOptOut, smsMarketingOptIn } = parsed.data
  if (!/^\+?[\d\s()./-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7) return null
  return { name, phone: toE164(phone), tail: phoneTail(phone), organisation: organisation || null, note: note || null, categories: [...new Set(categories)], stationId: stationId?.toUpperCase() || null, smsOptOut, smsMarketingOptIn: smsMarketingOptIn ?? null }
}
const values = (c: Clean): unknown[] => [c.name, c.phone, c.tail, c.organisation, c.note, c.categories, c.stationId, c.smsOptOut, c.smsMarketingOptIn]
const INVALID = 'Enter a name and a phone number'

/** One shared contact book for the whole company, and calling any Nigerian number from it. */
export const contactRoutes = ({ env, pool, fetchImpl }: AppDeps): FastifyPluginAsync => async (app) => {
  const staff = requireRole('agent', 'supervisor', 'admin')
  const lead = requireRole('supervisor', 'admin')
  const caller = requireCallTaker(pool)

  /** Each contact with how many calls there have been with them. Agents count only the calls they may see. */
  const withCalls = (isLead: number, me: number): string =>
    `select k.id, k.name, k.phone, k.organisation, k.note, k.categories, k.station_id, k.sms_opt_out, k.sms_marketing_opt_in, k.updated_at, h.calls, h.last_call_at from call_centre.contacts k
     left join lateral (select count(*) as calls, max(c.started_at) as last_call_at from call_centre.calls c
       where ${SQL_TAIL('c.caller_number')} = k.phone_tail and ($${isLead}::boolean or c.agent_crm_id = $${me} or c.agent_crm_id is null)) h on true`

  app.get('/contacts', { preHandler: staff }, async (req, reply): Promise<ContactPage | void> => {
    const query = contactQuerySchema.safeParse(req.query)
    if (!query.success) return reply.code(400).send({ error: 'Invalid search' })
    const { q, category, station, offset, limit } = query.data
    const me = req.session!.user
    const match = `($1 = '' or k.name ilike $2 or k.organisation ilike $2 or ($3 <> '' and regexp_replace(k.phone, '\\D', '', 'g') like '%' || $3 || '%'))
      and ($4 = '' or ($4 = 'none' and k.categories = '{}') or $4 = any(k.categories)) and ($5 = '' or k.station_id = $5)`
    const params = [q, `%${likeText(q)}%`, searchDigits(q), category, station.toUpperCase()]
    try {
      const [r, n] = await Promise.all([
        pool.query<Row>(`${withCalls(6, 7)} where ${match} order by lower(k.name), k.id limit $8 offset $9`, [...params, me.role !== 'agent', me.id, limit, offset]),
        pool.query<{ n: string }>(`select count(*) n from call_centre.contacts k where ${match}`, params),
      ])
      return { contacts: r.rows.map(toContact), total: Number(n.rows[0]?.n ?? 0), offset, limit }
    } catch (e) { return notReady(reply, e) }
  })

  /** The categories with how many contacts each holds, and the stations a contact can be filed under. */
  app.get('/contacts/groups', { preHandler: staff }, async (req, reply): Promise<ContactGroups | void> => {
    try {
      const [cats, at, all] = await Promise.all([
        pool.query<{ id: string; label: string; by_station: boolean; n: string }>(
          `select g.id, g.label, g.by_station, count(k.id) n from call_centre.contact_categories g
           left join call_centre.contacts k on g.id = any(k.categories) group by g.id order by g.position, lower(g.label)`),
        pool.query<{ station_id: string; n: string }>('select station_id, count(*) n from call_centre.contacts where station_id is not null group by 1'),
        pool.query<{ n: string }>('select count(*) n from call_centre.contacts'),
      ])
      const stations = Object.fromEntries(at.rows.map((x) => [x.station_id, Number(x.n)]))
      // Beverly's station list; the book still works with the stations already in use if Beverly cannot be read.
      const known = await beverlyData({ env, pool, fetchImpl }, req.session!).customerSummary().then((s) => s.areas).catch(() => [] as string[])
      return {
        total: Number(all.rows[0]?.n ?? 0),
        categories: cats.rows.map((x) => ({ id: x.id, label: x.label, byStation: x.by_station, contacts: Number(x.n) })),
        stations, allStations: [...new Set([...known, ...Object.keys(stations)])].sort(),
      }
    } catch (e) { return notReady(reply, e) }
  })

  const taken = (reply: FastifyReply, e: unknown): FastifyReply =>
    (e as { code?: string }).code === '23505' ? reply.code(409).send({ error: 'There is already a category with that name.' }) : notReady(reply, e)

  app.post('/contacts/categories', { preHandler: lead }, async (req, reply) => {
    const body = categoryInputSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Enter a category name' })
    const { label, byStation } = body.data
    // An id made from the name, with a suffix so a renamed category never collides with a new one.
    const id = `${label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32) || 'category'}_${randomBytes(2).toString('hex')}`
    try {
      await pool.query(
        'insert into call_centre.contact_categories (id, label, by_station, position) select $1, $2, $3, coalesce(max(position), 0) + 10 from call_centre.contact_categories', [id, label, byStation])
      await auditAs(pool, req, 'contact.category_add', 'contact_category', id)
      return reply.code(201).send({ id, label, byStation, contacts: 0 })
    } catch (e) { return taken(reply, e) }
  })

  app.put<{ Params: { id: string } }>('/contacts/categories/:id', { preHandler: lead }, async (req, reply) => {
    const body = categoryInputSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Enter a category name' })
    try {
      const r = await pool.query('update call_centre.contact_categories set label = $2, by_station = $3 where id = $1 returning id', [req.params.id, body.data.label, body.data.byStation])
      if (!r.rows.length) return reply.code(404).send({ error: 'Category not found' })
      await auditAs(pool, req, 'contact.category_update', 'contact_category', req.params.id)
      return reply.code(204).send()
    } catch (e) { return taken(reply, e) }
  })

  /** Removes the category and takes it off every contact. The contacts themselves stay. */
  app.delete<{ Params: { id: string } }>('/contacts/categories/:id', { preHandler: lead }, async (req, reply) => {
    try {
      const r = await pool.query('delete from call_centre.contact_categories where id = $1 returning id', [req.params.id])
      if (!r.rows.length) return reply.code(404).send({ error: 'Category not found' })
      await pool.query('update call_centre.contacts set categories = array_remove(categories, $1) where $1 = any(categories)', [req.params.id])
      await auditAs(pool, req, 'contact.category_delete', 'contact_category', req.params.id)
      return reply.code(204).send()
    } catch (e) { return notReady(reply, e) }
  })

  /** Whether a number is already saved, so the form can say so before anything is overwritten. */
  app.get<{ Querystring: { phone?: string } }>('/contacts/lookup', { preHandler: staff }, async (req, reply) => {
    const tail = phoneTail(String(req.query.phone ?? '').slice(0, 30))
    if (tail.length < 7) return { contact: null }
    try {
      const r = await pool.query<Row>(`select ${COLS} from call_centre.contacts where phone_tail = $1`, [tail])
      return { contact: r.rows[0] ? toContact(r.rows[0]) : null }
    } catch (e) { return notReady(reply, e) }
  })

  app.get<{ Params: { id: string } }>('/contacts/:id', { preHandler: staff }, async (req, reply) => {
    if (!isId(req.params.id)) return reply.code(404).send({ error: 'Contact not found' })
    const me = req.session!.user
    try {
      const r = await pool.query<Row>(`${withCalls(2, 3)} where k.id = $1`, [req.params.id, me.role !== 'agent', me.id])
      return r.rows[0] ? toContact(r.rows[0]) : reply.code(404).send({ error: 'Contact not found' })
    } catch (e) { return notReady(reply, e) }
  })

  const INSERT = `insert into call_centre.contacts (name, phone, phone_tail, organisation, note, categories, station_id, sms_opt_out, sms_marketing_opt_in, sms_opt_in_at, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9::boolean,false),case when $9::boolean then now() end,$10)`

  /** Saving a number that is already in the book updates it, so one number never has two names. */
  app.post('/contacts', { preHandler: staff }, async (req, reply) => {
    const c = readContact(req.body)
    if (!c) return reply.code(400).send({ error: INVALID })
    try {
      const r = await pool.query<Row>(
        `${INSERT} on conflict (phone_tail) do update set name = excluded.name, phone = excluded.phone, organisation = excluded.organisation, note = excluded.note,
           categories = excluded.categories, station_id = excluded.station_id, sms_opt_out = excluded.sms_opt_out, updated_at = now(),
           sms_marketing_opt_in = coalesce($9::boolean, contacts.sms_marketing_opt_in),
           sms_opt_in_at = case when coalesce($9::boolean, contacts.sms_marketing_opt_in) then coalesce(contacts.sms_opt_in_at, now()) end
         returning ${COLS}`, [...values(c), req.session!.user.id])
      await auditAs(pool, req, 'contact.save', 'contact', r.rows[0]!.id)
      return reply.code(201).send(toContact(r.rows[0]!))
    } catch (e) { return notReady(reply, e) }
  })

  /** Many contacts at once, from a spreadsheet. Numbers already saved are left as they are. */
  app.post('/contacts/import', { preHandler: lead, bodyLimit: 262_144, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<ContactImportResult | void> => {
    const body = contactImportSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Send between 1 and 500 contacts at a time' })
    const result: ContactImportResult = { added: 0, existing: 0, invalid: 0 }
    try {
      for (const row of body.data.contacts) {
        const c = readContact(row)
        if (!c) { result.invalid++; continue }
        const r = await pool.query(`${INSERT} on conflict (phone_tail) do nothing returning id`, [...values(c), req.session!.user.id])
        if (r.rows.length) result.added++
        else {
          result.existing++
          // A sheet can record consent for people already saved. It never takes consent away.
          if (c.smsMarketingOptIn) await pool.query('update call_centre.contacts set sms_marketing_opt_in = true, sms_opt_in_at = coalesce(sms_opt_in_at, now()), updated_at = now() where phone_tail = $1 and not sms_marketing_opt_in', [c.tail])
        }
      }
      await auditAs(pool, req, 'contact.import', 'contact', 'import', { ...result })
      return result
    } catch (e) { return notReady(reply, e) }
  })

  /** Edit one contact, including its number. A number that belongs to someone else is refused, not merged. */
  app.put<{ Params: { id: string } }>('/contacts/:id', { preHandler: staff }, async (req, reply) => {
    if (!isId(req.params.id)) return reply.code(404).send({ error: 'Contact not found' })
    const c = readContact(req.body)
    if (!c) return reply.code(400).send({ error: INVALID })
    try {
      const taken = await pool.query<{ name: string }>('select name from call_centre.contacts where phone_tail = $1 and id <> $2', [c.tail, req.params.id])
      if (taken.rows[0]) return reply.code(409).send({ error: `That number is already saved as ${taken.rows[0].name}.` })
      const r = await pool.query<Row>(
        `update call_centre.contacts set name = $2, phone = $3, phone_tail = $4, organisation = $5, note = $6, categories = $7, station_id = $8, sms_opt_out = $9, updated_at = now(),
           sms_marketing_opt_in = coalesce($10::boolean, sms_marketing_opt_in),
           sms_opt_in_at = case when coalesce($10::boolean, sms_marketing_opt_in) then coalesce(sms_opt_in_at, now()) end
         where id = $1 returning ${COLS}`, [req.params.id, ...values(c)])
      if (!r.rows[0]) return reply.code(404).send({ error: 'Contact not found' })
      await auditAs(pool, req, 'contact.update', 'contact', req.params.id)
      return toContact(r.rows[0])
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return reply.code(409).send({ error: 'That number is already saved.' })
      return notReady(reply, e)
    }
  })

  app.delete<{ Params: { id: string } }>('/contacts/:id', { preHandler: lead }, async (req, reply) => {
    if (!isId(req.params.id)) return reply.code(404).send({ error: 'Contact not found' })
    try {
      const r = await pool.query('delete from call_centre.contacts where id = $1 returning id', [req.params.id])
      if (!r.rows.length) return reply.code(404).send({ error: 'Contact not found' })
      await auditAs(pool, req, 'contact.delete', 'contact', req.params.id)
      return reply.code(204).send()
    } catch (e) { return notReady(reply, e) }
  })

  /**
   * Call a number that need not belong to a Beverly customer. Opens an outbound call that the browser phone then dials;
   * the carrier only connects the number recorded here. Nigerian numbers only, to keep international charges off the bill.
   * The saved name is not copied onto the call: it is looked up when shown, so renaming or deleting a contact takes effect.
   */
  app.post('/calls/dial', { preHandler: caller, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply): Promise<PlacedCall | void> => {
    const body = dialSchema.safeParse(req.body)
    const phone = body.success ? toE164(body.data.phone) : ''
    if (!/^\+234\d{7,10}$/.test(phone)) return reply.code(422).send({ error: 'Enter a Nigerian phone number.' })
    const me = req.session!.user
    const r = await pool.query<{ id: string }>(
      `insert into call_centre.calls (at_session_id, direction, caller_number, queue, agent_crm_id, started_at, answered_at)
       select 'out-' || gen_random_uuid()::text, 'outbound', $2, 'outbound', $1, now(), now()
       where not exists (select 1 from call_centre.calls where agent_crm_id = $1 and ended_at is null)
       returning id`, [me.id, phone])
    const call = r.rows[0]
    if (!call) return reply.code(409).send({ error: 'You are already on a call. Wrap it up first.' })
    await pool.query(`update call_centre.agent_presence set status = 'busy' where agent_crm_id = $1`, [me.id])
    await auditAs(pool, req, 'call.dial', 'call', call.id)
    const name = (await callerNames(env, pool, [phone])).get(phoneTail(phone))?.name
    return reply.code(201).send({ callId: call.id, phone, name: name ?? phone })
  })
}
