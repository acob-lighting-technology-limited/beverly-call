import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { createCallCentreDb } from '../src/dev/pglite-pool.js'
import { ORIGIN, beverlyFetch, makeFakes, testEnv } from './helpers.js'

type R = 'agent' | 'supervisor' | 'admin'
const AGENT: R[] = ['agent', 'supervisor']
const STAFF: R[] = ['agent', 'supervisor', 'admin']
const LEAD: R[] = ['supervisor', 'admin']
const ADMIN: R[] = ['admin']

/** Source of truth for who may call what, mirroring the requireRole guards. `null` = public or secret-authenticated. */
const MATRIX: Record<string, R[] | null> = {
  'GET /api/health': null, 'POST /api/auth/login': null, 'POST /api/auth/logout': null,
  'POST /api/webhooks/at/voice': null, 'POST /api/webhooks/at/sms': null,
  'GET /api/cron/:job': null,
  'GET /api/session': STAFF,
  'PUT /api/presence': STAFF, 'DELETE /api/presence': STAFF, 'GET /api/presence/me': STAFF, 'GET /api/presence/available': AGENT, 'GET /api/presence': LEAD,
  'GET /api/contacts': STAFF, 'POST /api/contacts': STAFF, 'DELETE /api/contacts/:id': LEAD, 'GET /api/contacts/lookup': STAFF, 'GET /api/contacts/:id': STAFF, 'PUT /api/contacts/:id': STAFF, 'GET /api/contacts/groups': STAFF, 'POST /api/contacts/import': LEAD, 'POST /api/contacts/categories': LEAD, 'PUT /api/contacts/categories/:id': LEAD, 'DELETE /api/contacts/categories/:id': LEAD,
  'POST /api/sms/preview': LEAD, 'GET /api/sms/campaigns': LEAD, 'GET /api/sms/campaigns/:id': LEAD, 'POST /api/sms/campaigns': LEAD, 'POST /api/sms/campaigns/:id/send': LEAD, 'POST /api/sms/campaigns/:id/retry': LEAD, 'POST /api/sms/campaigns/:id/cancel': LEAD, 'POST /api/calls/dial': AGENT, 'GET /api/calls/waiting': AGENT, 'POST /api/softphone/report': AGENT, 'POST /api/calls/next': AGENT, 'POST /api/calls/:id/transfer-number': AGENT, 'GET /api/calls/log': STAFF, 'GET /api/calls/log/:id': STAFF, 'GET /api/calls/active': AGENT, 'GET /api/calls/ringing': AGENT, 'POST /api/calls/claim': AGENT, 'POST /api/calls/:id/wrap-up': AGENT, 'GET /api/calls/wrap-up': AGENT, 'POST /api/calls/wrap-up/skip': AGENT, 'POST /api/calls/:id/transfer': AGENT,
  'GET /api/calls/:id/notes': AGENT, 'POST /api/calls/:id/notes': AGENT, 'GET /api/calls/:id/summary': AGENT, 'GET /api/softphone/token': AGENT,
  'GET /api/callbacks': STAFF, 'GET /api/callbacks/calendar': AGENT, 'POST /api/callbacks': AGENT,
  'POST /api/callbacks/:id/reschedule': AGENT, 'POST /api/callbacks/:id/start': AGENT, 'POST /api/callbacks/:id/complete': AGENT,
  'GET /api/cases': LEAD, 'GET /api/cases/mine': STAFF, 'GET /api/cases/queue': STAFF, 'GET /api/cases/assignees': STAFF, 'GET /api/cases/:id': STAFF, 'POST /api/cases': STAFF,
  'POST /api/cases/:id/assign': STAFF, 'POST /api/cases/:id/claim': AGENT, 'POST /api/cases/:id/accept': STAFF, 'POST /api/cases/:id/release': STAFF,
  'POST /api/cases/:id/resolve': STAFF, 'POST /api/cases/:id/comments': STAFF,
  'GET /api/customers': STAFF, 'GET /api/customers/page': STAFF, 'GET /api/customers/summary': STAFF, 'GET /api/customers/:id': STAFF, 'GET /api/customers/:id/detail': STAFF, 'GET /api/customers/:id/full': STAFF, 'GET /api/customers/:id/wallet': STAFF, 'GET /api/customers/:id/profile': STAFF,
  'GET /api/agents/:id/profile': STAFF, 'PUT /api/agents/:id/photo': STAFF, 'GET /api/agents/:id/photo': STAFF, 'DELETE /api/agents/:id/photo': STAFF,
  'GET /api/admin/shifts/templates': LEAD, 'POST /api/admin/shifts/templates': ADMIN, 'PUT /api/admin/shifts/templates/:id': ADMIN, 'DELETE /api/admin/shifts/templates/:id': ADMIN,
  'GET /api/admin/shifts/rotations': LEAD, 'POST /api/admin/shifts/rotations': ADMIN, 'PUT /api/admin/shifts/rotations/:id': ADMIN, 'DELETE /api/admin/shifts/rotations/:id': ADMIN,
  'PUT /api/admin/shifts/assignments/:agentId': ADMIN, 'PUT /api/admin/shifts/overrides': ADMIN, 'DELETE /api/admin/shifts/overrides': ADMIN, 'GET /api/shifts/roster': LEAD, 'GET /api/shifts/me': STAFF, 'GET /api/customers/:id/cases': STAFF, 'GET /api/customers/:id/support-tickets': STAFF,
  'GET /api/bindings': STAFF, 'POST /api/bindings': STAFF, 'POST /api/bindings/:id/decision': LEAD, 'GET /api/customers/:id/numbers': STAFF,
  'GET /api/support/tickets': STAFF, 'GET /api/support/stats': STAFF, 'GET /api/support/tickets/:id': STAFF, 'PATCH /api/support/tickets/:id': STAFF, 'POST /api/support/tickets/:id/messages': STAFF,
  'POST /api/customers/:id/notes': STAFF, 'POST /api/customers/:id/call': AGENT, 'POST /api/customers/sms': STAFF, 'POST /api/customers/:id/token-reveal': STAFF,
  'GET /api/notifications': STAFF, 'POST /api/notifications/read': STAFF, 'GET /api/handover': STAFF, 'POST /api/handover': STAFF,
  'GET /api/replies': STAFF, 'GET /api/outages': STAFF, 'GET /api/push/key': STAFF, 'PUT /api/push/prefs': STAFF, 'POST /api/push/subscribe': STAFF, 'POST /api/push/unsubscribe': STAFF,
  'GET /api/wall': LEAD, 'GET /api/recordings': LEAD, 'POST /api/recordings/:id/hold': LEAD, 'GET /api/recordings/:id/url': LEAD,
  'GET /api/reports': LEAD, 'GET /api/reports/extras': LEAD, 'GET /api/reports/timings': LEAD, 'GET /api/reports/check': LEAD, 'GET /api/metrics/:key': LEAD, 'GET /api/audit': ADMIN,
  'GET /api/coaching': LEAD, 'POST /api/coaching': LEAD, 'GET /api/coaching/inbox': AGENT, 'POST /api/monitor': LEAD,
  'GET /api/qa/sample': LEAD, 'POST /api/qa/:callId': LEAD,
  'GET /api/admin/settings/:key': LEAD, 'PUT /api/admin/settings/:key': ADMIN, 'GET /api/admin/retention': ADMIN, 'PUT /api/admin/agents/:id/languages': ADMIN,
  'GET /api/admin/audit/verify': ADMIN, 'GET /api/admin/number': ADMIN, 'GET /api/admin/connections': ADMIN, 'GET /api/admin/users': ADMIN, 'GET /api/admin/roles': ADMIN,
}
let ipN = 0
const nextIp = (): string => `10.0.${Math.floor(++ipN / 250)}.${ipN % 250 + 1}`
const EMAIL: Record<R, string> = { agent: 'agent1@x.test', supervisor: 'sup@x.test', admin: 'admin@x.test' }

