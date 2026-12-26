import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { smsAudienceSchema, smsCampaignInputSchema, SMS_MAX_RECIPIENTS, type SmsAudience, type SmsCampaign, type SmsCampaignDetail, type SmsPreview, smsMarketingOpen } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireRole } from '../auth/guards.js'
import { auditAs } from '../audit/audit-request.js'
import { phoneTail } from '../beverly/beverly-api.js'
import { createCarrier } from '../telephony/index.js'
import { toE164 } from '../telephony/provider.js'

/** How many texts one request sends, and how many of those at once. Small enough to finish well inside the host's time limit. */
const BATCH = 25
const AT_ONCE = 5

interface Person { phone: string; tail: string; name: string | null }
interface Resolved { people: Person[]; duplicates: number; optedOut: number; invalid: number; noConsent: number }

const notReady = (reply: FastifyReply, e: unknown): FastifyReply => {
  if (!['42P01', '42703'].includes((e as { code?: string }).code ?? '')) throw e
  return reply.code(503).send({ error: 'Bulk SMS is waiting for a database update.' })
}
const isId = (s: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
/** "{name}" in the message becomes the person's first name, or "Customer" when there is none. */
export const personalise = (body: string, name: string | null): string => body.replace(/\{name\}/gi, name?.trim().split(/\s+/)[0] || 'Customer')

/**
 * Bulk SMS for supervisors and admins. The message and the list of people are written down first, then sent in small
 * batches that the screen asks for one after another. Each person is claimed before their text goes, so pressing send
 * twice, or two people sending at once, never texts anyone twice.
 */
export const smsRoutes = ({ env, pool, fetchImpl, provider }: AppDeps): FastifyPluginAsync => async (app) => {
  const lead = requireRole('supervisor', 'admin')
  const carrier = provider ?? createCarrier(env, fetchImpl).provider

  const CLOSED = 'Marketing texts can only go out between 8am and 8pm. Try again then, or press Resume.'

  /** Everyone the chosen audience reaches, once each, without those who asked not to be texted. */
  async function resolve(a: SmsAudience): Promise<Resolved> {
    const candidates: { phone: string; name: string | null }[] = []
    const stations = a.stations.map((s) => s.toUpperCase())
    if (a.categories.length || a.contactStations.length) {
      const r = await pool.query<{ phone: string; name: string }>(
        `select phone, name from call_centre.contacts where categories && $1::text[] or station_id = any($2::text[]) order by lower(name)`,
        [a.categories, a.contactStations.map((s) => s.toUpperCase())])
      candidates.push(...r.rows)
    }
    if (stations.length) {
      // Beverly's own customers at these stations. Station-limited deployments cannot reach this list.
      if (env.BEVERLY_READ_MODE !== 'db' || env.CALL_STATION_SCOPE === 'on') throw Object.assign(new Error('Beverly customers cannot be listed by station here.'), { statusCode: 422 })
      // A customer's station is on the directory row, or only on their wallet meter: the same two places the station list comes from.
      const r = await pool.query<{ phone: string; name: string | null }>(
        `select distinct on (d.customer_id) d.phone, d.full_name as name from call_centre_read.directory d
         where d.phone is not null and (upper(d.station_id) = any($1::text[])
           or exists (select 1 from call_centre_read.customer_meters m where m.customer_id = d.customer_id and upper(m.station_id) = any($1::text[])))
         order by d.customer_id`, [stations])
      candidates.push(...r.rows)
    }
    candidates.push(...a.numbers.map((phone) => ({ phone, name: null })))

    const out = await pool.query<{ phone_tail: string }>('select phone_tail from call_centre.contacts where sms_opt_out')
    const blocked = new Set(out.rows.map((x) => x.phone_tail))
    // For marketing, only numbers saved as agreeing count. Everyone else is left out, however they were chosen.
    const agreed = a.kind === 'marketing'
      ? new Set((await pool.query<{ phone_tail: string }>('select phone_tail from call_centre.contacts where sms_marketing_opt_in')).rows.map((x) => x.phone_tail))
      : null
    const seen = new Map<string, Person>()
    const unasked = new Set<string>()
    let duplicates = 0, optedOut = 0, invalid = 0
    for (const c of candidates) {
      const phone = toE164(c.phone)
      const tail = phoneTail(phone)
      if (!/^\+234\d{10}$/.test(phone)) invalid++
      else if (blocked.has(tail)) optedOut++
      else if (agreed && !agreed.has(tail)) unasked.add(tail)
      else if (seen.has(tail)) duplicates++
      else seen.set(tail, { phone, tail, name: c.name })
    }
    return { people: [...seen.values()], duplicates, optedOut, invalid, noConsent: unasked.size }
  }

  app.post('/sms/preview', { preHandler: lead }, async (req, reply): Promise<SmsPreview | void> => {
    const body = smsAudienceSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Choose who to send to' })
    try {
      const r = await resolve(body.data)
      return { recipients: r.people.length, duplicates: r.duplicates, optedOut: r.optedOut, invalid: r.invalid, noConsent: r.noConsent, open: body.data.kind === 'service' || smsMarketingOpen(new Date()), sample: r.people.slice(0, 5).map((p) => ({ phone: p.phone, name: p.name })), limit: SMS_MAX_RECIPIENTS, ready: carrier.configured }
    } catch (e) { return notReady(reply, e) }
  })

  const SUMMARY = `select m.id, m.title, m.body, m.status, m.created_by_name, m.created_at,
      count(r.*) as total, count(*) filter (where r.status = 'sent') as sent, count(*) filter (where r.status = 'failed') as failed,
      count(*) filter (where r.status = 'queued') as queued
    from call_centre.sms_campaigns m left join call_centre.sms_recipients r on r.campaign_id = m.id`
  interface Row { id: string; title: string; body: string; status: SmsCampaign['status']; created_by_name: string; created_at: Date; total: string; sent: string; failed: string; queued: string }
  const toCampaign = (x: Row): SmsCampaign => ({ id: x.id, title: x.title, body: x.body, status: x.status, by: x.created_by_name, createdAt: x.created_at.toISOString(), total: Number(x.total), sent: Number(x.sent), failed: Number(x.failed), queued: Number(x.queued) })
  const campaign = async (id: string): Promise<SmsCampaign | null> => {
    const r = await pool.query<Row>(`${SUMMARY} where m.id = $1 group by m.id`, [id])
    return r.rows[0] ? toCampaign(r.rows[0]) : null
  }

  app.get('/sms/campaigns', { preHandler: lead }, async (_req, reply) => {
    try {
      const r = await pool.query<Row>(`${SUMMARY} group by m.id order by m.created_at desc limit 50`)
      return r.rows.map(toCampaign)
    } catch (e) { return notReady(reply, e) }
  })

  app.get<{ Params: { id: string } }>('/sms/campaigns/:id', { preHandler: lead }, async (req, reply): Promise<SmsCampaignDetail | void> => {
    if (!isId(req.params.id)) return reply.code(404).send({ error: 'Message not found' })
    try {
      const m = await campaign(req.params.id)
      if (!m) return reply.code(404).send({ error: 'Message not found' })
      // Problems first: they are what someone opens this to find.
      const r = await pool.query<{ phone: string; name: string | null; status: string; error: string | null }>(
        `select phone, name, status, error from call_centre.sms_recipients where campaign_id = $1
         order by case status when 'failed' then 0 when 'sending' then 1 when 'queued' then 2 else 3 end, name nulls last, phone limit 500`, [m.id])
      return { ...m, recipients: r.rows }
    } catch (e) { return notReady(reply, e) }
  })

  /** Writes the message down. Nothing is sent until /send is called. */
  app.post('/sms/campaigns', { preHandler: lead, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = smsCampaignInputSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Add a title, a message and who to send it to' })
    if (!carrier.configured) return reply.code(503).send({ error: 'SMS is not set up on the phone service yet.' })
    const { title, message, audience, expected } = body.data
    const me = req.session!.user
    if (audience.kind === 'marketing' && !smsMarketingOpen(new Date())) return reply.code(409).send({ error: CLOSED })
    try {
      const { people } = await resolve(audience)
      if (!people.length) return reply.code(422).send({ error: 'Nobody matches that choice.' })
      if (people.length > SMS_MAX_RECIPIENTS) return reply.code(422).send({ error: `That is ${people.length} people. Send to at most ${SMS_MAX_RECIPIENTS} at a time.` })
      // What the sender confirmed must be what goes out.
      if (people.length !== expected) return reply.code(409).send({ error: `The list changed: it is now ${people.length} people. Check it and send again.` })
      const client = await pool.connect()
      let id = ''
      try {
        await client.query('begin')
        const m = await client.query<{ id: string }>(
          'insert into call_centre.sms_campaigns (title, body, audience, created_by, created_by_name) values ($1,$2,$3,$4,$5) returning id',
          [title, message, JSON.stringify(audience), me.id, me.name])
        id = m.rows[0]!.id
        await client.query(
          `insert into call_centre.sms_recipients (campaign_id, phone, phone_tail, name)
           select $1, x.phone, x.tail, x.name from jsonb_to_recordset($2::jsonb) as x(phone text, tail text, name text)`, [id, JSON.stringify(people)])
        await client.query('commit')
      } catch (e) { await client.query('rollback'); throw e }
      finally { client.release() }
      await auditAs(pool, req, 'sms.bulk_create', 'sms_campaign', id, { recipients: people.length })
      return reply.code(201).send(await campaign(id))
    } catch (e) { return notReady(reply, e) }
  })

  /** Sends the next batch and says how far it has got. Call again while `queued` is above zero. */
  app.post<{ Params: { id: string } }>('/sms/campaigns/:id/send', { preHandler: lead, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!isId(req.params.id)) return reply.code(404).send({ error: 'Message not found' })
    if (!carrier.configured) return reply.code(503).send({ error: 'SMS is not set up on the phone service yet.' })
    try {
      const m = await campaign(req.params.id)
      if (!m) return reply.code(404).send({ error: 'Message not found' })
      if (m.status !== 'sending') return m
      // Messages written before there was a kind were not restricted.
      const marketing = (await pool.query<{ kind: string | null }>(`select audience->>'kind' as kind from call_centre.sms_campaigns where id = $1`, [m.id])).rows[0]?.kind === 'marketing'
      if (marketing && !smsMarketingOpen(new Date())) return reply.code(409).send({ error: CLOSED })
      const claim = await pool.query<{ id: string; phone: string; phone_tail: string; name: string | null }>(
        `update call_centre.sms_recipients set status = 'sending' where id in (
           select id from call_centre.sms_recipients where campaign_id = $1 and status = 'queued' order by id limit $2 for update skip locked)
         and status = 'queued' returning id, phone, phone_tail, name`, [m.id, BATCH])
      // Someone may have opted out since the list was written.
      const out = await pool.query<{ phone_tail: string }>('select phone_tail from call_centre.contacts where sms_opt_out and phone_tail = any($1)', [claim.rows.map((x) => x.phone_tail)])
      const blocked = new Set(out.rows.map((x) => x.phone_tail))
      const still = marketing
        ? new Set((await pool.query<{ phone_tail: string }>('select phone_tail from call_centre.contacts where sms_marketing_opt_in and phone_tail = any($1)', [claim.rows.map((x) => x.phone_tail)])).rows.map((x) => x.phone_tail))
        : null
      for (let i = 0; i < claim.rows.length; i += AT_ONCE) {
        await Promise.all(claim.rows.slice(i, i + AT_ONCE).map(async (p) => {
          if (blocked.has(p.phone_tail)) { await pool.query(`update call_centre.sms_recipients set status = 'skipped', error = 'Opted out' where id = $1`, [p.id]); return }
          if (still && !still.has(p.phone_tail)) { await pool.query(`update call_centre.sms_recipients set status = 'skipped', error = 'No marketing consent' where id = $1`, [p.id]); return }
          try {
            const r = await carrier.sendSms(p.phone, personalise(m.body, p.name))
            await pool.query(`update call_centre.sms_recipients set status = 'sent', provider_ref = $2, sent_at = now() where id = $1`, [p.id, r.ref])
          } catch (e) {
            await pool.query(`update call_centre.sms_recipients set status = 'failed', error = $2 where id = $1`, [p.id, (e instanceof Error ? e.message : 'Not sent').slice(0, 200)])
          }
        }))
      }
      await pool.query(
        `update call_centre.sms_campaigns set status = 'done', finished_at = now() where id = $1 and status = 'sending'
           and not exists (select 1 from call_centre.sms_recipients where campaign_id = $1 and status = 'queued')`, [m.id])
      return await campaign(m.id)
    } catch (e) { return notReady(reply, e) }
  })

  /** Puts the ones that failed back in the queue. */
  app.post<{ Params: { id: string } }>('/sms/campaigns/:id/retry', { preHandler: lead }, async (req, reply) => {
    if (!isId(req.params.id)) return reply.code(404).send({ error: 'Message not found' })
    try {
      const r = await pool.query(`update call_centre.sms_recipients set status = 'queued', error = null where campaign_id = $1 and status = 'failed' returning id`, [req.params.id])
      if (!r.rows.length) return reply.code(409).send({ error: 'Nothing failed on this message.' })
      await pool.query(`update call_centre.sms_campaigns set status = 'sending', finished_at = null where id = $1`, [req.params.id])
      await auditAs(pool, req, 'sms.bulk_retry', 'sms_campaign', req.params.id, { recipients: r.rows.length })
      return await campaign(req.params.id)
    } catch (e) { return notReady(reply, e) }
  })

  /** Stops what has not gone yet. Texts already sent cannot be recalled. */
  app.post<{ Params: { id: string } }>('/sms/campaigns/:id/cancel', { preHandler: lead }, async (req, reply) => {
    if (!isId(req.params.id)) return reply.code(404).send({ error: 'Message not found' })
    try {
      const r = await pool.query(`update call_centre.sms_campaigns set status = 'cancelled', finished_at = now() where id = $1 and status = 'sending' returning id`, [req.params.id])
      if (!r.rows.length) return reply.code(409).send({ error: 'This message has already finished.' })
      await pool.query(`update call_centre.sms_recipients set status = 'cancelled' where campaign_id = $1 and status = 'queued'`, [req.params.id])
      await auditAs(pool, req, 'sms.bulk_cancel', 'sms_campaign', req.params.id)
      return await campaign(req.params.id)
    } catch (e) { return notReady(reply, e) }
  })
}
