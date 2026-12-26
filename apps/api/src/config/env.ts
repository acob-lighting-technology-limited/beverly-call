import { z } from 'zod'

/** All configuration comes from the environment. Secrets are never hard-coded or committed. */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8787),
  /** Pooler URL for the least-privilege `beverly_call_api` role (call_centre schema only). */
  DATABASE_URL: z.string().url(),
  /** Beverly's Supabase project used for staff sign-on. */
  BEVERLY_AUTH_URL: z.string().url(),
  BEVERLY_AUTH_ANON_KEY: z.string().min(1),
  /** Beverly admin API base, called with each agent's own bearer token. */
  BEVERLY_API_URL: z.string().url(),
  /** Where Beverly data is read from: the read-only database views (default) or Beverly's admin API with the agent's token. */
  BEVERLY_READ_MODE: z.enum(['db', 'api']).default('db'),
  /** off (default): the call centre serves every station and finds customers through the CRM directory. on: agents only see their own stations. */
  CALL_STATION_SCOPE: z.enum(['on', 'off']).default('off'),
  /** PEM file (path) or inline PEM that signs the database server certificate. Verification stays on. Supabase: certs/supabase-ca.pem. */
  DATABASE_SSL_CA: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  /** Requests allowed per minute per client address across the whole API (per function instance on Vercel). */
  API_RATE_LIMIT: z.coerce.number().int().min(10).max(1_000_000).default(120),
  /** Sign-in attempts allowed per minute per IP. */
  LOGIN_RATE_LIMIT: z.coerce.number().int().min(1).max(10000).default(8),
  SESSION_TTL_MINUTES: z.coerce.number().int().min(5).max(720).default(480),
  ALLOWED_ORIGIN: z.string().url(),
  /** Reverse proxies in front of the API whose X-Forwarded-For is trusted (Vercel rewrite = 1). 0 trusts none and uses the socket address. Never trust more hops than you run: clients could spoof their IP and dodge the rate limits. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /** Shared secret Africa's Talking sends on voice webhooks. Webhooks are refused when unset. */
  AT_WEBHOOK_SECRET: z.string().min(16).optional(),
  PROMPT_AUDIO_URL: z.string().url().optional(),
  PROMPT_AUDIO_FILES: z.string().optional(),
  /** Supabase Storage for recordings. Playback and purge are refused when unset. */
  RECORDINGS_STORAGE_URL: z.string().url().optional(),
  RECORDINGS_STORAGE_KEY: z.string().min(1).optional(),
  /** Recordings in a Microsoft SharePoint document library through Microsoft Graph (preferred when all four are set). The app needs Sites.ReadWrite.All, or Sites.Selected with write access to this site. */
  AZURE_TENANT_ID: z.string().min(1).optional(),
  AZURE_CLIENT_ID: z.string().min(1).optional(),
  AZURE_CLIENT_SECRET: z.string().min(1).optional(),
  SHAREPOINT_SITE_ID: z.string().min(1).optional(),
  /** Africa's Talking REST credentials (SMS, outbound calls, WebRTC tokens). Features degrade cleanly when unset. */
  AT_API_KEY: z.string().min(1).optional(),
  AT_USERNAME: z.string().min(1).optional(),
  AT_VIRTUAL_NUMBER: z.string().min(5).optional(),
  /** Which carrier handles voice (and SMS unless SMS_PROVIDER says otherwise). Default africastalking. */
  TELEPHONY_PROVIDER: z.enum(['africastalking', 'jambonz']).default('africastalking'),
  /** Send texts through a different carrier than voice, for example when voice runs on Jambonz. */
  SMS_PROVIDER: z.enum(['africastalking', 'infobip']).optional(),
  /** Shared secret any carrier sends on callbacks. Falls back to AT_WEBHOOK_SECRET. */
  CARRIER_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** Jambonz REST API and the SIP domain agent softphones register on. */
  JAMBONZ_API_URL: z.string().url().optional(),
  JAMBONZ_ACCOUNT_SID: z.string().min(1).optional(),
  JAMBONZ_API_KEY: z.string().min(1).optional(),
  JAMBONZ_APPLICATION_SID: z.string().min(1).optional(),
  JAMBONZ_AGENT_DOMAIN: z.string().min(1).optional(),
  /** Infobip SMS (base URL such as https://xxxxx.api.infobip.com). */
  INFOBIP_BASE_URL: z.string().url().optional(),
  INFOBIP_API_KEY: z.string().min(1).optional(),
  INFOBIP_SENDER: z.string().min(1).max(16).optional(),
  /** Public base URL of this API, used to build carrier callback URLs. */
  API_PUBLIC_URL: z.string().url().optional(),
  /** Web Push (VAPID). Push alerts are disabled when unset. */
  VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  VAPID_SUBJECT: z.string().min(1).default('mailto:ops@example.com'),
  /** Bearer secret for GET /api/cron/:job (Vercel Cron sends it automatically when this is set as a project env var). 16+ chars. Cron endpoints are refused when unset. */
  CRON_SECRET: z.string().min(16).optional(),
  /** How long recordings are kept: 'never' (default, recordings are kept forever and the purge job deletes nothing) or a number of days. Parsed to null when never. */
  /** Hosts a carrier recording may be copied from, comma separated. Each also allows its subdomains. */
  RECORDING_SOURCE_HOSTS: z.string().default('africastalking.com').transform((v) => v.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)),
  RECORDING_RETENTION_DAYS: z.union([z.literal('never'), z.coerce.number().int().min(1).max(3650)]).default('never').transform((v) => (v === 'never' ? null : v)),
})
export type Env = z.infer<typeof envSchema>

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source)
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ')
    throw new Error(`Invalid environment: ${fields}`)
  }
  return parsed.data
}
