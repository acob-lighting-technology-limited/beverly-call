import { NO_PHONE } from '../routing/pick-agent.js'
import type { FastifyPluginAsync } from 'fastify'
import { assignLanguagesSchema, setPresenceSchema, type LanguageCode, type PresenceRow, type PresenceStatus } from '@beverly-call/shared'
import type { AppDeps } from '../app.js'
import { requireCallTaker, requireRole } from '../auth/guards.js'
import { auditAs } from '../audit/audit-request.js'
import { PRESENCE_TTL_MS } from '../routing/pick-agent.js'

interface PresenceDbRow { agent_crm_id: string; name: string; status: PresenceStatus; languages: LanguageCode[]; skills: string[]; idle_since: Date; last_seen: Date }

/** Marks an admin's presence row. Without the 'vending' skill the router never picks it, and transfer lists skip it. */
export const ADMIN_SKILL = 'role:admin'
/** Marks a supervisor's presence row (they still take calls, so they keep 'vending'). Lets the case desk tell leads from agents when Beverly's staff directory is not readable. */
export const SUPERVISOR_SKILL = 'role:supervisor'

/** A device that has not been heard from for this long has lost the phone, and the next one to check in gets it. */
const DEVICE_TTL_MS = 90_000

/** Carrier client name for the agent's browser softphone. Letters and digits only: the carrier addresses it as <username>.<clientName>. */
export const clientNameFor = (agentId: string): string => `cc${agentId.replace(/[^A-Za-z0-9]/g, '').slice(0, 32)}`

