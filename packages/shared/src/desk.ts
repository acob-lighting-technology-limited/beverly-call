/**
 * Contracts for the call desk: presence, routing, case creation, callbacks, supervision, inbox,
 * customer actions, metrics and admin. Imported by both apps through the package index.
 */
import { z } from 'zod'

/* ---- Languages and presence ---- */
export const languageSchema = z.enum(['en', 'ha', 'yo', 'ig', 'pcm'])
export type LanguageCode = z.infer<typeof languageSchema>
export const LANGUAGE_NAMES: Record<LanguageCode, string> = { en: 'English', ha: 'Hausa', yo: 'Yoruba', ig: 'Igbo', pcm: 'Pidgin' }

export const presenceStatusSchema = z.enum(['available', 'busy', 'acw', 'break', 'away'])
export type PresenceStatus = z.infer<typeof presenceStatusSchema>
/** What a person can set for themselves. Busy and wrap-up are set by the server from the live call, never by the browser. */
export const selfPresenceStatusSchema = z.enum(['available', 'break', 'away'])
export type SelfPresenceStatus = z.infer<typeof selfPresenceStatusSchema>
export const setPresenceSchema = z.object({
  status: selfPresenceStatusSchema,
  languages: z.array(languageSchema).min(1).max(5).default(['en']),
  clientName: z.string().min(1).max(64).optional(),
  /** Admins only: whether to be rung like an agent. */
  takeCalls: z.boolean().optional(),
  /** Whether this browser's phone is signed in to the carrier and can ring. */
  phoneReady: z.boolean().optional(),
  /** This tab or app window. Only one of a person's devices holds the phone at a time. */
  device: z.string().regex(/^[A-Za-z0-9-]{8,40}$/).optional(),
  /** Take the phone over to this device: sent when the app is opened and on "Use this device". */
  claim: z.boolean().optional(),
})
/** An admin sets an agent's call languages; null hands the choice back to the agent. */
export const assignLanguagesSchema = z.object({ languages: z.array(languageSchema).min(1).max(5).nullable() })
export const presenceRowSchema = z.object({
  /** True when an admin set the languages, so the agent cannot change them. */
  assigned: z.boolean().optional(),
  agentId: z.string(), name: z.string(), status: presenceStatusSchema, languages: z.array(languageSchema),
  sinceSeconds: z.number().int(), online: z.boolean(),
  /** Admins can set a status too, but are never routed calls and are not counted as agents. */
  admin: z.boolean().default(false),
  /** Rung for calls: everyone but an admin who has not switched it on. */
  takesCalls: z.boolean().optional(),
  /** False when their browser phone is not signed in, so calls pass them over. */
  phoneReady: z.boolean().optional(),
})
export type PresenceRow = z.infer<typeof presenceRowSchema>

/* ---- Active call ---- */
export const activeCallSchema = z.object({
  id: z.string(), name: z.string(), number: z.string(), startedAt: z.string(), language: languageSchema,
  customer: z.object({ id: z.string(), name: z.string(), meter: z.string(), balance: z.number().nullable() }).nullable(),
  openTickets: z.number().int(), outage: z.string().nullable(),
  /** An outbound call was started by the agent (click to call); it is not recorded by the carrier. */
  direction: z.enum(['inbound', 'outbound']).default('inbound'),
  /** Whether the carrier records this call once the audio is connected. Calls taken from the hold queue are not. */
  recorded: z.boolean().default(true),
  /** Outgoing calls only: when the carrier reported the person picking up. */
  answeredAt: z.string().nullable().optional(),
  /** The carrier has ended the call, whether or not the browser was told. */
  lineEnded: z.boolean().optional(),
  /** Set when this number is in the contact book. */
  contactId: z.string().nullable().optional(),
})
export type ActiveCall = z.infer<typeof activeCallSchema>
/** I am held in wrap-up with no call on screen: the last call still to be written up, if there is one. */
export type PendingWrapUp = { pending: boolean; call: { id: string; number: string; name?: string | null } | null }
/** Answer to "call this customer": the call now open on the agent's call screen, and the number to dial on their own phone or dialler. */
export const placedCallSchema = z.object({ callId: z.string(), phone: z.string(), name: z.string() })
export type PlacedCall = z.infer<typeof placedCallSchema>
export const transferSchema = z.object({ toAgentId: z.string().min(1).max(64), warm: z.boolean().default(false) })
export const noteSchema = z.object({ text: z.string().trim().min(1).max(1000) })
export const callNoteSchema = z.object({ by: z.string(), text: z.string(), at: z.string() })
export type CallNote = z.infer<typeof callNoteSchema>

