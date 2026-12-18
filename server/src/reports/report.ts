/**
 * Auswertung eines Teams für einen Zeitraum: nach Schichten, nach Personen und als Liste der Einsätze.
 * Rein rechnend aus dem berechneten Plan (inkl. Tausch, Vertretung, Abwesenheit), ohne Datenbank.
 */
import type { Holiday } from '../holidays/calc.ts'
import type { Absence, Entry, Override } from '../plan/engine.ts'
import { vacationDays } from '../plan/engine.ts'
import { weekday, type IsoDate } from '../plan/dates.ts'

export type ReportShift = { id: string; name: string; color: string; kind: 'regular' | 'holiday'; critical: boolean }
export type ReportPerson = { id: string; displayName: string; color: string; placeholder: boolean }
export type ReportTask = { date: IsoDate; userId: string | null; done: boolean }

export type ReportInput = {
  from: IsoDate
  to: IsoDate
  entries: Entry[]
  holidays: Holiday[]
  /** In der Reihenfolge des Teams */
  shifts: ReportShift[]
  people: ReportPerson[]
  /** Eingeplante Mitglieder: erscheinen auch ohne Einsatz in der Auswertung nach Personen */
  members: string[]
  absences: Absence[]
  tasks: ReportTask[]
  /** Arbeitstage des Teams (Bit 0 = Montag) für Urlaubs- und Krankheitstage */
  workdays: number
  holidayOn: (date: IsoDate) => Holiday | undefined
  /** Nur diese Schicht bzw. Person auswerten */
  shiftId?: string
  userId?: string
}

type Changes = Record<Override['reason'], number>

export type ShiftRow = {
  shiftId: string
  name: string
  color: string
  critical: boolean
  /** Tage, an denen die Schicht stattfindet */
  days: number
  staffed: number
  /** Ohne Person (keine Regel greift oder niemand eingetragen) */
  open: number
  /** Ausgefallen, weil die eingeteilte Person abwesend ist */
  dropped: number
  /** Wichtige Schicht ohne Besetzung */
  unstaffed: number
  /** Arbeitszeit ohne Pausen, nur besetzte Einsätze */
  workMinutes: number
  changes: Changes
  people: { userId: string; displayName: string; count: number; workMinutes: number }[]
}

export type PersonRow = {
  userId: string
  displayName: string
  color: string
  placeholder: boolean
  shifts: number
  workMinutes: number
  weekendShifts: number
  holidayShifts: number
  /** Als Vertretung übernommen */
  covers: number
  /** Durch Tausch übernommen */
  swapsTaken: number
  /** Eingeteilt, aber wegen Abwesenheit nicht gearbeitet */
  missed: number
  vacationDays: number
  sickDays: number
  tasks: number
  tasksDone: number
  perShift: { shiftId: string; count: number; workMinutes: number }[]
}

export type EntryRow = {
  date: IsoDate
  shiftId: string
  shiftName: string
  start: string
  end: string
  workMinutes: number
  userId: string | null
  displayName: string | null
  plannedUserId: string | null
  plannedName: string | null
  status: Entry['status']
  reason: Override['reason'] | null
  absence: Absence['kind'] | null
  holiday: boolean
}

export type Report = {
  from: IsoDate
  to: IsoDate
  shiftId: string | null
  userId: string | null
  totals: { entries: number; staffed: number; open: number; dropped: number; unstaffed: number; workMinutes: number; vacationDays: number; sickDays: number }
  shifts: ShiftRow[]
  people: PersonRow[]
  entries: EntryRow[]
}

const isWeekend = (date: IsoDate) => weekday(date) >= 5
const noChanges = (): Changes => ({ manual: 0, swap: 0, cover: 0 })

