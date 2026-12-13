import type { Db } from '../db.ts'
import type { TeamRow } from '../access.ts'
import type { CustomHoliday } from '../holidays/calc.ts'
import type { Absence, DayTime, Override, RotationGroup, Shift, TeamRules } from './engine.ts'
import type { IsoDate } from './dates.ts'

export type ShiftRow = {
  id: string
  team_id: string
  name: string
  color: string
  kind: 'regular' | 'holiday'
  start_time: string
  end_time: string
  weekdays: number
  day_times: DayTime[]
  breaks: { minutes: number; start?: string }[]
  valid_from: string
  valid_to: string | null
  is_critical: boolean
  on_holiday: 'skip' | 'run'
  holiday_scope: 'all' | 'selected'
  holiday_keys: string[]
  holiday_works: boolean
  assignment: Shift['assignment']
  user_id: string | null
  rotation_group_id: string | null
  source_shift_id: string | null
  rotation_offset: number
  sort: number
}

/** Datumsspalten als Text holen (kein Umweg über JavaScript-Date und Zeitzonen) */
export const SHIFT_SELECT = `
  SELECT id, team_id, name, color, kind, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time,
    weekdays, day_times, breaks, valid_from::text, valid_to::text, is_critical, on_holiday, holiday_scope, holiday_keys, holiday_works,
    assignment, user_id, rotation_group_id, source_shift_id, rotation_offset, sort
  FROM shifts`

export function toShift(row: ShiftRow): Shift {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    kind: row.kind,
    startTime: row.start_time,
    endTime: row.end_time,
    weekdays: row.weekdays,
    dayTimes: row.day_times,
    breaks: row.breaks,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    critical: row.is_critical,
    onHoliday: row.on_holiday,
    holidayScope: row.holiday_scope,
    holidayKeys: row.holiday_keys,
    holidayWorks: row.holiday_works,
    assignment: row.assignment,
    userId: row.user_id,
    rotationGroupId: row.rotation_group_id,
    sourceShiftId: row.source_shift_id,
    rotationOffset: row.rotation_offset,
    sort: row.sort,
  }
}

export type GroupRow = { id: string; team_id: string; name: string; period_unit: RotationGroup['unit']; period_length: number; change_weekday: number; direction: 'forward' | 'backward'; start_date: string }

export async function loadGroups(db: Db, teamId: string): Promise<(RotationGroup & { name: string; startDate: IsoDate })[]> {
  const groups = (
    await db.query<GroupRow>('SELECT id, team_id, name, period_unit, period_length, change_weekday, direction, start_date::text FROM rotation_groups WHERE team_id = $1 ORDER BY lower(name)', [teamId])
  ).rows
  const segments = (
    await db.query<{ group_id: string; valid_from: string; user_ids: string[] }>(
      `SELECT s.group_id, s.valid_from::text, s.user_ids FROM rotation_segments s JOIN rotation_groups g ON g.id = s.group_id
       WHERE g.team_id = $1 ORDER BY s.valid_from`,
      [teamId],
    )
  ).rows
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    unit: g.period_unit,
    length: g.period_length,
    changeWeekday: g.change_weekday,
    direction: g.direction,
    startDate: g.start_date,
    segments: segments.filter((s) => s.group_id === g.id).map((s) => ({ validFrom: s.valid_from, userIds: s.user_ids })),
  }))
}

export async function loadCustomHolidays(db: Db, organizationId: string, teamId: string | null): Promise<(CustomHoliday & { teamId: string | null })[]> {
  const { rows } = await db.query<{ id: string; team_id: string | null; kind: 'extra' | 'suppress'; date: string | null; yearly: boolean; name: string | null; holiday_key: string | null }>(
    `SELECT id, team_id, kind, date::text, yearly, name, holiday_key FROM custom_holidays
     WHERE organization_id = $1 AND (team_id IS NULL OR team_id = $2) ORDER BY date NULLS LAST, created_at`,
    [organizationId, teamId],
  )
  return rows.map((r) =>
    r.kind === 'extra'
      ? { id: r.id, teamId: r.team_id, kind: 'extra' as const, date: r.date!, yearly: r.yearly, name: r.name! }
      : { id: r.id, teamId: r.team_id, kind: 'suppress' as const, holidayKey: r.holiday_key! },
  )
}

export async function teamRegion(db: Db, team: TeamRow): Promise<{ timezone: string; subdivision: string | null }> {
  const org = (await db.query<{ timezone: string; holiday_subdivision: string | null }>('SELECT timezone, holiday_subdivision FROM organizations WHERE id = $1', [team.organization_id])).rows[0]!
  return { timezone: org.timezone, subdivision: team.holiday_subdivision ?? org.holiday_subdivision }
}

/** Alle Regeln und Ausnahmen eines Teams für die Planberechnung */
export async function loadTeamRules(db: Db, team: TeamRow, from: IsoDate, to: IsoDate): Promise<TeamRules> {
  const region = await teamRegion(db, team)
  const shifts = (await db.query<ShiftRow>(`${SHIFT_SELECT} WHERE team_id = $1`, [team.id])).rows.map(toShift)
  const overrides = (
    await db.query<{ shift_id: string; date: string; reason: Override['reason']; user_id: string | null }>(
      'SELECT shift_id, date::text, reason, user_id FROM plan_overrides WHERE team_id = $1 AND date BETWEEN $2 AND $3',
      [team.id, from, to],
    )
  ).rows.map((o) => ({ shiftId: o.shift_id, date: o.date, reason: o.reason, userId: o.user_id }))
  // Freigegebener Urlaub und Krankheit der Teammitglieder wirken im Plan
  const absences = (
    await db.query<{ user_id: string; start_date: string; end_date: string; kind: Absence['kind'] }>(
      `SELECT a.user_id, a.start_date::text, a.end_date::text, a.kind FROM absences a
       JOIN team_members m ON m.user_id = a.user_id AND m.team_id = $1
       WHERE a.status = 'approved' AND a.start_date <= $3 AND a.end_date >= $2`,
      [team.id, from, to],
    )
  ).rows.map((a) => ({ userId: a.user_id, from: a.start_date, to: a.end_date, kind: a.kind }))
  return {
    timezone: region.timezone,
    holidayMode: team.holiday_mode,
    subdivision: region.subdivision,
    customHolidays: await loadCustomHolidays(db, team.organization_id, team.id),
    shifts,
    groups: await loadGroups(db, team.id),
    overrides,
    absences,
  }
}
