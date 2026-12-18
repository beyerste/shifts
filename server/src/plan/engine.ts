/**
 * Planberechnung: aus Regeln (Schichten, Rotationen, Feiertage) und Ausnahmen (manuelle Änderung, Tausch,
 * Vertretung, Abwesenheit) den Plan für einen Zeitraum bestimmen. Rein rechnend, ohne Datenbank.
 * Die Regeln und ihre Prüfwerte stehen in docs/planregeln.md; test/plan.test.ts prüft genau diese Werte.
 */
import { holidaysForYear, type CustomHoliday, type Holiday } from '../holidays/calc.ts'
import {
  addDays,
  countWeekdays,
  dayNumber,
  eachDay,
  hasWeekday,
  minutesOf,
  weekday,
  zonedTime,
  formatZoned,
  type IsoDate,
} from './dates.ts'

export type HolidayMode = 'holiday_shifts' | 'off' | 'regular' | 'per_shift'

export type Shift = {
  id: string
  name: string
  color: string
  kind: 'regular' | 'holiday'
  /** "HH:MM" */
  startTime: string
  endTime: string
  /** Bit 0 = Montag … Bit 6 = Sonntag; nur normale Schichten */
  weekdays: number
  /** Abweichende Zeiten für einzelne Wochentage (0 = Montag … 6 = Sonntag); sonst gelten startTime/endTime */
  dayTimes?: DayTime[]
  breaks: { minutes: number; start?: string }[]
  validFrom: IsoDate
  validTo: IsoDate | null
  critical: boolean
  onHoliday: 'skip' | 'run'
  holidayScope: 'all' | 'selected'
  holidayKeys: string[]
  holidayWorks: boolean
  assignment: 'fixed' | 'rotation' | 'shift' | 'none'
  userId: string | null
  rotationGroupId: string | null
  sourceShiftId: string | null
  /** Veraltet: der Versatz ergibt sich aus der Reihenfolge der Schichten (sort) */
  rotationOffset: number
  sort?: number
}

export type DayTime = { weekday: number; startTime: string; endTime: string }

export type RotationGroup = {
  id: string
  unit: 'day' | 'week' | 'holiday'
  length: number
  /** Nur wöchentlich: Wochentag des Wechsels (0 = Montag … 6 = Sonntag), Standard Montag */
  changeWeekday?: number
  /** Richtung durch die Reihenfolge: vorwärts (Standard) oder rückwärts */
  direction?: 'forward' | 'backward'
  /** Abschnitte nach Stichtag aufsteigend; der erste beginnt am Startdatum der Gruppe */
  segments: { validFrom: IsoDate; userIds: string[] }[]
}

/** Aufgabe: an eine Schicht gebunden, an eine Rotation aus Personen oder an eine Rotation aus Schichten */
export type Task = {
  id: string
  name: string
  /** Bit 0 = Montag … Bit 6 = Sonntag */
  weekdays: number
  validFrom: IsoDate
  validTo: IsoDate | null
  onHoliday: 'skip' | 'run'
  requiresConfirmation: boolean
  target: 'shift' | 'rotation' | 'shift_rotation'
  shiftId: string | null
  rotationGroupId: string | null
  /** Nur bei shift_rotation: Reihenfolge der Schichten, eine pro fälligem Tag */
  shiftIds: string[]
}

export type TaskEntry = {
  taskId: string
  date: IsoDate
  /** Wer die Aufgabe hat, null = offen */
  userId: string | null
  /** Wer sie ohne Abwesenheit gehabt hätte */
  plannedUserId: string | null
  status: 'assigned' | 'open'
  /** Wegen Abwesenheit an eine andere Person gegangen */
  reassigned?: true
  /** Bei shift_rotation: die Schicht dieses Tages */
  shiftId?: string
  /** Schicht war unbesetzt: Aufgabe ging an die nächste besetzte Schicht (diese) */
  movedToShiftId?: string
}

export type Override = { shiftId: string; date: IsoDate; reason: 'manual' | 'swap' | 'cover'; userId: string | null }
export type Absence = { userId: string; from: IsoDate; to: IsoDate; kind: 'vacation' | 'sick' }

export type TeamRules = {
  timezone: string
  holidayMode: HolidayMode
  subdivision: string | null
  customHolidays: CustomHoliday[]
  shifts: Shift[]
  groups: RotationGroup[]
  overrides?: Override[]
  absences?: Absence[]
}

export type EntryStatus = 'assigned' | 'dropped' | 'unstaffed' | 'open'