/* ---- Cases ---- */
export const caseCategorySchema = z.enum(['token_not_received', 'wallet_debited_no_token', 'meter_rejected_token', 'wrong_meter_credited', 'hardware_fault', 'meter_tamper', 'billing_dispute', 'other'])
export type CaseCategory = z.infer<typeof caseCategorySchema>
export const CASE_SLA_MINUTES: Record<CaseCategory, number> = {
  token_not_received: 60, wallet_debited_no_token: 45, meter_rejected_token: 90, wrong_meter_credited: 120,
  hardware_fault: 240, meter_tamper: 120, billing_dispute: 480, other: 480,
}
export const createCaseSchema = z.object({
  category: caseCategorySchema,
  priority: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
  customerRef: z.string().min(1).max(64),
  customerPhone: z.string().max(32).optional(),
  meterNumber: z.string().max(32).optional(),
  callId: z.string().uuid().optional(),
  amountNgn: z.number().nonnegative().max(100_000_000).default(0),
  notes: z.string().max(1000).optional(),
  /** Who should hold the case: omitted = the person opening it, null = the queue (anyone can take it), or a Beverly Call agent or supervisor. */
  assigneeId: z.string().min(1).max(64).nullable().optional(),
})
export type CreateCase = z.infer<typeof createCaseSchema>
/** Hand a case to an agent or supervisor. A lead can do this at any time; the person holding a case can hand it on. */
export const assignCaseSchema = z.object({ agentId: z.string().min(1).max(64), note: z.string().trim().max(500).optional() })
export const releaseCaseSchema = z.object({ note: z.string().trim().max(500).optional() })

/** The people a case can be given to, with whether they are around and how much they already hold. */
export const assigneeSchema = z.object({
  id: z.string(), name: z.string(), role: z.enum(['agent', 'supervisor']),
  presence: z.enum(['available', 'busy', 'acw', 'break', 'away', 'offline']), openCases: z.number().int(),
})
export type Assignee = z.infer<typeof assigneeSchema>
export const caseEventKindSchema = z.enum(['opened', 'assigned', 'reassigned', 'claimed', 'accepted', 'released'])
export const caseEventSchema = z.object({ kind: caseEventKindSchema, by: z.string(), text: z.string(), at: z.string(), ts: z.string().default('') })
export type CaseEvent = z.infer<typeof caseEventSchema>

export const tokenRevealSchema = z.object({
  purchaseId: z.string().min(1).max(64),
  verified: z.object({ name: z.literal(true), meter: z.literal(true), lastVend: z.literal(true) }),
  reason: z.enum(['Customer asked for the token', 'Resend failed', 'Verified by supervisor']),
})

/* ---- Callbacks ---- */
export const rescheduleSchema = z.object({
  minutes: z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(1440)]),
  lastOutcome: z.enum(['No answer', 'Line busy', 'Wrong number', 'Customer asked for later']),
  note: z.string().max(500).default(''),
})
export const createCallbackSchema = z.object({
  phone: z.string().min(5).max(32), customerRef: z.string().max(64).optional(), language: languageSchema.default('en'),
  reason: z.string().max(300).optional(), minutes: z.number().int().min(0).max(10080).default(30),
})
export const callbackFullSchema = z.object({
  id: z.string(), time: z.string(), name: z.string(), language: z.string(), status: z.enum(['Overdue', 'Due', 'Later']),
  phone: z.string(), reason: z.string().nullable(), attempts: z.number().int(), scheduledFor: z.string(),
  lastOutcome: z.string().nullable(), note: z.string().nullable(),
})
export type CallbackFull = z.infer<typeof callbackFullSchema>

/* ---- Supervision ---- */
export const monitorSchema = z.object({ mode: z.enum(['listen', 'whisper', 'barge', 'end']), agentId: z.string().min(1).max(64) })
export const coachSchema = z.object({ agentId: z.string().min(1).max(64), text: z.string().trim().min(1).max(300) })
export const coachingEntrySchema = z.object({ at: z.string(), text: z.string(), agentId: z.string(), agentName: z.string().optional() })
export type CoachingEntry = z.infer<typeof coachingEntrySchema>
export const qaSchema = z.object({ score: z.number().int().min(0).max(100), notes: z.string().max(500).default('') })
export const qaSampleSchema = z.array(z.object({ callId: z.string(), at: z.string(), agentId: z.string(), score: z.number().int().nullable() }))
export type QaSample = z.infer<typeof qaSampleSchema>

