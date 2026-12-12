/**
 * Kalendertage als Text "JJJJ-MM-TT" (ohne Uhrzeit, ohne Zeitzone). Gerechnet wird über
 * Tagesnummern (Tage seit 1970-01-01, UTC), damit Sommer- und Winterzeit keine Rolle spielen.
 */
export type IsoDate = string

const DAY_MS = 86_400_000
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toISOString().slice(0, 10) === value
}

export function dayNumber(date: IsoDate): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS)
}

export function fromDayNumber(n: number): IsoDate {
  return new Date(n * DAY_MS).toISOString().slice(0, 10)
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromDayNumber(dayNumber(date) + days)
}

export function fromParts(year: number, month: number, day: number): IsoDate {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10)
}

/** 0 = Montag … 6 = Sonntag */
export function weekday(date: IsoDate): number {
  // 1970-01-01 war ein Donnerstag (3)
  return (((dayNumber(date) + 3) % 7) + 7) % 7
}

/** Montag der Woche, in der der Tag liegt */
export function mondayOf(date: IsoDate): IsoDate {
  return addDays(date, -weekday(date))
}

export function hasWeekday(mask: number, date: IsoDate): boolean {
  return (mask & (1 << weekday(date))) !== 0
}

/** Anzahl der Tage in [from, to) mit einem der Wochentage aus `mask` */
export function countWeekdays(mask: number, from: IsoDate, to: IsoDate): number {
  const a = dayNumber(from)
  const b = dayNumber(to)
  if (b <= a) return 0
  const total = b - a
  const perWeek = popcount(mask & 127)
  let count = Math.floor(total / 7) * perWeek
  const startWd = weekday(from)
  for (let i = 0; i < total % 7; i++) if (mask & (1 << ((startWd + i) % 7))) count++
  return count
}

function popcount(n: number): number {
  let c = 0
  for (; n; n &= n - 1) c++
  return c
}

export function* eachDay(from: IsoDate, to: IsoDate): Generator<IsoDate> {
  for (let n = dayNumber(from); n <= dayNumber(to); n++) yield fromDayNumber(n)
}

export function year(date: IsoDate): number {
  return Number(date.slice(0, 4))
}

/** Minuten seit Mitternacht aus "HH:MM" oder "HH:MM:SS" */
export function minutesOf(time: string): number {
  const [h, m] = time.split(':')
  return Number(h) * 60 + Number(m)
}

/** Versatz der Zeitzone gegenüber UTC in Minuten zu einem Zeitpunkt */
function offsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs))
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return Math.round((asUtc - utcMs) / 60_000)
}

/**
 * Ortszeit (Tag + Minuten seit Mitternacht) als UTC-Zeitpunkt. Fällt die Zeit in die Lücke der
 * Sommerzeitumstellung, wird sie nach vorn verschoben (02:30 → 03:30); bei doppelter Stunde gilt die erste.
 */
export function zonedTime(date: IsoDate, minutes: number, timeZone: string): Date {
  const wall = dayNumber(date) * DAY_MS + minutes * 60_000
  let guess = wall - offsetMinutes(wall, timeZone) * 60_000
  const second = wall - offsetMinutes(guess, timeZone) * 60_000
  if (second !== guess) {
    // Lücke oder Übergang: die frühere Lösung nehmen, die wirklich auf diese Ortszeit fällt
    const candidates = [guess, second].sort((a, b) => a - b)
    guess = candidates.find((c) => c + offsetMinutes(c, timeZone) * 60_000 === wall) ?? Math.max(...candidates)
  }
  return new Date(guess)
}

/** Zeitpunkt als ISO-Text mit Versatz in der Zeitzone, z. B. 2027-03-27T22:00:00+01:00 */
export function formatZoned(instant: Date, timeZone: string): string {
  const offset = offsetMinutes(instant.getTime(), timeZone)
  const local = new Date(instant.getTime() + offset * 60_000).toISOString().slice(0, 19)
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
}

/** Heutiger Tag in einer Zeitzone */
export function today(timeZone: string, now: Date = new Date()): IsoDate {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
