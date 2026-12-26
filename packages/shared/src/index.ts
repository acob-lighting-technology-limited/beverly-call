/**
 * Contracts shared by apps/web and apps/api. Single source of truth for DTO shapes:
 * the API validates with these schemas, the web app consumes the inferred types.
 */
import { z } from 'zod'
import { caseEventSchema } from './desk.js'

export const roleSchema = z.enum(['agent', 'supervisor', 'admin'])
export type Role = z.infer<typeof roleSchema>

export const screenIdSchema = z.enum(['log', 'contacts', 'call', 'cb', 'tix', 'cust', 'sms', 'bind', 'wall', 'cases', 'rec', 'rep', 'admin'])
export type ScreenId = z.infer<typeof screenIdSchema>

export const sessionUserSchema = z.object({ id: z.string().min(1), name: z.string().min(1), role: roleSchema, photoVersion: z.string().nullable().optional() })
export type SessionUser = z.infer<typeof sessionUserSchema>

export const loginRequestSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(256) })
export type LoginRequest = z.infer<typeof loginRequestSchema>

export const caseStateSchema = z.enum(['Overdue', 'Working', 'New', 'Done'])
export type CaseState = z.infer<typeof caseStateSchema>

/** `at` is the time of day for display; `ts` is the full timestamp, for ordering the activity feed across days. */
export const caseCommentSchema = z.object({ by: z.string(), text: z.string(), at: z.string(), ts: z.string().default('') })
export type CaseComment = z.infer<typeof caseCommentSchema>

export const supportCaseSchema = z.object({
  id: z.string(),
  issue: z.string(),
  by: z.string(),
  agentId: z.string().nullable(),
  slaMinutes: z.number().int(),
  state: caseStateSchema,
  customer: z.string(),
  amount: z.number().nonnegative(),
  comments: z.array(caseCommentSchema),
  /** Who raised the case. `by` and `agentId` are who holds it now; they are different people once a case is handed on. */
  raisedById: z.string().nullable().default(null),
  raisedBy: z.string().default(''),
  priority: z.string().default('MEDIUM'),
  /** The holder has started working on it. */
  accepted: z.boolean().default(false),
  assignedAt: z.string().nullable().default(null),
  /** Hand-overs and acknowledgements, oldest first. */
  events: z.array(caseEventSchema).default([]),
})
export type SupportCase = z.infer<typeof supportCaseSchema>

export const addCommentSchema = z.object({ text: z.string().trim().min(1).max(1000) })
export const resolveCaseSchema = z.object({ note: z.string().trim().min(1).max(1000) })

export const callbackSchema = z.object({
  id: z.string(), time: z.string(), name: z.string(), language: z.string(),
  status: z.enum(['Overdue', 'Due', 'Later']),
})
export type Callback = z.infer<typeof callbackSchema>

export const wrapUpSchema = z.object({
  outcome: z.enum(['Resolved on the call', 'Escalated to wallet staff', 'Callback needed', 'Customer dropped', 'No answer']),
  notes: z.string().max(2000).default(''),
})

/* ---- Monitor, review, customers, admin ---- */
export const wallSchema = z.object({
  activeCalls: z.number().int(), waitingCallbacks: z.number().int(), overdueCases: z.number().int(), openCases: z.number().int(),
  longestWaitSeconds: z.number().int(), abandonedPct: z.number(), serviceLevelPct: z.number().int(),
  calls: z.array(z.object({ id: z.string(), agentId: z.string(), agentName: z.string(), caller: z.string(), callerName: z.string().nullish(), seconds: z.number().int() })),
  hourly: z.array(z.number().int()),
  alerts: z.array(z.string()),
})
export type WallSnapshot = z.infer<typeof wallSchema>