/* ---- Inbox ---- */
export const notificationSchema = z.object({
  key: z.string(), category: z.enum(['esc', 'cb', 'sys']), tone: z.enum(['bad', 'ye', 'ok', 'vi']),
  title: z.string(), body: z.string(), link: z.string().nullable(), at: z.string(), unread: z.boolean(),
})
export type AppNotification = z.infer<typeof notificationSchema>
export const handoverSchema = z.object({ body: z.string().trim().min(1).max(2000) })
export const handoverViewSchema = z.object({ latest: z.object({ by: z.string(), body: z.string(), at: z.string() }).nullable() })
export type HandoverView = z.infer<typeof handoverViewSchema>
export const savedRepliesSchema = z.array(z.string().min(1).max(300)).max(50)
export const DEFAULT_SAVED_REPLIES: string[] = [
  'Thank you for calling. How can I help you today?',
  'I can see your payment. I am sending this to our wallet team now.',
  'Please keep your meter number ready.',
  'Your case number is in the SMS we are sending. It will tell you when it is fixed.',
  'Is there anything else I can help with?',
  'Sorry for the wait. Thank you for your patience.',
]
export const outageSchema = z.object({ area: z.string().min(1).max(80), message: z.string().min(1).max(200), until: z.string().max(40) })
export const outagesSchema = z.array(outageSchema).max(20)
export type Outage = z.infer<typeof outageSchema>
/** Titles of alerts for a call that is ringing right now. The API sends them and the app rings for them, so they live in one place. */
export const CALL_ALERT = { incoming: 'Incoming call', warmTransfer: 'Warm transfer: caller is waiting', transferred: 'Call transferred to you' } as const
export const CALL_ALERT_TITLES: readonly string[] = Object.values(CALL_ALERT)

/** What this device wants pushed while the app is closed. Mirrors the notification settings in the app. */
export const pushPrefsSchema = z.object({
  mute: z.object({ esc: z.boolean(), cb: z.boolean(), sys: z.boolean() }),
  sounds: z.boolean(),
})
export type PushPrefs = z.infer<typeof pushPrefsSchema>
export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(600),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  prefs: pushPrefsSchema.optional(),
})
export const pushPrefsUpdateSchema = pushPrefsSchema.extend({ endpoint: z.string().url().max(600) })

/* ---- Customer actions ---- */
export const customerSmsSchema = z.object({ phone: z.string().min(5).max(32), text: z.string().trim().min(1).max(320), customerRef: z.string().max(64).optional() })
export const customerNoteSchema = z.object({ by: z.string(), text: z.string(), at: z.string() })
export const timelineEventSchema = z.object({
  at: z.string(), kind: z.enum(['call', 'case', 'callback', 'note', 'purchase']), text: z.string(), tone: z.enum(['bad', 'ye', 'ok', 'vi']),
})
export type TimelineEvent = z.infer<typeof timelineEventSchema>
export const customerFullSchema = z.object({
  notes: z.array(customerNoteSchema), timeline: z.array(timelineEventSchema),
  stages: z.object({ reported: z.number().int(), escalated: z.number().int(), working: z.number().int(), fixed: z.number().int() }),
  callbacks: z.array(z.object({ id: z.string(), scheduledFor: z.string(), status: z.string() })),
  lastContacted: z.string().nullable(),
})
export type CustomerFull = z.infer<typeof customerFullSchema>

/** Everything the call desk shows about a customer from Beverly's management pages: account, stations, meters and tariffs. */
export const meterProfileSchema = z.object({
  meterId: z.string(), type: z.string().nullable(), stationId: z.string().nullable(), status: z.string().nullable(), label: z.string().nullable(),
  tariff: z.object({ id: z.string(), name: z.string().nullable(), pricePerKwh: z.number().nullable() }).nullable(),
})
export const customerProfileSchema = z.object({
  account: z.object({
    accountNo: z.string().nullable(), siteId: z.string().nullable(), status: z.string().nullable(), kycTier: z.number().int().nullable(),
    kycStatus: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable(), since: z.string().nullable(),
  }),
  meters: z.array(meterProfileSchema),
})
export type MeterProfile = z.infer<typeof meterProfileSchema>
export type CustomerProfile = z.infer<typeof customerProfileSchema>

