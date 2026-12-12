import { addDays, fromParts, weekday, type IsoDate } from '../plan/dates.ts'

/**
 * Gesetzliche Feiertage in Deutschland, je Bundesland (ISO 3166-2, z. B. DE-NW). Nur landesweite
 * Feiertage; Tage, die nur in einzelnen Gemeinden gelten (z. B. Mariä Himmelfahrt in Teilen Bayerns,
 * Fronleichnam in Teilen Sachsens und Thüringens), legen Admins bei Bedarf als eigene freie Tage an.
 */
export const SUBDIVISIONS = [
  'DE-BW', 'DE-BY', 'DE-BE', 'DE-BB', 'DE-HB', 'DE-HH', 'DE-HE', 'DE-MV',
  'DE-NI', 'DE-NW', 'DE-RP', 'DE-SL', 'DE-SN', 'DE-ST', 'DE-SH', 'DE-TH',
] as const
export type Subdivision = (typeof SUBDIVISIONS)[number]

export const SUBDIVISION_NAMES: Record<Subdivision, { de: string; en: string }> = {
  'DE-BW': { de: 'Baden-Württemberg', en: 'Baden-Württemberg' },
  'DE-BY': { de: 'Bayern', en: 'Bavaria' },
  'DE-BE': { de: 'Berlin', en: 'Berlin' },
  'DE-BB': { de: 'Brandenburg', en: 'Brandenburg' },
  'DE-HB': { de: 'Bremen', en: 'Bremen' },
  'DE-HH': { de: 'Hamburg', en: 'Hamburg' },
  'DE-HE': { de: 'Hessen', en: 'Hesse' },
  'DE-MV': { de: 'Mecklenburg-Vorpommern', en: 'Mecklenburg-Western Pomerania' },
  'DE-NI': { de: 'Niedersachsen', en: 'Lower Saxony' },
  'DE-NW': { de: 'Nordrhein-Westfalen', en: 'North Rhine-Westphalia' },
  'DE-RP': { de: 'Rheinland-Pfalz', en: 'Rhineland-Palatinate' },
  'DE-SL': { de: 'Saarland', en: 'Saarland' },
  'DE-SN': { de: 'Sachsen', en: 'Saxony' },
  'DE-ST': { de: 'Sachsen-Anhalt', en: 'Saxony-Anhalt' },
  'DE-SH': { de: 'Schleswig-Holstein', en: 'Schleswig-Holstein' },
  'DE-TH': { de: 'Thüringen', en: 'Thuringia' },
}

export type HolidayKey =
  | 'new_year' | 'epiphany' | 'womens_day' | 'good_friday' | 'easter_sunday' | 'easter_monday' | 'labour_day'
  | 'ascension' | 'whit_sunday' | 'whit_monday' | 'corpus_christi' | 'assumption' | 'childrens_day'
  | 'german_unity' | 'reformation' | 'all_saints' | 'repentance' | 'christmas' | 'boxing_day'

export const HOLIDAY_NAMES: Record<HolidayKey, { de: string; en: string }> = {
  new_year: { de: 'Neujahr', en: "New Year's Day" },
  epiphany: { de: 'Heilige Drei Könige', en: 'Epiphany' },
  womens_day: { de: 'Internationaler Frauentag', en: "International Women's Day" },
  good_friday: { de: 'Karfreitag', en: 'Good Friday' },
  easter_sunday: { de: 'Ostersonntag', en: 'Easter Sunday' },
  easter_monday: { de: 'Ostermontag', en: 'Easter Monday' },
  labour_day: { de: 'Tag der Arbeit', en: 'Labour Day' },
  ascension: { de: 'Christi Himmelfahrt', en: 'Ascension Day' },
  whit_sunday: { de: 'Pfingstsonntag', en: 'Whit Sunday' },
  whit_monday: { de: 'Pfingstmontag', en: 'Whit Monday' },
  corpus_christi: { de: 'Fronleichnam', en: 'Corpus Christi' },
  assumption: { de: 'Mariä Himmelfahrt', en: 'Assumption Day' },
  childrens_day: { de: 'Weltkindertag', en: "World Children's Day" },
  german_unity: { de: 'Tag der Deutschen Einheit', en: 'German Unity Day' },
  reformation: { de: 'Reformationstag', en: 'Reformation Day' },
  all_saints: { de: 'Allerheiligen', en: "All Saints' Day" },
  repentance: { de: 'Buß- und Bettag', en: 'Day of Repentance and Prayer' },
  christmas: { de: '1. Weihnachtstag', en: 'Christmas Day' },
  boxing_day: { de: '2. Weihnachtstag', en: 'Boxing Day' },
}

/** Ostersonntag nach der Gaußschen Osterformel (Anonymer Gregorianischer Algorithmus) */
export function easterSunday(year: number): IsoDate {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return fromParts(year, month, day)
}

type Rule = { key: HolidayKey; date: (year: number, easter: IsoDate) => IsoDate; regions?: readonly Subdivision[]; since?: number }