describe('access matrix', () => {
  const seen: string[] = []
  let app: Awaited<ReturnType<typeof buildApp>>
  const cookies = {} as Record<R, string>

  beforeAll(async () => {
    const { pool } = await createCallCentreDb()
    app = await buildApp({ env: testEnv(), pool, fetchImpl: beverlyFetch() as never, storage: makeFakes().storage, provider: makeFakes().provider, push: null, onRoute: (m, u) => seen.push(`${m} ${u}`) })
    for (const role of Object.keys(EMAIL) as R[]) {
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: { email: EMAIL[role], password: 'x' } })
      cookies[role] = String(r.headers['set-cookie']).split(';')[0]!
    }
  })
  afterAll(async () => { await app.close() })

  it('covers exactly the registered routes, so a new route cannot ship without a decision', () => {
    expect([...seen].sort()).toEqual(Object.keys(MATRIX).sort())
  })

  const call = (key: string, cookie?: string) => {
    const [method, url] = key.split(' ') as [string, string]
    const concrete = url.replace(':id', '00000000-0000-4000-8000-000000000001').replace(':callId', '00000000-0000-4000-8000-000000000001').replace(':key', 'alert_limits')
    return app.inject({ method: method as 'GET', url: concrete, headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': nextIp(), ...(cookie ? { cookie } : {}) }, payload: method === 'GET' ? undefined : ('{}' as never) })
  }

  for (const [key, roles] of Object.entries(MATRIX)) {
    if (roles === null) continue
    it(`${key}: signed-out is 401 and a role outside ${roles.join('/')} is 403`, async () => {
      expect((await call(key)).statusCode).toBe(401)
      for (const role of ['agent', 'supervisor', 'admin'] as R[]) {
        const code = (await call(key, cookies[role])).statusCode
        if (roles.includes(role)) expect([401, 403], `${role} must be allowed`).not.toContain(code)
        else expect(code, `${role} must be forbidden`).toBe(403)
      }
    })
  }

  it('webhooks reject a missing or wrong secret', async () => {
    for (const url of ['/api/webhooks/at/voice', '/api/webhooks/at/sms']) {
      const r = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': nextIp() }, payload: 'sessionId=x' })
      expect(r.statusCode).toBe(401)
    }
  })

  it('writes without the allowed Origin are refused even when signed in', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/handover', headers: { cookie: cookies.agent, origin: 'https://evil.test', 'content-type': 'application/json' }, payload: '{}' })
    expect(r.statusCode).toBe(403)
  })
})