export type Entry = {
  date: IsoDate
  shiftId: string
  kind: 'regular' | 'holiday'
  start: string
  end: string
  durationMinutes: number
  workMinutes: number
  critical: boolean
  /** Wer den Einsatz hat (nach allen Ausnahmen), null = niemand */
  userId: string | null
  /** Eingeteilt vor Berücksichtigung von Abwesenheiten */
  plannedUserId: string | null
  status: EntryStatus
  /** Letzte Ausnahme, die die Besetzung geändert hat */
  reason?: Override['reason']
  /** Abwesenheit der eingeteilten Person (Art nur für Admins und die Person selbst) */
  absence?: { userId: string; kind: Absence['kind'] }
}

export type Plan = { from: IsoDate; to: IsoDate; holidays: Holiday[]; entries: Entry[] }

export function createPlanner(rules: TeamRules) {
  const shiftsById = new Map(rules.shifts.map((s) => [s.id, s]))
  const groupsById = new Map(rules.groups.map((g) => [g.id, { ...g, segments: [...g.segments].sort((a, b) => a.validFrom.localeCompare(b.validFrom)) }]))
  const holidayYears = new Map<number, Map<IsoDate, Holiday>>()
  const startPosMemo = new Map<string, number>()

  /** Reihenfolge der Schichten: manuelle Sortierung, bei Gleichstand Anfangszeit und Name */
  const byOrder = (a: Shift, b: Shift) => (a.sort ?? 0) - (b.sort ?? 0) || a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name, 'de')
  /** Versatz einer Schicht: ihre Stelle unter den Schichten derselben Rotation, die an diesem Tag gelten */
  const rotationShiftsOn = (groupId: string | null, date: IsoDate) =>
    rules.shifts
      .filter((s) => s.kind === 'regular' && s.assignment === 'rotation' && s.rotationGroupId === groupId && s.validFrom <= date && (!s.validTo || s.validTo >= date))
      .sort(byOrder)
  const rotationOffsetOf = (shift: Shift, date: IsoDate): number => rotationShiftsOn(shift.rotationGroupId, date).findIndex((s) => s.id === shift.id)

  const holidaysOfYear = (y: number) => {
    let m = holidayYears.get(y)
    if (!m) {
      m = new Map(holidaysForYear(y, rules.subdivision, rules.customHolidays).map((h) => [h.date, h]))
      holidayYears.set(y, m)
    }
    return m
  }
  const holidayOn = (date: IsoDate): Holiday | undefined => holidaysOfYear(Number(date.slice(0, 4))).get(date)

  const inScope = (shift: Shift, h: Holiday) => shift.holidayScope === 'all' || shift.holidayKeys.includes(h.key)
  const validOn = (shift: Shift, date: IsoDate) => date >= shift.validFrom && (shift.validTo === null || date <= shift.validTo)

  /** Feiertage im Geltungsbereich einer Feiertagsschicht in [from, to) */
  const countHolidays = (shift: Shift, from: IsoDate, to: IsoDate) => {
    let count = 0
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      for (const h of holidaysOfYear(y).values()) if (h.date >= from && h.date < to && inScope(shift, h)) count++
    }
    return count
  }

  /** Letzter Tag vor `before` (und ab `from`), an dem die Rotation für diese Schicht weiterzählt */
  const lastCountedDay = (group: RotationGroup, shift: Shift, from: IsoDate, before: IsoDate): IsoDate | undefined => {
    if (before <= from) return undefined
    if (group.unit === 'week') return addDays(before, -1)
    if (group.unit === 'holiday') {
      let last: IsoDate | undefined
      for (let y = Number(from.slice(0, 4)); y <= Number(before.slice(0, 4)); y++) {
        for (const h of holidaysOfYear(y).values()) if (h.date >= from && h.date < before && inScope(shift, h) && (!last || h.date > last)) last = h.date
      }
      return last
    }
    const mask = rotationMask(shift)
    for (let d = addDays(before, -1); d >= from; d = addDays(d, -1)) if (hasWeekday(mask, d)) return d
    return undefined
  }

  /** Beginn der Rotationswoche: der letzte Wechseltag am oder vor `date` */
  const weekStart = (date: IsoDate, changeWeekday: number) => addDays(date, -((weekday(date) - changeWeekday + 7) % 7))

  /** Feiertagsschichten zählen eine tägliche Rotation über alle Wochentage */
  const rotationMask = (shift: Shift) => (shift.kind === 'holiday' ? 127 : shift.weekdays)

  /** Gezählte Perioden seit Beginn eines Abschnitts */
  const periods = (group: RotationGroup, shift: Shift, from: IsoDate, date: IsoDate) => {
    let k: number
    if (group.unit === 'week') k = (dayNumber(weekStart(date, group.changeWeekday ?? 0)) - dayNumber(weekStart(from, group.changeWeekday ?? 0))) / 7
    else if (group.unit === 'holiday') k = countHolidays(shift, from, date)
    else k = countWeekdays(rotationMask(shift), from, date)
    return Math.floor(k / group.length)
  }

  /**
   * Schritt durch die Personenliste je Periode. Am Start bekommt die n-te Schicht der Rotation die n-te Person.
   * Mehrere Schichten: vorwärts wandert jede Person von Schicht zu Schicht (Versatz 0 → 1 → 2), dafür rückt die Liste
   * je Periode um eins zurück; rückwärts von 2 → 1 → 0. Eine Schicht: vorwärts A, B, C; rückwärts A, C, B.
   */
  const step = (group: RotationGroup, shift: Shift, date: IsoDate) => {
    const sign = group.direction === 'backward' ? -1 : 1
    // Nutzt nur eine Schicht die Rotation, ist die Personenliste einfach die Reihenfolge: vorwärts A, B, C
    const several = shift.kind === 'regular' && rotationShiftsOn(group.id, date).length > 1
    return several ? -sign : sign
  }
  const mod = (a: number, n: number) => ((a % n) + n) % n

  /** Startposition eines Abschnitts: weiter mit der Person nach der zuletzt eingeteilten (planregeln.md, Abschnitt 2) */
  const startPos = (group: RotationGroup, shift: Shift, index: number): number => {
    if (index === 0) return 0
    const memoKey = `${group.id}|${shift.id}|${index}`
    const cached = startPosMemo.get(memoKey)
    if (cached !== undefined) return cached
    const prev = group.segments[index - 1]!
    const seg = group.segments[index]!
    let result = 0
    const last = lastCountedDay(group, shift, prev.validFrom, seg.validFrom)
    if (last) {
      const n = prev.userIds.length
      const d = step(group, shift, last)
      const lastPos = mod(startPos(group, shift, index - 1) + d * periods(group, shift, prev.validFrom, last), n)
      const lastUser = prev.userIds[lastPos]!
      if (seg.userIds.includes(lastUser)) {
        // Zuletzt eingeteilte Person ist weiter dabei: weiter mit der nächsten in der neuen Reihenfolge
        result = mod(seg.userIds.indexOf(lastUser) + d, seg.userIds.length)
      } else {
        // Sie ist nicht mehr dabei: wer in der alten Reihenfolge als Nächstes dran gewesen wäre
        for (let j = 1; j < n; j++) {
          const at = seg.userIds.indexOf(prev.userIds[mod(lastPos + d * j, n)]!)
          if (at >= 0) {
            result = at
            break
          }
        }
      }
    }
    startPosMemo.set(memoKey, result)
    return result
  }

  const rotationAssignee = (group: RotationGroup, shift: Shift, offset: number, date: IsoDate): string | null => {
    let index = -1
    for (let i = 0; i < group.segments.length; i++) if (group.segments[i]!.validFrom <= date) index = i
    if (index < 0) return null
    const seg = group.segments[index]!
    const n = seg.userIds.length
    const pos = mod(startPos(group, shift, index) + step(group, shift, date) * periods(group, shift, seg.validFrom, date) + offset, n)
    return seg.userIds[pos] ?? null
  }

  /** Besetzung nach Regeln (ohne Ausnahmen, ohne Feiertage) */
  const ruleAssignee = (shift: Shift, date: IsoDate, depth = 0): string | null => {
    switch (shift.assignment) {
      case 'fixed':
        return shift.userId
      case 'rotation': {
        const group = shift.rotationGroupId ? groupsById.get(shift.rotationGroupId) : undefined
        // Feiertagsschichten mit eigener Rotation zählen nicht zur Schichtfolge
        return group ? rotationAssignee(group, shift, shift.kind === 'regular' ? Math.max(0, rotationOffsetOf(shift, date)) : 0, date) : null
      }
      case 'shift': {
        // Wer die angegebene Schicht an diesem Tag ohne Feiertag gehabt hätte. Findet sie an dem Wochentag
        // nie statt (z. B. Feiertag am Samstag, Schicht nur Mo–Fr): wer sie am letzten Einsatztag davor hatte
        const source = shift.sourceShiftId ? shiftsById.get(shift.sourceShiftId) : undefined
        if (!source || depth > 3 || source.kind !== 'regular' || !source.weekdays) return null
        let day = date
        while (!hasWeekday(source.weekdays, day)) day = addDays(day, -1)
        if (!validOn(source, day)) return null
        return ruleAssignee(source, day, depth + 1)
      }
      default:
        return null
    }
  }

  /** Normale Schicht „wie Schicht X“: wer X an dem Tag tatsächlich hat (mit Tausch, Vertretung, Änderung);
   *  ist diese Person abwesend, gilt sie hier als geplant und fällt ebenso aus.
   *  Findet X an dem Tag nicht statt (Wochentag, Feiertag), gilt, wer X nach den Regeln theoretisch hätte. */
  const sharedAssignee = (shift: Shift, date: IsoDate, depth: number): string | null => {
    const source = shift.sourceShiftId ? shiftsById.get(shift.sourceShiftId) : undefined
    if (!source || depth > 3 || source.kind !== 'regular' || !validOn(source, date)) return null
    if (!occurs(source, date, holidayOn(date))) {
      return source.assignment === 'shift' ? sharedAssignee(source, date, depth + 1) : ruleAssignee(source, date, depth + 1)
    }
    const e = entryFor(source, date, depth + 1)
    return e.userId ?? e.plannedUserId
  }

  /** Findet die Schicht an diesem Tag statt? */
  const occurs = (shift: Shift, date: IsoDate, holiday: Holiday | undefined): boolean => {
    if (!validOn(shift, date)) return false
    if (shift.kind === 'holiday') {
      return !!holiday && (rules.holidayMode === 'holiday_shifts' || rules.holidayMode === 'per_shift') && inScope(shift, holiday) && shift.holidayWorks
    }
    if (!hasWeekday(shift.weekdays, date)) return false
    if (!holiday) return true
    if (rules.holidayMode === 'regular') return true
    if (rules.holidayMode === 'per_shift') return shift.onHoliday === 'run'
    return false
  }

  const overrides = new Map<string, Override[]>()
  for (const o of rules.overrides ?? []) {
    const key = `${o.shiftId}|${o.date}`
    overrides.set(key, [...(overrides.get(key) ?? []), o])
  }
  const ORDER: Override['reason'][] = ['manual', 'swap', 'cover']

  const absenceOf = (userId: string, date: IsoDate) => (rules.absences ?? []).find((a) => a.userId === userId && a.from <= date && a.to >= date)

  const timing = (shift: Shift, date: IsoDate) => {
    const own = shift.dayTimes?.find((d) => d.weekday === weekday(date))
    const startMin = minutesOf(own?.startTime ?? shift.startTime)
    const endMin = minutesOf(own?.endTime ?? shift.endTime)
    const start = zonedTime(date, startMin, rules.timezone)
    const end = zonedTime(endMin <= startMin ? addDays(date, 1) : date, endMin, rules.timezone)
    const durationMinutes = Math.round((end.getTime() - start.getTime()) / 60_000)
    const breakMinutes = shift.breaks.reduce((sum, b) => sum + b.minutes, 0)
    return {
      start: formatZoned(start, rules.timezone),
      end: formatZoned(end, rules.timezone),
      durationMinutes,
      workMinutes: Math.max(0, durationMinutes - breakMinutes),
    }
  }

  const entryFor = (shift: Shift, date: IsoDate, depth = 0): Entry => {
    let userId = shift.kind === 'regular' && shift.assignment === 'shift' ? sharedAssignee(shift, date, depth) : ruleAssignee(shift, date)
    let reason: Override['reason'] | undefined
    const list = overrides.get(`${shift.id}|${date}`) ?? []
    for (const r of ORDER) {
      const o = list.find((x) => x.reason === r)
      if (o) {
        userId = o.userId
        reason = r
      }
    }
    const absence = userId ? absenceOf(userId, date) : undefined
    let status: EntryStatus
    if (userId && !absence) status = 'assigned'
    else if (shift.critical) status = 'unstaffed'
    else status = absence ? 'dropped' : 'open'
    return {
      date,
      shiftId: shift.id,
      kind: shift.kind,
      ...timing(shift, date),
      critical: shift.critical,
      userId: absence ? null : userId,
      plannedUserId: userId,
      status,
      ...(reason ? { reason } : {}),
      ...(absence ? { absence: { userId: absence.userId, kind: absence.kind } } : {}),
    }
  }

  const sorted = [...rules.shifts].sort(
    (a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name),
  )

  /** Aufgaben im Zeitraum (planregeln.md, Abschnitt 6); `entries` ist der Plan desselben Zeitraums */
  const planTasks = (tasks: Task[], entries: Entry[], from: IsoDate, to: IsoDate): TaskEntry[] => {
    const entryOf = new Map(entries.map((e) => [`${e.shiftId}|${e.date}`, e]))
    const result: TaskEntry[] = []
    for (const task of tasks) {
      // Für die Rotation über Personen zählt die Aufgabe wie eine Schicht mit ihren Wochentagen
      const pseudo = { id: `task:${task.id}`, kind: 'regular', weekdays: task.weekdays } as Shift
      for (const date of eachDay(from, to)) {
        if (date < task.validFrom || (task.validTo && date > task.validTo) || !hasWeekday(task.weekdays, date)) continue
        if (task.onHoliday === 'skip' && holidayOn(date)) continue
        if (task.target === 'rotation') {
          const group = task.rotationGroupId ? groupsById.get(task.rotationGroupId) : undefined
          const planned = group ? rotationAssignee(group, pseudo, 0, date) : null
          let userId = planned
          let reassigned = false
          if (planned && absenceOf(planned, date)) {
            // Nächste anwesende Person in der Reihenfolge der Rotation
            const seg = [...group!.segments].reverse().find((s) => s.validFrom <= date)!
            const at = seg.userIds.indexOf(planned)
            userId = null
            for (let j = 1; j < seg.userIds.length; j++) {
              const next = seg.userIds[mod(at + j, seg.userIds.length)]!
              if (!absenceOf(next, date)) {
                userId = next
                break
              }
            }
            reassigned = true
          }
          result.push({ taskId: task.id, date, userId, plannedUserId: planned, status: userId ? 'assigned' : 'open', ...(reassigned && userId ? { reassigned: true as const } : {}) })
          continue
        }
        // An eine Schicht gebunden (fest oder reihum): wer den Einsatz hat, nach allen Ausnahmen und mit Vertretung
        let shiftId = task.shiftId
        if (task.target === 'shift_rotation') {
          if (!task.shiftIds.length) continue
          shiftId = task.shiftIds[countWeekdays(task.weekdays, task.validFrom, date) % task.shiftIds.length]!
        }
        if (!shiftId) continue
        const entry = entryOf.get(`${shiftId}|${date}`)
        // Unbesetzt (auch ohne Vertretung) oder findet an dem Tag nicht statt:
        // die nächste besetzte Schicht des Tages in der Reihenfolge der Schichten
        let holder: Entry | undefined = entry?.userId ? entry : undefined
        if (!holder) {
          // Bei „Schichten im Wechsel“ in der Reihenfolge der Aufgabe, sonst in der Reihenfolge der Schichtliste
          const order = task.target === 'shift_rotation' ? task.shiftIds : sorted.map((s) => s.id)
          const at = order.indexOf(shiftId)
          for (let j = 1; j < order.length && at >= 0; j++) {
            const next = entryOf.get(`${order[mod(at + j, order.length)]!}|${date}`)
            if (next?.userId) {
              holder = next
              break
            }
          }
        }
        result.push({
          taskId: task.id,
          date,
          userId: holder?.userId ?? null,
          plannedUserId: entry?.plannedUserId ?? null,
          status: holder ? 'assigned' : 'open',
          ...(task.target === 'shift_rotation' ? { shiftId } : {}),
          ...(holder && holder !== entry ? { movedToShiftId: holder.shiftId, ...(entry?.plannedUserId ? { reassigned: true as const } : {}) } : {}),
        })
      }
    }
    return result
  }

  return {
    holidayOn,
    ruleAssignee,
    tasks: planTasks,
    /** Plan für [from, to], beide Enden eingeschlossen */
    plan(from: IsoDate, to: IsoDate): Plan {
      const entries: Entry[] = []
      const holidays: Holiday[] = []
      for (const date of eachDay(from, to)) {
        const holiday = holidayOn(date)
        if (holiday) holidays.push(holiday)
        for (const shift of sorted) if (occurs(shift, date, holiday)) entries.push(entryFor(shift, date))
      }
      return { from, to, holidays, entries }
    },
  }
}

/** Urlaubstage: Arbeitstage des Teams ohne Feiertage (planregeln.md, Abschnitt 5) */
export function vacationDays(from: IsoDate, to: IsoDate, workdays: number, holidayOn: (d: IsoDate) => Holiday | undefined): number {
  let count = 0
  for (const d of eachDay(from, to)) if (workdays & (1 << weekday(d)) && !holidayOn(d)) count++
  return count
}

/** Vorschläge für eine Vertretung: anwesende Personen ohne anderen Einsatz an diesem Tag */
export function coverCandidates(entries: Entry[], date: IsoDate, members: string[], absences: Absence[] = []): string[] {
  const busy = new Set(entries.filter((e) => e.date === date && e.plannedUserId).map((e) => e.plannedUserId!))
  return members.filter((m) => !busy.has(m) && !absences.some((a) => a.userId === m && a.from <= date && a.to >= date))
}
