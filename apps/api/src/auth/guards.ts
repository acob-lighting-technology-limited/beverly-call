import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { Role } from '@beverly-call/shared'

/** preHandler factory: 401 when signed out, 403 when the role is not allowed. Server-side source of truth for access. */
export const requireRole = (...allowed: Role[]) => async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
  if (!req.session) return reply.code(401).send({ error: 'Signed out' })
  if (!allowed.includes(req.session.user.role)) return reply.code(403).send({ error: 'Not allowed' })
}

/** Agents and supervisors handle calls. An admin does too, but only while they have switched "take calls" on. */
export const requireCallTaker = (pool: Pool) => async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
  if (!req.session) return reply.code(401).send({ error: 'Signed out' })
  const { role, id } = req.session.user
  if (role === 'agent' || role === 'supervisor') return
  if (role === 'admin') {
    const r = await pool.query(`select 1 from call_centre.agent_presence where agent_crm_id = $1 and 'vending' = any(skills)`, [id])
    if (r.rowCount) return
  }
  return reply.code(403).send({ error: 'Not allowed' })
}