export const recordingSchema = z.object({
  id: z.string(), date: z.string(), caller: z.string(), agentId: z.string(), seconds: z.number().int(),
  expiresAt: z.string().nullable(), legalHold: z.boolean(),
  /** The agent's display name from Beverly's staff directory, when known. */
  agentName: z.string().nullish(),
  /** Who the number belongs to, when known. */
  callerName: z.string().nullish(),
  /** False while the file is still being copied from the carrier. */
  saved: z.boolean().default(true),
  voicemail: z.boolean().default(false),
})
export type Recording = z.infer<typeof recordingSchema>

export const reportRangeSchema = z.enum(['1', '7', '30'])
export type ReportRange = z.infer<typeof reportRangeSchema>
/** `available` is false until the timing columns have been added to the database. */
export interface StageTime { calls: number; avgSeconds: number | null }
export interface Timings { available: boolean; menu: StageTime; hold: StageTime; ringing: StageTime; leftHoldWithoutAgent: number }
export const reportSchema = z.object({
  calls: z.number().int(), avgHandleSeconds: z.number().int(), firstCallResolvedPct: z.number().int(),
  buckets: z.array(z.object({ label: z.string(), calls: z.number().int() })),
  topIssues: z.array(z.object({ issue: z.string(), count: z.number().int() })),
})
export type Report = z.infer<typeof reportSchema>

export const customerSchema = z.object({
  id: z.string(), name: z.string(), meter: z.string(), phone: z.string(), area: z.string(),
  accountType: z.string(), balance: z.number().nullable(),
  accountNo: z.string().optional(), tariff: z.string().optional(),
})
export type Customer = z.infer<typeof customerSchema>

/**
 * The customer directory is large (thousands), so it is paged, filtered and counted on the server. Filters, totals and the summary
 * tiles always describe the whole directory, never just the rows already loaded.
 */
export const CUSTOMER_PAGE_SIZE = 50
export const CUSTOMER_MAX_PAGE_SIZE = 100
/** A prepaid wallet below this many naira counts as "low". One definition for the API filter, the totals and the screen. */
export const LOW_WALLET_NAIRA = 1500
export const CUSTOMER_KINDS = ['all', 'prepaid', 'postpaid', 'low'] as const
export type CustomerKind = (typeof CUSTOMER_KINDS)[number]
export const customerPageQuerySchema = z.object({
  q: z.string().trim().max(64).default(''),
  limit: z.coerce.number().int().min(1).max(CUSTOMER_MAX_PAGE_SIZE).default(CUSTOMER_PAGE_SIZE),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  kind: z.enum(CUSTOMER_KINDS).default('all'),
  /** Comma-separated station names, e.g. "KANO-NORTH,IKEJA" */
  area: z.string().max(400).default('').transform((v) => v.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean).slice(0, 20)),
})
export type CustomerPageQuery = z.infer<typeof customerPageQuerySchema>
export const customerPageSchema = z.object({ customers: z.array(customerSchema), total: z.number().int(), offset: z.number().int(), limit: z.number().int() })
export type CustomerPage = z.infer<typeof customerPageSchema>
export const customerSummarySchema = z.object({ total: z.number().int(), prepaid: z.number().int(), postpaid: z.number().int(), low: z.number().int(), areas: z.array(z.string()) })
export type CustomerSummary = z.infer<typeof customerSummarySchema>

export const auditRowSchema = z.object({ seq: z.number().int(), at: z.string(), actorRole: z.string(), action: z.string(), entity: z.string(), entityId: z.string() })
export type AuditRow = z.infer<typeof auditRowSchema>
/** Audit log paging: server-side, so the whole hash-chained log can be browsed, not just the latest rows. */
export const AUDIT_PAGE_SIZES = [10, 25, 50, 100] as const
export const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().refine((n) => (AUDIT_PAGE_SIZES as readonly number[]).includes(n), 'pageSize must be 10, 25, 50 or 100').default(25),
  q: z.string().trim().max(60).optional(),
})
export const auditPageSchema = z.object({ rows: z.array(auditRowSchema), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })
export type AuditPage = z.infer<typeof auditPageSchema>