export function buildReport(input: ReportInput): Report {
  const { from, to } = input
  const holidayDates = new Set(input.holidays.map((h) => h.date))
  const shiftsById = new Map(input.shifts.map((s) => [s.id, s]))
  const peopleById = new Map(input.people.map((p) => [p.id, p]))
  const nameOf = (id: string | null) => (id ? (peopleById.get(id)?.displayName ?? '') : null)

  const entries = input.entries
    .filter((e) => shiftsById.has(e.shiftId))
    .filter((e) => !input.shiftId || e.shiftId === input.shiftId)
    .filter((e) => !input.userId || e.userId === input.userId || e.plannedUserId === input.userId)
    .sort((a, b) => a.start.localeCompare(b.start) || order(a.shiftId) - order(b.shiftId))
  function order(id: string) {
    return input.shifts.findIndex((s) => s.id === id)
  }

  // Nach Schichten
  const shifts: ShiftRow[] = []
  for (const s of input.shifts) {
    if (input.shiftId && s.id !== input.shiftId) continue
    const own = entries.filter((e) => e.shiftId === s.id)
    // Schichten, die im Zeitraum nie stattfinden, nur zeigen, wenn ausdrücklich gewählt
    if (!own.length && !input.shiftId) continue
    const row: ShiftRow = {
      shiftId: s.id,
      name: s.name,
      color: s.color,
      critical: s.critical,
      days: own.length,
      staffed: 0,
      open: 0,
      dropped: 0,
      unstaffed: 0,
      workMinutes: 0,
      changes: noChanges(),
      people: [],
    }
    const per = new Map<string, { count: number; workMinutes: number }>()
    for (const e of own) {
      if (e.status === 'assigned') row.staffed++
      else if (e.status === 'open') row.open++
      else if (e.status === 'dropped') row.dropped++
      else row.unstaffed++
      if (e.reason) row.changes[e.reason]++
      if (e.status === 'assigned' && e.userId) {
        row.workMinutes += e.workMinutes
        const p = per.get(e.userId) ?? { count: 0, workMinutes: 0 }
        p.count++
        p.workMinutes += e.workMinutes
        per.set(e.userId, p)
      }
    }
    row.people = [...per]
      .map(([userId, p]) => ({ userId, displayName: nameOf(userId)!, ...p }))
      .sort((a, b) => b.count - a.count || a.displayName.localeCompare(b.displayName, 'de'))
    shifts.push(row)
  }

  // Nach Personen: eingeplante Mitglieder und alle, die im Zeitraum vorkommen
  const ids = new Set<string>(input.members)
  for (const e of entries) for (const id of [e.userId, e.plannedUserId]) if (id) ids.add(id)
  for (const t of input.tasks) if (t.userId) ids.add(t.userId)
  const absenceDays = (userId: string, kind: Absence['kind']) =>
    input.absences
      .filter((a) => a.userId === userId && a.kind === kind && a.from <= to && a.to >= from)
      .reduce((sum, a) => sum + vacationDays(a.from < from ? from : a.from, a.to > to ? to : a.to, input.workdays, input.holidayOn), 0)

  const people: PersonRow[] = []
  for (const id of ids) {
    if (input.userId && id !== input.userId) continue
    const person = peopleById.get(id)
    if (!person) continue
    const worked = entries.filter((e) => e.userId === id && e.status === 'assigned')
    const per = new Map<string, { count: number; workMinutes: number }>()
    for (const e of worked) {
      const p = per.get(e.shiftId) ?? { count: 0, workMinutes: 0 }
      p.count++
      p.workMinutes += e.workMinutes
      per.set(e.shiftId, p)
    }
    const tasks = input.tasks.filter((t) => t.userId === id)
    people.push({
      userId: id,
      displayName: person.displayName,
      color: person.color,
      placeholder: person.placeholder,
      shifts: worked.length,
      workMinutes: worked.reduce((sum, e) => sum + e.workMinutes, 0),
      weekendShifts: worked.filter((e) => isWeekend(e.date)).length,
      holidayShifts: worked.filter((e) => e.kind === 'holiday' || holidayDates.has(e.date)).length,
      covers: worked.filter((e) => e.reason === 'cover').length,
      swapsTaken: worked.filter((e) => e.reason === 'swap').length,
      missed: entries.filter((e) => e.plannedUserId === id && e.absence?.userId === id).length,
      vacationDays: absenceDays(id, 'vacation'),
      sickDays: absenceDays(id, 'sick'),
      tasks: tasks.length,
      tasksDone: tasks.filter((t) => t.done).length,
      perShift: input.shifts.filter((s) => per.has(s.id)).map((s) => ({ shiftId: s.id, ...per.get(s.id)! })),
    })
  }
  people.sort((a, b) => a.displayName.localeCompare(b.displayName, 'de'))
  // Bei Auswahl einer Schicht nur Personen mit Einsätzen in dieser Schicht
  const shownPeople = input.shiftId ? people.filter((p) => p.shifts > 0 || p.missed > 0) : people

  const rows: EntryRow[] = entries.map((e) => ({
    date: e.date,
    shiftId: e.shiftId,
    shiftName: shiftsById.get(e.shiftId)!.name,
    start: e.start,
    end: e.end,
    workMinutes: e.workMinutes,
    userId: e.userId,
    displayName: nameOf(e.userId),
    plannedUserId: e.plannedUserId,
    plannedName: nameOf(e.plannedUserId),
    status: e.status,
    reason: e.reason ?? null,
    absence: e.absence?.kind ?? null,
    holiday: e.kind === 'holiday' || holidayDates.has(e.date),
  }))

  return {
    from,
    to,
    shiftId: input.shiftId ?? null,
    userId: input.userId ?? null,
    totals: {
      entries: entries.length,
      staffed: shifts.reduce((s, r) => s + r.staffed, 0),
      open: shifts.reduce((s, r) => s + r.open, 0),
      dropped: shifts.reduce((s, r) => s + r.dropped, 0),
      unstaffed: shifts.reduce((s, r) => s + r.unstaffed, 0),
      workMinutes: shifts.reduce((s, r) => s + r.workMinutes, 0),
      vacationDays: shownPeople.reduce((s, p) => s + p.vacationDays, 0),
      sickDays: shownPeople.reduce((s, p) => s + p.sickDays, 0),
    },
    shifts,
    people: shownPeople,
    entries: rows,
  }
}
