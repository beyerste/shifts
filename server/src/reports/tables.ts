/**
 * Auswertung als Tabellen für den Export (CSV, Excel, PDF). Werte bleiben typisiert, damit Excel
 * mit echten Zahlen und Datumswerten rechnen kann; die Formate wandeln sie selbst in Text.
 */
import type { Locale } from '../validate.ts'
import { weekday } from '../plan/dates.ts'
import type { Report } from './report.ts'

export type View = 'shifts' | 'people' | 'entries'
export const VIEWS: readonly View[] = ['shifts', 'people', 'entries']

export type ColumnKind = 'text' | 'count' | 'hours' | 'date' | 'time'
export type Cell = string | number | null
export type Column = { label: string; kind: ColumnKind }
export type Table = { view: View; title: string; columns: Column[]; rows: Cell[][] }

const L = {
  de: {
    shifts: 'Nach Schichten',
    people: 'Nach Personen',
    entries: 'Einsätze',
    shift: 'Schicht',
    person: 'Person',
    days: 'Tage',
    staffed: 'Besetzt',
    open: 'Offen',
    dropped: 'Ausgefallen (abwesend)',
    unstaffed: 'Unbesetzt (wichtig)',
    hours: 'Stunden',
    covers: 'Vertretungen',
    swaps: 'Getauscht',
    manual: 'Manuell geändert',
    shiftsCount: 'Schichten',
    weekend: 'Wochenende',
    holiday: 'Feiertag',
    missed: 'Ausgefallen',
    vacation: 'Urlaubstage',
    sick: 'Krankheitstage',
    tasks: 'Aufgaben',
    tasksDone: 'Aufgaben erledigt',
    date: 'Datum',
    weekday: 'Wochentag',
    start: 'Beginn',
    end: 'Ende',
    planned: 'Eingeteilt',
    status: 'Status',
    change: 'Änderung',
    absence: 'Abwesenheit',
    status_assigned: 'Besetzt',
    status_open: 'Offen',
    status_dropped: 'Ausgefallen',
    status_unstaffed: 'Unbesetzt',
    reason_manual: 'Manuell',
    reason_swap: 'Tausch',
    reason_cover: 'Vertretung',
    absence_vacation: 'Urlaub',
    absence_sick: 'Krank',
    yes: 'ja',
    total: 'Summe',
    placeholder: '(Platzhalter)',
    weekdays: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
  },
  en: {
    shifts: 'By shift',
    people: 'By person',
    entries: 'Assignments',
    shift: 'Shift',
    person: 'Person',
    days: 'Days',
    staffed: 'Staffed',
    open: 'Open',
    dropped: 'Dropped (absent)',
    unstaffed: 'Unstaffed (important)',
    hours: 'Hours',
    covers: 'Covers',
    swaps: 'Swapped',
    manual: 'Changed manually',
    shiftsCount: 'Shifts',
    weekend: 'Weekend',
    holiday: 'Holiday',
    missed: 'Missed',
    vacation: 'Vacation days',
    sick: 'Sick days',
    tasks: 'Tasks',
    tasksDone: 'Tasks done',
    date: 'Date',
    weekday: 'Weekday',
    start: 'Start',
    end: 'End',
    planned: 'Scheduled',
    status: 'Status',
    change: 'Change',
    absence: 'Absence',
    status_assigned: 'Staffed',
    status_open: 'Open',
    status_dropped: 'Dropped',
    status_unstaffed: 'Unstaffed',
    reason_manual: 'Manual',
    reason_swap: 'Swap',
    reason_cover: 'Cover',
    absence_vacation: 'Vacation',
    absence_sick: 'Sick',
    yes: 'yes',
    total: 'Total',
    placeholder: '(placeholder)',
    weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  },
} as const

export const labels = (locale: Locale) => L[locale]

const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100