/* ---- Metrics and report extras ---- */
export const metricKeySchema = z.enum(['calls', 'handle_time', 'abandoned', 'service_level', 'open_cases', 'overdue_cases'])
export type MetricKey = z.infer<typeof metricKeySchema>
export const metricPeriodSchema = z.enum(['24h', '7d', '30d'])
export type MetricPeriod = z.infer<typeof metricPeriodSchema>
export const metricSchema = z.object({
  key: metricKeySchema, period: metricPeriodSchema, unit: z.string(), current: z.number(), low: z.number(), avg: z.number(), high: z.number(),
  deltaPct: z.number(), series: z.array(z.object({ label: z.string(), value: z.number() })),
})
export type Metric = z.infer<typeof metricSchema>
export const reportExtrasSchema = z.object({
  heatmap: z.array(z.array(z.number().int())),
  forecast: z.array(z.object({ day: z.string(), calls: z.number().int() })),
  leaderboard: z.array(z.object({ agentId: z.string(), name: z.string(), calls: z.number().int(), avgRating: z.number().nullable() })),
  avgCostNgn: z.number().nullable(),
  serviceLevelPct: z.number().int(), abandonedPct: z.number(),
  languages: z.array(z.object({ language: languageSchema, count: z.number().int() })),
})
export type ReportExtras = z.infer<typeof reportExtrasSchema>

/* ---- Admin ---- */
export const connectionSchema = z.object({ name: z.string(), ok: z.boolean(), detail: z.string() })
export type Connection = z.infer<typeof connectionSchema>
export const staffUserSchema = z.object({ id: z.string(), name: z.string(), role: z.string(), roleLabel: z.string().nullable(), active: z.boolean(), lastLogin: z.string().nullable() })
export type StaffUser = z.infer<typeof staffUserSchema>
export const numberInfoSchema = z.object({ virtualNumber: z.string().nullable(), retentionDays: z.number().int().nullable() })

export const walletInfoSchema = z.object({ status: z.string(), currency: z.string(), balance: z.number(), holds: z.number(), available: z.number() })
export type WalletInfo = z.infer<typeof walletInfoSchema>
export const roleSummarySchema = z.object({ roleKey: z.string(), label: z.string(), description: z.string().nullable(), people: z.number().int(), permissions: z.number().int() })
export type RoleSummary = z.infer<typeof roleSummarySchema>

/* ---- Interface languages: the same four locales Beverly uses (packages/tokens/i18n.js). Pidgin stays a SPOKEN language for calls only. ---- */
export const INTERFACE_LOCALES = [
  { code: 'en', label: 'English', nativeLabel: 'English', intl: 'en-NG' },
  { code: 'yo', label: 'Yoruba', nativeLabel: 'Yorùbá', intl: 'yo-NG' },
  { code: 'ha', label: 'Hausa', nativeLabel: 'Hausa', intl: 'ha-NG' },
  { code: 'ig', label: 'Igbo', nativeLabel: 'Igbo', intl: 'ig-NG' },
] as const
export const interfaceLocaleSchema = z.enum(['en', 'yo', 'ha', 'ig'])
export type InterfaceLocale = z.infer<typeof interfaceLocaleSchema>

