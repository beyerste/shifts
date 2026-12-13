/** Kalendertage als "JJJJ-MM-TT", gerechnet in UTC (ohne Zeitzonen-Überraschungen) */
const DAY = 86_400_000

export function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
}

/** 0 = Montag … 6 = Sonntag */
export function weekday(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
}

export function mondayOf(date: string): string {
  return addDays(date, -weekday(date))
}

/** Beginn der Woche, die `date` enthält, wenn die Woche am Wochentag `start` beginnt (0 = Montag) */
export function weekStartOf(date: string, start: number): string {
  return addDays(date, -((weekday(date) - start + 7) % 7))
}

export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`
}

export function monthEnd(date: string): string {
  const [y, m] = date.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

export function addMonths(date: string, months: number): string {
  const [y, m] = date.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10)
}

export function days(from: string, to: string): string[] {
  const list: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) list.push(d)
  return list
}

const tag = (locale: string) => (locale === 'en' ? 'en-GB' : 'de-DE')

export function formatDate(date: string, locale: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }): string {
  return new Intl.DateTimeFormat(tag(locale), { ...opts, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

/** Uhrzeit aus einem Zeitpunkt mit Versatz (2027-01-04T06:00:00+01:00) wie er dort gilt */
export function timeOf(stamp: string): string {
  return stamp.slice(11, 16)
}

export function weekdayNames(locale: string, style: 'short' | 'long' = 'short'): string[] {
  return days('2024-01-01', '2024-01-07').map((d) => formatDate(d, locale, { weekday: style }))
}

export function hours(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h}:${String(m).padStart(2, '0')} h` : `${h} h`
}
