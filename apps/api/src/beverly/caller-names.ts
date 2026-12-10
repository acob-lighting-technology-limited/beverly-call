import type { Pool } from 'pg'
import type { Env } from '../config/env.js'
import { phoneTail } from './beverly-api.js'

/**
 * Who a phone number belongs to, answered the same way on every screen that lists calls:
 * the name saved in the contact book, else the customer already matched on an earlier call, else Beverly's directory.
 * A missing name is never an error: the screen shows the number instead.
 */
export interface Caller { name: string; contactId: string | null }

/** The last ten digits of a stored number, in SQL. */
export const SQL_TAIL = (column: string): string => `right(regexp_replace(${column}, '\\D', '', 'g'), 10)`

/**
 * What to look for inside a stored number when someone types part of one, whether they type 0803..., 803... or +234803....
 * Empty when the text is not a number, so a search for a name never matches on its digits.
 */
export function searchDigits(q: string): string {
  if (!/^[\d\s+()./-]+$/.test(q)) return ''
  const d = q.replace(/\D/g, '')
  if (q.trim().startsWith('+234') || (d.startsWith('234') && d.length > 10)) return d.slice(3).replace(/^0/, '')
  return d.replace(/^0/, '')
}

/** Anything typed into a search box, with the wildcard characters taken literally. */
export const likeText = (q: string): string => q.replace(/[\\%_]/g, '\\$&')

/** Beverly's directory may only be read here when agents are not limited to their own stations. */
const directoryOpen = (env: Env): boolean => env.BEVERLY_READ_MODE === 'db' && env.CALL_STATION_SCOPE !== 'on'

/** A source that is not there yet (a migration or a view not applied) must not take the call screens down with it. */
async function rowsOr<T extends object>(pool: Pool, sql: string, params: unknown[]): Promise<T[]> {
  try { return (await pool.query<T>(sql, params)).rows }
  catch (e) {
    if (['42P01', '3F000', '42501'].includes((e as { code?: string }).code ?? '')) return []
    throw e
  }
}

/** Names for these numbers, keyed by the last ten digits. */
export async function callerNames(env: Env, pool: Pool, numbers: string[]): Promise<Map<string, Caller>> {
  const found = new Map<string, Caller>()
  const wanted = [...new Set(numbers.map(phoneTail).filter((t) => t.length >= 7))]
  if (!wanted.length) return found
  const missing = (): string[] => wanted.filter((t) => !found.has(t))

  for (const x of await rowsOr<{ tail: string; name: string; id: string }>(pool,
    'select phone_tail as tail, name, id from call_centre.contacts where phone_tail = any($1)', [wanted])) found.set(x.tail, { name: x.name, contactId: x.id })

  if (missing().length) {
    for (const x of await rowsOr<{ tail: string; name: string }>(pool,
      `select distinct on (${SQL_TAIL('caller_number')}) ${SQL_TAIL('caller_number')} as tail, customer_name as name from call_centre.calls
       where customer_ref is not null and customer_name <> '' and ${SQL_TAIL('caller_number')} = any($1)
       order by ${SQL_TAIL('caller_number')}, started_at desc`, [missing()])) found.set(x.tail, { name: x.name, contactId: null })
  }

  if (missing().length && directoryOpen(env)) {
    // A number shared by two customers names neither.
    for (const x of await rowsOr<{ tail: string; name: string }>(pool,
      `select p.phone_tail as tail, min(d.full_name) as name from call_centre_read.directory_phones p
       join call_centre_read.directory d on d.customer_id = p.customer_id
       where p.phone_tail = any($1) and d.full_name is not null group by p.phone_tail having count(distinct p.customer_id) = 1`, [missing()])) found.set(x.tail, { name: x.name, contactId: null })
  }
  return found
}

/** The numbers behind a name, so a search by name finds calls that were never stamped with it. */
export async function tailsNamed(env: Env, pool: Pool, q: string): Promise<string[]> {
  const like = `%${likeText(q)}%`
  const [saved, seen, directory] = await Promise.all([
    rowsOr<{ tail: string }>(pool, 'select phone_tail as tail from call_centre.contacts where name ilike $1 or organisation ilike $1 limit 200', [like]),
    rowsOr<{ tail: string }>(pool, `select distinct ${SQL_TAIL('caller_number')} as tail from call_centre.calls where customer_name ilike $1 limit 200`, [like]),
    directoryOpen(env) ? rowsOr<{ tail: string }>(pool,
      `select distinct p.phone_tail as tail from call_centre_read.directory_phones p join call_centre_read.directory d on d.customer_id = p.customer_id
       where d.full_name ilike $1 limit 200`, [like]) : Promise.resolve([] as { tail: string }[]),
  ])
  return [...new Set([...saved, ...seen, ...directory].map((x) => x.tail).filter((t) => t.length >= 7))]
}

/** For notification text: "Ada Obi · +2348035550142", or just the number. */
export async function callerLabel(env: Env, pool: Pool, number: string): Promise<string> {
  const who = (await callerNames(env, pool, [number])).get(phoneTail(number))
  return who ? `${who.name} · ${number}` : number
}