/* ---- Beverly support tickets (public.support_tickets), worked through Beverly's admin API so its side effects (customer notices, logging) run ---- */
export const supportStatusSchema = z.enum(['open', 'pending', 'awaiting_customer', 'resolved', 'closed'])
export type SupportStatus = z.infer<typeof supportStatusSchema>
export const supportPrioritySchema = z.enum(['low', 'normal', 'high', 'urgent'])
export type SupportPriority = z.infer<typeof supportPrioritySchema>
export const supportTicketSchema = z.object({
  id: z.string(), reference: z.string(), subject: z.string(), category: z.string(), priority: supportPrioritySchema, status: supportStatusSchema,
  requesterType: z.string(), requesterName: z.string(), customerId: z.string().nullable(), assignedTo: z.string().nullable(),
  lastMessageAt: z.string(), createdAt: z.string(), meterContext: z.string().nullable(),
})
export type SupportTicket = z.infer<typeof supportTicketSchema>
export const supportMessageSchema = z.object({ id: z.string(), sender: z.string(), senderType: z.string(), body: z.string(), internal: z.boolean(), at: z.string() })
export type SupportMessage = z.infer<typeof supportMessageSchema>
export const supportTicketDetailSchema = supportTicketSchema.extend({ messages: z.array(supportMessageSchema) })
export type SupportTicketDetail = z.infer<typeof supportTicketDetailSchema>
export const supportStatsSchema = z.object({ total: z.number().int(), open: z.number().int(), pending: z.number().int(), awaiting_customer: z.number().int(), resolved: z.number().int(), closed: z.number().int() })
export type SupportStats = z.infer<typeof supportStatsSchema>
export const supportPatchSchema = z.object({
  status: supportStatusSchema.optional(), priority: supportPrioritySchema.optional(),
  assignToMe: z.boolean().optional(), unassign: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' })
export const supportMessageInputSchema = z.object({ body: z.string().trim().min(1).max(4000), internal: z.boolean().default(false) })

/* ---- Binding a calling number to a customer's meter ---- */
export const bindingChecksSchema = z.object({ meter: z.boolean(), name: z.boolean(), lastPurchase: z.boolean(), address: z.boolean() })
export const createBindingSchema = z.object({
  phone: z.string().min(7).max(20), customerId: z.string().uuid(), meters: z.array(z.string().min(3).max(40)).min(1).max(20), label: z.string().max(40).optional(),
  callId: z.string().uuid().optional(), checks: bindingChecksSchema,
}).refine((b) => Object.values(b.checks).filter(Boolean).length >= 2, { message: 'Confirm at least two details with the caller' })
export const decideBindingSchema = z.object({ approve: z.boolean(), note: z.string().max(300).optional() })
export const bindingStatusSchema = z.enum(['pending', 'approved', 'rejected', 'applied'])
export const phoneBindingSchema = z.object({
  id: z.string(), phone: z.string(), customerId: z.string(), customerName: z.string().nullable(), meter: z.string(), label: z.string().nullable(), status: bindingStatusSchema,
  checks: bindingChecksSchema, requestedBy: z.string(), requestedByName: z.string(), createdAt: z.string(),
  decidedByName: z.string().nullable(), decisionNote: z.string().nullable(), crmResult: z.string().nullable(),
})
export type PhoneBinding = z.infer<typeof phoneBindingSchema>

/* ---- Agent profile and analytics ---- */
const periodStatsSchema = z.object({
  calls: z.number().int(), answered: z.number().int(), avgHandleSeconds: z.number().int(), rating: z.number().nullable(), ratingCount: z.number().int(),
  firstCallResolvedPct: z.number().int(), casesOpened: z.number().int(), casesResolved: z.number().int(), callbacksDone: z.number().int(),
})
export const agentProfileSchema = z.object({
  id: z.string(), name: z.string(), role: z.string(), staffId: z.string(), photoVersion: z.string().nullable(), languages: z.array(languageSchema), status: z.string().nullable(), online: z.boolean(),
  today: periodStatsSchema, week: periodStatsSchema, month: periodStatsSchema,
  days: z.array(z.object({ label: z.string(), calls: z.number().int() })),
  hours: z.array(z.number().int()),
  outcomes: z.array(z.object({ label: z.string(), count: z.number().int() })),
  qa: z.object({ average: z.number().nullable(), scored: z.number().int() }),
  openCases: z.number().int(), openCallbacks: z.number().int(),
})
export type AgentProfile = z.infer<typeof agentProfileSchema>
export type AgentPeriodStats = z.infer<typeof periodStatsSchema>

/* ---- Shifts: templates, rotations, assignments, overrides ---- */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')
export const shiftTemplateInputSchema = z.object({ name: z.string().trim().min(1).max(40), start: hhmm, end: hhmm, color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#E3B93C') })
  .refine((s) => s.start !== s.end, { message: 'Start and end must differ' })
export const shiftTemplateSchema = z.object({ id: z.string(), name: z.string(), start: hhmm, end: hhmm, color: z.string(), active: z.boolean(), overnight: z.boolean() })
export type ShiftTemplate = z.infer<typeof shiftTemplateSchema>
export const rotationStepSchema = z.object({ shiftId: z.string().uuid().nullable(), days: z.array(z.number().int().min(0).max(6)).max(7) })
export type RotationStep = z.infer<typeof rotationStepSchema>
export const rotationInputSchema = z.object({ name: z.string().trim().min(1).max(40), anchorDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), steps: z.array(rotationStepSchema).min(1).max(12) })
export const rotationSchema = rotationInputSchema.extend({ id: z.string(), agents: z.number().int() })
export type Rotation = z.infer<typeof rotationSchema>
export const assignRotationSchema = z.object({ rotationId: z.string().uuid().nullable(), offsetWeeks: z.number().int().min(0).max(11).default(0) })
export const overrideSchema = z.object({ agentId: z.string().min(1).max(64), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), shiftId: z.string().uuid().nullable(), off: z.boolean().default(false), reason: z.string().max(200).optional() })
export const shiftPolicySchema = z.object({ enforce: z.boolean(), graceMinutes: z.number().int().min(0).max(120) })
export const DEFAULT_SHIFT_POLICY = { enforce: false, graceMinutes: 15 } as const
export const rosterCellSchema = z.object({ day: z.string(), shiftId: z.string().nullable(), name: z.string().nullable(), start: z.string().nullable(), end: z.string().nullable(), color: z.string().nullable(), source: z.enum(['rotation', 'override', 'none']) })
export type RosterCell = z.infer<typeof rosterCellSchema>
export const rosterRowSchema = z.object({ agentId: z.string(), name: z.string(), role: z.string().nullable(), rotationId: z.string().nullable(), rotationName: z.string().nullable(), offsetWeeks: z.number().int(), hasPhoto: z.boolean(), onShiftNow: z.boolean(), cells: z.array(rosterCellSchema) })
export type RosterRow = z.infer<typeof rosterRowSchema>
export const rosterSchema = z.object({ from: z.string(), days: z.array(z.string()), rows: z.array(rosterRowSchema), policy: shiftPolicySchema })
export type Roster = z.infer<typeof rosterSchema>
/** A photo for the staff member's own Beverly profile, base64. The browser shrinks it first, so it is small; Beverly allows up to 2 MB. */
export const photoInputSchema = z.object({ contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.string().min(100).max(1_400_000) })

/* ---- Call log ---- */
export const callLogFilterSchema = z.enum(['all', 'missed', 'inbound', 'outbound'])
export type CallLogFilter = z.infer<typeof callLogFilterSchema>
export const callLogQuerySchema = z.object({
  days: z.coerce.number().int().min(0).max(365).default(7), q: z.string().trim().max(60).default(''),
  filter: callLogFilterSchema.default('all'),
  /** Only the calls with this number, however it is written: the history of one person. */
  number: z.string().trim().max(30).default(''),
  offset: z.coerce.number().int().min(0).max(100_000).default(0), limit: z.coerce.number().int().min(1).max(200).default(50),
})
export const callLogRowSchema = z.object({
  id: z.string(), startedAt: z.string(), direction: z.enum(['inbound', 'outbound']), number: z.string(), language: languageSchema,
  agentName: z.string().nullable(), outcome: z.string(), seconds: z.number().int().nullable(), customerName: z.string().nullable(),
  /** Who to show on top: the saved contact, else the customer. Null when nobody has named this number. */
  name: z.string().nullable(), contactId: z.string().nullable(), missed: z.boolean(),
  callsFromNumber: z.number().int(), costNgn: z.number().nullable(), recordingId: z.string().nullable(), callbackStatus: z.string().nullable(),
})
export type CallLogRow = z.infer<typeof callLogRowSchema>
/** One page of the log. `total` counts what matches the filter; `calls`, `missed` and `numbers` cover the whole period and search. */
export type CallLogPage = { rows: CallLogRow[]; total: number; calls: number; missed: number; numbers: number; offset: number; limit: number }
export type CallLogDetail = CallLogRow & {
  customer: { id: string; name: string; meter: string } | null
  wrapNotes: string | null
  rating: number | null
  notes: { author: string; body: string; at: string }[]
  history: CallLogRow[]
}

/* ---- Contact book and dialling ---- */
/** A category's id. The list itself lives in the database and is edited in contact settings. */
export const contactCategorySchema = z.string().regex(/^[a-z0-9_]{1,40}$/)
export type ContactCategory = { id: string; label: string; byStation: boolean; contacts: number }
export const categoryInputSchema = z.object({ label: z.string().trim().min(1).max(60), byStation: z.boolean().default(false) })

export const contactSchema = z.object({
  name: z.string().trim().min(1).max(80), phone: z.string().trim().min(7).max(20),
  organisation: z.string().trim().max(80).optional(), note: z.string().trim().max(500).optional(),
  categories: z.array(contactCategorySchema).max(20).default([]), stationId: z.string().trim().max(80).nullish(), smsOptOut: z.boolean().default(false),
  /** Agreed to receive marketing texts. Left out, a saved contact keeps what it had. */
  smsMarketingOptIn: z.boolean().optional(),
})
/** Rows are checked one by one, so one bad line does not reject the whole sheet. */
export const contactImportSchema = z.object({ contacts: z.array(z.record(z.string(), z.unknown())).min(1).max(500) })
export type ContactImportResult = { added: number; existing: number; invalid: number }
export const dialSchema = z.object({ phone: z.string().trim().min(7).max(20) })
export type Contact = {
  id: string; name: string; phone: string; organisation: string | null; note: string | null; updatedAt: string
  categories: string[]; stationId: string | null; smsOptOut: boolean; smsMarketingOptIn: boolean; calls: number; lastCallAt: string | null
}
export const contactQuerySchema = z.object({
  q: z.string().trim().max(60).default(''), category: z.union([contactCategorySchema, z.literal('')]).default(''), station: z.string().trim().max(80).default(''),
  offset: z.coerce.number().int().min(0).max(100_000).default(0), limit: z.coerce.number().int().min(1).max(500).default(60),
})
export type ContactPage = { contacts: Contact[]; total: number; offset: number; limit: number }
export type ContactGroups = { total: number; categories: ContactCategory[]; stations: Record<string, number>; allStations: string[] }

/* ---- Bulk SMS ---- */
export const SMS_MAX_RECIPIENTS = 2000
export const SMS_MAX_LENGTH = 480
/** A service notice may go to anyone. Marketing only goes to people who agreed to it, and only between these Lagos hours. */
export const SMS_MARKETING_HOURS = { from: 8, to: 20 } as const
export const smsMarketingOpen = (at: Date): boolean => {
  const hour = (at.getUTCHours() + 1) % 24 // Lagos is UTC+1 all year
  return hour >= SMS_MARKETING_HOURS.from && hour < SMS_MARKETING_HOURS.to
}
export const smsAudienceSchema = z.object({
  kind: z.enum(['service', 'marketing']).default('marketing'),
  /** Everyone in the contact book in these categories. */
  categories: z.array(contactCategorySchema).max(40).default([]),
  /** Contacts filed under these mini grid stations. */
  contactStations: z.array(z.string().trim().max(80)).max(200).default([]),
  /** Beverly's own customers at these stations. */
  stations: z.array(z.string().trim().max(80)).max(200).default([]),
  /** Numbers typed or pasted in. */
  numbers: z.array(z.string().trim().max(30)).max(SMS_MAX_RECIPIENTS).default([]),
})
export type SmsAudience = z.infer<typeof smsAudienceSchema>
export const smsCampaignInputSchema = z.object({
  title: z.string().trim().min(1).max(80), message: z.string().trim().min(1).max(SMS_MAX_LENGTH), audience: smsAudienceSchema,
  /** The number of people the sender was shown and confirmed. */
  expected: z.number().int().min(1),
})
export type SmsPreview = { recipients: number; duplicates: number; optedOut: number; invalid: number; noConsent: number; open: boolean; sample: { phone: string; name: string | null }[]; limit: number; ready: boolean }
export type SmsCampaign = { id: string; title: string; body: string; status: 'sending' | 'done' | 'cancelled'; by: string; createdAt: string; total: number; sent: number; failed: number; queued: number }
export type SmsCampaignDetail = SmsCampaign & { recipients: { phone: string; name: string | null; status: string; error: string | null }[] }
/** How many text messages one SMS is billed as. Anything outside the basic alphabet (emoji, some accents) halves the room. */
export function smsParts(text: string): number {
  const basic = /^[\x20-\x7E\n\r£¥èéùìòÇØøÅåÆæßÉÄÖÑÜ§¿äöñüà€]*$/.test(text)
  const [one, many] = basic ? [160, 153] : [70, 67]
  return text.length <= one ? 1 : Math.ceil(text.length / many)
}
export const phoneReportSchema = z.object({ stage: z.enum(['call_failed', 'registration_failed', 'line_open', 'answer_failed', 'one_way_audio']), code: z.string().max(40).optional(), reason: z.string().max(200).optional() })
export type WaitingCallers = { count: number; since: string | null }
