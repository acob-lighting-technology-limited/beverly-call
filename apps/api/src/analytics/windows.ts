/**
 * One definition of "the period" and of every call number, shared by the reports, the trend tiles and the data check, so
 * the same call is never counted by two different rules. All days are Lagos days (see ../time.ts), never UTC and never
 * a rolling 24 hours.
 *
 *   Today    = since 00:00 Lagos today.
 *   N days   = the last N Lagos calendar days, today included (7 days = today and the 6 days before).
 *   Previous = the window of the same elapsed length that ends the same moment N days earlier, so a half-finished day is
 *              compared with the same half of the earlier day and not with a whole one.
 */
import { TZ } from '../time.js'

export type Days = 1 | 7 | 30
export const SL_SECONDS = 20   // service level: an inbound call answered within this many seconds

/** Midnight Lagos today, as a local (zone-less) timestamp expression. */
const TODAY_LOCAL = `date_trunc('day', now() at time zone '${TZ}')`

export interface Window { from: string; to: string; prevFrom: string; prevTo: string }

/** SQL timestamptz expressions for the current and previous windows. `days` is a validated 1, 7 or 30. */
export function windowSql(days: Days): Window {
  const from = `((${TODAY_LOCAL} - interval '${days - 1} days') at time zone '${TZ}')`
  return { from, to: 'now()', prevFrom: `(${from} - interval '${days} days')`, prevTo: `(now() - interval '${days} days')` }
}

/** The numbers every card and chart is built from. Aggregate over call_centre.calls rows already filtered to a window. */
export const KPI_SQL = `
  count(*) as total,
  count(*) filter (where direction = 'inbound') as inbound,
  count(*) filter (where answered_at is not null) as answered,
  count(*) filter (where direction = 'inbound' and answered_at is null and ended_at is not null) as abandoned,
  count(*) filter (where direction = 'inbound' and answered_at is not null and answered_at - started_at <= interval '${SL_SECONDS} seconds') as in_sl,
  avg(extract(epoch from ended_at - answered_at)) filter (where answered_at is not null and ended_at is not null and ended_at >= answered_at) as handle_s,
  count(*) filter (where answered_at is not null and disposition = 'Resolved on the call') as resolved,
  avg(cost_ngn) filter (where direction = 'inbound') as cost`

export interface KpiRow { total: string; inbound: string; answered: string; abandoned: string; in_sl: string; handle_s: string | null; resolved: string; cost: string | null }
export interface Kpis { total: number; inbound: number; answered: number; abandoned: number; inSl: number; handleSeconds: number; resolved: number; cost: number | null }

export const toKpis = (r: KpiRow | undefined): Kpis => ({
  total: Number(r?.total ?? 0), inbound: Number(r?.inbound ?? 0), answered: Number(r?.answered ?? 0), abandoned: Number(r?.abandoned ?? 0),
  inSl: Number(r?.in_sl ?? 0), handleSeconds: Math.round(Number(r?.handle_s ?? 0)), resolved: Number(r?.resolved ?? 0), cost: r?.cost == null ? null : Number(r.cost),
})

/** Percentages are null when there is nothing to divide by, so the screen can show a dash instead of an invented 0% or 100%. */
export const pct = (n: number, d: number, digits = 0): number | null => (d ? Math.round((n / d) * 100 * 10 ** digits) / 10 ** digits : null)

/** Change against the previous window, in percent; null when the previous window had nothing to compare with. */
export const change = (now: number, before: number): number | null => (before ? Math.round(((now - before) / before) * 100) : null)

/** Value of one trend tile for a set of KPIs. */
export function metricValue(key: 'calls' | 'handle_time' | 'abandoned' | 'service_level', k: Kpis): number | null {
  switch (key) {
    case 'calls': return k.total
    case 'handle_time': return k.answered ? k.handleSeconds : null
    case 'abandoned': return pct(k.abandoned, k.inbound, 1)
    case 'service_level': return pct(k.inSl, k.inbound)
  }
}

/** A zero-filled grid of buckets for the window: every hour of today so far, or every Lagos day of it. */
export function bucketGrid(days: Days, unit: 'hour' | 'day'): string {
  const start = unit === 'hour' ? `date_trunc('day', now() at time zone '${TZ}')` : `date_trunc('day', now() at time zone '${TZ}') - interval '${days - 1} days'`
  return `generate_series(${start}, date_trunc('${unit}', now() at time zone '${TZ}'), '1 ${unit}'::interval) b(bucket)`
}

/** KPI_SQL rewritten to read from a left-joined alias `c`, so a bucket with no calls still yields a row of zeros. */
export const KPI_SQL_C = KPI_SQL.replace(/count\(\*\)/g, 'count(c.id)').replace(/\b(direction|answered_at|ended_at|started_at|disposition|cost_ngn)\b/g, 'c.$1')
