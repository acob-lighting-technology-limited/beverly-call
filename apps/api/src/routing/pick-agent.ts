import type { LanguageCode } from '@beverly-call/shared'

export interface Candidate {
  agentId: string
  clientName: string
  status: string
  languages: string[]
  skills: string[]
  idleSinceMs: number
  lastSeenMs: number
}

/** An agent not heard from within this window is treated as offline (heartbeat is about every 30 s). */
export const PRESENCE_TTL_MS = 90_000

/** Marks an agent whose browser phone is not signed in to the carrier. */
export const NO_PHONE = 'no_phone'

/**
 * The central desk: people named by the admin who are rung first. Break and Away do not matter, nor does the caller's
 * language. Someone on a call or in wrap-up, not seen lately, or without a signed-in phone is passed over.
 */
export function pickCentral(cands: Candidate[], desk: readonly string[], nowMs: number): Candidate | null {
  const eligible = cands.filter((c) =>
    desk.includes(c.agentId) && ['available', 'break', 'away'].includes(c.status) && nowMs - c.lastSeenMs <= PRESENCE_TTL_MS && c.skills.includes('vending') && !c.skills.includes(NO_PHONE))
  return eligible.length ? eligible.reduce((best, c) => (c.idleSinceMs < best.idleSinceMs ? c : best)) : null
}

/**
 * Longest-idle-first routing. Only agents who are available, recently seen, speak the caller's language and
 * have the skill are eligible. Returns null when nobody qualifies, which triggers the callback offer.
 */
export function pickAgent(cands: Candidate[], language: LanguageCode, nowMs: number, skill = 'vending'): Candidate | null {
  const eligible = cands.filter((c) =>
    c.status === 'available' && nowMs - c.lastSeenMs <= PRESENCE_TTL_MS && c.languages.includes(language) && c.skills.includes(skill) && !c.skills.includes(NO_PHONE))
  if (!eligible.length) return null
  return eligible.reduce((best, c) => (c.idleSinceMs < best.idleSinceMs ? c : best))
}