/** Agent availability. The browser heartbeats this every ~30 s; a row not seen for 90 s counts as offline. */
export const presenceRoutes = ({ pool }: AppDeps): FastifyPluginAsync => async (app) => {
  const agent = requireCallTaker(pool)
  // Everyone signed in can set their own availability; only agents and supervisors take calls.
  const everyone = requireRole('agent', 'supervisor', 'admin')

  const assignments = async (): Promise<Record<string, LanguageCode[]>> => {
    const r = await pool.query<{ value: Record<string, LanguageCode[]> }>(`select value from call_centre.settings where key = 'agent_languages'`)
    return r.rows[0]?.value ?? {}
  }

  app.put<{ Params: { id: string } }>('/admin/agents/:id/languages', { preHandler: requireRole('admin') }, async (req, reply) => {
    const body = assignLanguagesSchema.safeParse(req.body)
    if (!body.success || !/^[A-Za-z0-9-]{1,64}$/.test(req.params.id)) return reply.code(400).send({ error: 'Invalid languages' })
    const { languages } = body.data
    // One statement per change, so two admins editing different agents do not overwrite each other.
    await pool.query(
      `insert into call_centre.settings (key, value, updated_by)
       values ('agent_languages', case when $2::jsonb is null then '{}'::jsonb else jsonb_build_object($1::text, $2::jsonb) end, $3)
       on conflict (key) do update set updated_by = excluded.updated_by, updated_at = now(),
         value = case when $2::jsonb is null then call_centre.settings.value - $1::text else call_centre.settings.value || excluded.value end`,
      [req.params.id, languages && JSON.stringify(languages), req.session!.user.id])
    // Applies to the next call, without waiting for the agent's heartbeat.
    if (languages) await pool.query('update call_centre.agent_presence set languages = $2::text[] where agent_crm_id = $1', [req.params.id, languages])
    await auditAs(pool, req, 'settings.update', 'settings', 'agent_languages')
    return reply.code(204).send()
  })

  app.put('/presence', { preHandler: everyone }, async (req, reply) => {
    const body = setPresenceSchema.safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'Invalid presence' })
    const me = req.session!.user
    // Every role is written explicitly, so a person whose Beverly role changed does not keep a stale marker.
    const adminSkills = me.role === 'admin' ? (body.data.takeCalls ? ['vending', ADMIN_SKILL] : [ADMIN_SKILL]) : me.role === 'supervisor' ? ['vending', SUPERVISOR_SKILL] : ['vending']
    /*
     * One phone per person. Every device signs in to the carrier under the same name, so two at once push each other off
     * and neither rings. The row remembers which device holds it, as 'dev:<id>:<last heard, ms>'. Another device is told
     * so and changes nothing, unless it claims the phone, which it cannot do in the middle of a call.
     */
    const { device, claim } = body.data
    if (device) {
      const held = await pool.query<{ status: PresenceStatus; languages: LanguageCode[]; skills: string[] }>('select status, languages, skills from call_centre.agent_presence where agent_crm_id = $1', [me.id])
      const row = held.rows[0]
      const [, owner, at] = row?.skills.find((s) => s.startsWith('dev:'))?.split(':') ?? []
      if (row && owner && owner !== device && Date.now() - Number(at) < DEVICE_TTL_MS && (!claim || row.status === 'busy')) {
        return reply.header('x-phone-here', '0').header('x-presence-status', row.status).header('x-presence-languages', row.languages.join(',')).code(204).send()
      }
      reply.header('x-phone-here', '1')
    }
    // A browser whose phone is not signed in cannot ring, so routing must pass it over.
    const skills = [...adminSkills, ...(body.data.phoneReady === false ? [NO_PHONE] : []), ...(device ? [`dev:${device}:${Date.now()}`] : [])]
    const assigned = (await assignments())[me.id]
    const languages = assigned ?? body.data.languages
    const r = await pool.query<{ status: PresenceStatus }>(
      `insert into call_centre.agent_presence (agent_crm_id, name, client_name, status, languages, skills, idle_since, last_seen)
       values ($1,$2,$3,$4,$5::text[], coalesce($6::text[], array['vending']::text[]), now(), now())
       on conflict (agent_crm_id) do update set
         name = excluded.name, client_name = excluded.client_name, languages = excluded.languages, last_seen = now(),
         skills = case when $6::text[] is null then call_centre.agent_presence.skills else $6::text[] end,
         idle_since = case when call_centre.agent_presence.status <> excluded.status and not (call_centre.agent_presence.status in ('busy','acw') and excluded.status = 'available') then now() else call_centre.agent_presence.idle_since end,
         -- an agent on a live call stays busy until wrap-up, whatever the browser reports (a central desk member can be heartbeating Break)
         status = case when call_centre.agent_presence.status in ('busy','acw') and excluded.status in ('available','break','away') then call_centre.agent_presence.status else excluded.status end
       returning status`,
      [me.id, me.name, clientNameFor(me.id), body.data.status, languages, skills])
    // The browser learns the status that actually applies (a person on a live call stays busy) without a second request.
    return reply.header('x-presence-status', r.rows[0]?.status ?? body.data.status)
      .header('x-presence-languages', languages.join(',')).header('x-languages-assigned', assigned ? '1' : '0').code(204).send()
  })

  app.delete('/presence', { preHandler: everyone }, async (req, reply) => {
    await pool.query('delete from call_centre.agent_presence where agent_crm_id = $1', [req.session!.user.id])
    return reply.code(204).send()
  })

  /** My own current row, so a reload or a second tab restores Break or Away instead of resetting to Available. 204 when I have none. */
  app.get('/presence/me', { preHandler: everyone }, async (req, reply) => {
    const r = await pool.query<{ status: PresenceStatus; languages: LanguageCode[]; last_seen: Date }>(
      'select status, languages, last_seen from call_centre.agent_presence where agent_crm_id = $1', [req.session!.user.id])
    const row = r.rows[0]
    if (!row || Date.now() - row.last_seen.getTime() > PRESENCE_TTL_MS) return reply.code(204).send()
    return { status: row.status, languages: row.languages, assigned: Boolean((await assignments())[req.session!.user.id]) }
  })

  /** Colleagues who can take a transfer right now (available and seen recently). Agents may not see the full roster. */
  app.get('/presence/available', { preHandler: agent }, async (req) => {
    const r = await pool.query<{ agent_crm_id: string; name: string; languages: LanguageCode[] }>(
      `select agent_crm_id, name, languages from call_centre.agent_presence
       where status = 'available' and agent_crm_id <> $1 and 'vending' = any(skills) and last_seen > now() - interval '90 seconds' order by idle_since`, [req.session!.user.id])
    return r.rows.map((x) => ({ agentId: x.agent_crm_id, name: x.name, languages: x.languages }))
  })

  app.get('/presence', { preHandler: requireRole('supervisor', 'admin') }, async (): Promise<PresenceRow[]> => {
    const r = await pool.query<PresenceDbRow>('select agent_crm_id, name, status, languages, skills, idle_since, last_seen from call_centre.agent_presence order by name')
    const now = Date.now()
    const set = await assignments()
    return r.rows.map((x) => ({
      agentId: x.agent_crm_id, name: x.name, status: x.status, languages: x.languages,
      sinceSeconds: Math.max(0, Math.round((now - x.idle_since.getTime()) / 1000)), online: now - x.last_seen.getTime() <= PRESENCE_TTL_MS,
      admin: x.skills.includes(ADMIN_SKILL), assigned: x.agent_crm_id in set,
      takesCalls: x.skills.includes('vending'), phoneReady: !x.skills.includes(NO_PHONE),
    }))
  })
}