/* ---- Admin settings, retention, customer detail ---- */
export const alertLimitsSchema = z.object({
  longestWaitSeconds: z.number().int().min(20).max(180),
  abandonRatePct: z.number().int().min(1).max(15),
  creditDays: z.number().int().min(1).max(14),
})
export type AlertLimits = z.infer<typeof alertLimitsSchema>
export const DEFAULT_ALERT_LIMITS: AlertLimits = { longestWaitSeconds: 60, abandonRatePct: 5, creditDays: 7 }

/** When incoming calls are turned away unanswered and called back, so the menu and the wait are never paid for. */
/** `central` is the central desk: people who are rung first whatever their status, and whatever language the caller chose. */
/** Who a call rings: one agent at a time, or everyone at once with the first to answer taking it. */
export const ringSchema = z.object({
  mode: z.enum(['one', 'all']),
  onBreak: z.boolean(),
  onAway: z.boolean(),
  language: z.enum(['required', 'preferred', 'ignore']),
  /** Empty means everyone who takes calls. */
  members: z.array(z.string().min(1).max(64)).max(100),
})
export type RingSettings = z.infer<typeof ringSchema>
export const DEFAULT_RING: RingSettings = { mode: 'one', onBreak: true, onAway: true, language: 'preferred', members: [] }
export const callBackSchema = z.object({ mode: z.enum(['off', 'no_agent', 'always']), central: z.array(z.string().min(1).max(64)).max(20).default([]), ring: ringSchema.default(DEFAULT_RING), announceOutages: z.boolean().default(true) })
export type CallBack = z.infer<typeof callBackSchema>
export type CallBackMode = z.infer<typeof callBackSchema>['mode']
export const DEFAULT_CALL_BACK: z.infer<typeof callBackSchema> = { mode: 'off', central: [], ring: DEFAULT_RING, announceOutages: true }

export const callFlowStepSchema = z.object({ id: z.string().min(1).max(32), title: z.string().min(1).max(40), detail: z.string().max(80) })
export const callFlowSchema = z.array(callFlowStepSchema).min(1).max(12)
export type CallFlowStep = z.infer<typeof callFlowStepSchema>
export const DEFAULT_CALL_FLOW: CallFlowStep[] = [
  { id: 'welcome', title: 'Welcome', detail: 'Recording notice' },
  { id: 'language', title: 'Language', detail: 'EN HA YO IG PCM' },
  { id: 'menu', title: 'Menu', detail: 'Token, Wallet, Vendor, Agent' },
  { id: 'queue', title: 'Queue', detail: 'Topic and language' },
  { id: 'noagent', title: 'No agent', detail: 'Offer callback' },
]

export const retentionSchema = z.object({
  lastRunAt: z.string().nullable(), lastDeleted: z.number().int(), lastHeld: z.number().int(), lastFailed: z.number().int(),
  pendingPurge: z.number().int(), retentionDays: z.number().int().nullable(),
})
export type RetentionStatus = z.infer<typeof retentionSchema>

export const purchaseSchema = z.object({
  id: z.string(), at: z.string(), amount: z.number(), status: z.string(), tokenMasked: z.string(),
})
export type Purchase = z.infer<typeof purchaseSchema>

export const customerTicketSchema = z.object({ ref: z.string(), category: z.string(), status: z.string(), createdAt: z.string() })
export const customerDetailSchema = z.object({
  meters: z.array(z.string()),
  purchases: z.array(purchaseSchema), tickets: z.array(customerTicketSchema),
})
export type CustomerDetail = z.infer<typeof customerDetailSchema>

export * from './desk.js'
export * from './phone-menu.js'

/** What the analytics are built on, and whether the call records behind them are sound. Shown under the numbers. */
export const dataCheckSchema = z.object({
  timezone: z.string(), now: z.string(), periodStart: z.string(), latestCallAt: z.string().nullable(),
  issues: z.array(z.object({ id: z.string(), label: z.string(), count: z.number().int() })),
})
export type DataCheck = z.infer<typeof dataCheckSchema>