/** Tabellen der Auswertung; `views` bestimmt Auswahl und Reihenfolge */
export function reportTables(report: Report, locale: Locale, views: readonly View[] = VIEWS): Table[] {
  const l = L[locale]
  const col = (label: string, kind: ColumnKind = 'count'): Column => ({ label, kind })
  const tables: Record<View, () => Table> = {
    shifts: () => {
      const rows: Cell[][] = report.shifts.map((s) => [s.name, s.days, s.staffed, s.open, s.dropped, s.unstaffed, hours(s.workMinutes), s.changes.cover, s.changes.swap, s.changes.manual])
      const sum = (i: number) => rows.reduce((acc, r) => acc + (r[i] as number), 0)
      if (rows.length > 1) rows.push([l.total, ...[1, 2, 3, 4, 5].map(sum), hours(report.shifts.reduce((a, s) => a + s.workMinutes, 0)), sum(7), sum(8), sum(9)])
      return {
        view: 'shifts',
        title: l.shifts,
        columns: [col(l.shift, 'text'), col(l.days), col(l.staffed), col(l.open), col(l.dropped), col(l.unstaffed), col(l.hours, 'hours'), col(l.covers), col(l.swaps), col(l.manual)],
        rows,
      }
    },
    people: () => {
      // Eine Spalte je Schicht, die im Zeitraum vorkommt (Anzahl Einsätze)
      const shiftCols = report.shifts.map((s) => ({ id: s.shiftId, name: s.name }))
      return {
        view: 'people',
        title: l.people,
        columns: [
          col(l.person, 'text'),
          col(l.shiftsCount),
          col(l.hours, 'hours'),
          col(l.weekend),
          col(l.holiday),
          col(l.covers),
          col(l.swaps),
          col(l.missed),
          col(l.vacation),
          col(l.sick),
          col(l.tasks),
          col(l.tasksDone),
          ...shiftCols.map((s) => col(s.name)),
        ],
        rows: report.people.map((p) => [
          p.placeholder ? `${p.displayName} ${l.placeholder}` : p.displayName,
          p.shifts,
          hours(p.workMinutes),
          p.weekendShifts,
          p.holidayShifts,
          p.covers,
          p.swapsTaken,
          p.missed,
          p.vacationDays,
          p.sickDays,
          p.tasks,
          p.tasksDone,
          ...shiftCols.map((s) => p.perShift.find((x) => x.shiftId === s.id)?.count ?? 0),
        ]),
      }
    },
    entries: () => ({
      view: 'entries',
      title: l.entries,
      columns: [
        col(l.date, 'date'),
        col(l.weekday, 'text'),
        col(l.shift, 'text'),
        col(l.start, 'time'),
        col(l.end, 'time'),
        col(l.hours, 'hours'),
        col(l.person, 'text'),
        col(l.planned, 'text'),
        col(l.status, 'text'),
        col(l.change, 'text'),
        col(l.absence, 'text'),
        col(l.holiday, 'text'),
      ],
      rows: report.entries.map((e) => [
        e.date,
        l.weekdays[weekday(e.date)]!,
        e.shiftName,
        e.start.slice(11, 16),
        e.end.slice(11, 16),
        e.status === 'assigned' ? hours(e.workMinutes) : 0,
        e.displayName,
        e.plannedName,
        l[`status_${e.status}`],
        e.reason ? l[`reason_${e.reason}`] : null,
        e.absence ? l[`absence_${e.absence}`] : null,
        e.holiday ? l.yes : null,
      ]),
    }),
  }
  return views.map((v) => tables[v]())
}

/** Datum in der Sprache: 18.12.2026 bzw. 2026-12-18 */
export function formatDate(date: string, locale: Locale): string {
  return locale === 'de' ? `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}` : date
}

/** Zahl als Text: Stunden mit zwei Nachkommastellen, deutsches Komma */
export function formatCell(value: Cell, kind: ColumnKind, locale: Locale): string {
  if (value === null) return ''
  if (kind === 'date' && typeof value === 'string') return formatDate(value, locale)
  if (kind === 'hours' && typeof value === 'number') {
    const text = value.toFixed(2)
    return locale === 'de' ? text.replace('.', ',') : text
  }
  return String(value)
}