const RULES: Rule[] = [
  { key: 'new_year', date: (y) => fromParts(y, 1, 1) },
  { key: 'epiphany', date: (y) => fromParts(y, 1, 6), regions: ['DE-BW', 'DE-BY', 'DE-ST'] },
  { key: 'womens_day', date: (y) => fromParts(y, 3, 8), regions: ['DE-BE'], since: 2019 },
  { key: 'womens_day', date: (y) => fromParts(y, 3, 8), regions: ['DE-MV'], since: 2023 },
  { key: 'good_friday', date: (_, e) => addDays(e, -2) },
  { key: 'easter_sunday', date: (_, e) => e, regions: ['DE-BB'] },
  { key: 'easter_monday', date: (_, e) => addDays(e, 1) },
  { key: 'labour_day', date: (y) => fromParts(y, 5, 1) },
  { key: 'ascension', date: (_, e) => addDays(e, 39) },
  { key: 'whit_sunday', date: (_, e) => addDays(e, 49), regions: ['DE-BB'] },
  { key: 'whit_monday', date: (_, e) => addDays(e, 50) },
  { key: 'corpus_christi', date: (_, e) => addDays(e, 60), regions: ['DE-BW', 'DE-BY', 'DE-HE', 'DE-NW', 'DE-RP', 'DE-SL'] },
  { key: 'assumption', date: (y) => fromParts(y, 8, 15), regions: ['DE-SL'] },
  { key: 'childrens_day', date: (y) => fromParts(y, 9, 20), regions: ['DE-TH'], since: 2019 },
  { key: 'german_unity', date: (y) => fromParts(y, 10, 3) },
  { key: 'reformation', date: (y) => fromParts(y, 10, 31), regions: ['DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH'] },
  { key: 'reformation', date: (y) => fromParts(y, 10, 31), regions: ['DE-HB', 'DE-HH', 'DE-NI', 'DE-SH'], since: 2018 },
  { key: 'all_saints', date: (y) => fromParts(y, 11, 1), regions: ['DE-BW', 'DE-BY', 'DE-NW', 'DE-RP', 'DE-SL'] },
  // Mittwoch vor dem 23. November
  { key: 'repentance', date: (y) => { const d = fromParts(y, 11, 22); return addDays(d, -((weekday(d) - 2 + 7) % 7)) }, regions: ['DE-SN'] },
  { key: 'christmas', date: (y) => fromParts(y, 12, 25) },
  { key: 'boxing_day', date: (y) => fromParts(y, 12, 26) },
]

export type LegalHoliday = { date: IsoDate; key: HolidayKey }

export function legalHolidays(year: number, subdivision: string | null): LegalHoliday[] {
  const easter = easterSunday(year)
  return RULES.filter(
    (r) => (!r.regions || (subdivision !== null && (r.regions as readonly string[]).includes(subdivision))) && (!r.since || year >= r.since),
  )
    .map((r) => ({ date: r.date(year, easter), key: r.key }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** Eigener freier Tag (extra) oder ausgeblendeter gesetzlicher Feiertag (suppress) */
export type CustomHoliday =
  | { id: string; kind: 'extra'; date: IsoDate; yearly: boolean; name: string }
  | { id: string; kind: 'suppress'; holidayKey: string }

/** Ein Feiertag im Plan: gesetzlich (key = HolidayKey) oder eigener (key = custom:<id>) */
export type Holiday = { date: IsoDate; key: string; name: { de: string; en: string } | string; custom: boolean }

/** Alle Feiertage eines Jahres für eine Region, mit eigenen freien Tagen und ohne ausgeblendete. */
export function holidaysForYear(year: number, subdivision: string | null, custom: readonly CustomHoliday[] = []): Holiday[] {
  const suppressed = new Set(custom.flatMap((c) => (c.kind === 'suppress' ? [c.holidayKey] : [])))
  const result: Holiday[] = legalHolidays(year, subdivision)
    .filter((h) => !suppressed.has(h.key))
    .map((h) => ({ date: h.date, key: h.key, name: HOLIDAY_NAMES[h.key], custom: false }))
  for (const c of custom) {
    if (c.kind !== 'extra') continue
    const date = c.yearly ? `${year}${c.date.slice(4)}` : c.date
    if (Number(date.slice(0, 4)) !== year) continue
    // 29. Februar jährlich: nur in Schaltjahren
    if (c.yearly && fromParts(year, Number(date.slice(5, 7)), Number(date.slice(8, 10))) !== date) continue
    if (result.some((h) => h.date === date)) continue
    result.push({ date, key: `custom:${c.id}`, name: c.name, custom: true })
  }
  return result.sort((a, b) => a.date.localeCompare(b.date))
}

/** Feiertage in einem Zeitraum (beide Enden eingeschlossen), als Map Datum → Feiertag */
export function holidayCalendar(from: IsoDate, to: IsoDate, subdivision: string | null, custom: readonly CustomHoliday[] = []): Map<IsoDate, Holiday> {
  const map = new Map<IsoDate, Holiday>()
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const h of holidaysForYear(y, subdivision, custom)) if (h.date >= from && h.date <= to) map.set(h.date, h)
  }
  return map
}
