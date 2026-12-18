import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.ts'
import { audit } from '../audit.ts'
import { teamAccess, type Actor, type TeamAccess } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { addDays } from './dates.ts'
import { SHIFT_SELECT, loadGroups, toShift, type ShiftRow } from './load.ts'
import type { DayTime } from './engine.ts'

/** Personen müssen im Team sein */
async function requireMembers(db: Db, teamId: string, userIds: string[]) {
  if (!userIds.length) return
  const { rows } = await db.query<{ user_id: string }>('SELECT user_id FROM team_members WHERE team_id = $1 AND user_id = ANY ($2::uuid[])', [teamId, userIds])
  if (new Set(rows.map((r) => r.user_id)).size !== new Set(userIds).size) throw problems.invalidInput('Alle Personen müssen im Team sein.')
}

type ShiftFields = {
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
  assignment: ShiftRow['assignment']
  user_id: string | null
  rotation_group_id: string | null
  source_shift_id: string | null
  rotation_offset: number
  sort: number
}

const COLUMNS: (keyof ShiftFields)[] = [
  'name', 'color', 'kind', 'start_time', 'end_time', 'weekdays', 'day_times', 'breaks', 'valid_from', 'valid_to', 'is_critical', 'on_holiday',
  'holiday_scope', 'holiday_keys', 'holiday_works', 'assignment', 'user_id', 'rotation_group_id', 'source_shift_id', 'rotation_offset', 'sort',
]

function breaks(input: v.Obj): ShiftFields['breaks'] | undefined {
  const value = input.breaks
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 5) throw problems.invalidInput('Feld "breaks" muss eine Liste mit höchstens 5 Pausen sein.')
  return value.map((b) => {
    const o = v.body(b)
    const minutes = v.integer(o, 'minutes', 1, 240)
    if (minutes === undefined) throw problems.invalidInput('Jede Pause braucht "minutes".')
    const start = v.time(o, 'start')
    return start ? { minutes, start } : { minutes }
  })
}

/** Abweichende Zeiten pro Wochentag: höchstens ein Eintrag je Tag, nach Wochentag sortiert */
function dayTimes(input: v.Obj): DayTime[] | undefined {
  const value = input.dayTimes
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 7) throw problems.invalidInput('Feld "dayTimes" muss eine Liste mit höchstens 7 Einträgen sein.')
  const list = value.map((d) => {
    const o = v.body(d)
    const weekday = v.integer(o, 'weekday', 0, 6)
    const startTime = v.time(o, 'startTime')
    const endTime = v.time(o, 'endTime')
    if (weekday === undefined || !startTime || !endTime) throw problems.invalidInput('Jeder Eintrag in "dayTimes" braucht "weekday", "startTime" und "endTime".')
    return { weekday, startTime, endTime }
  })
  if (new Set(list.map((d) => d.weekday)).size !== list.length) throw problems.invalidInput('Jeder Wochentag darf in "dayTimes" nur einmal vorkommen.')
  return list.sort((a, b) => a.weekday - b.weekday)
}

/** Eingaben übernehmen und gegen den bisherigen Stand (oder Standardwerte) prüfen */
async function shiftFields(db: Db, teamId: string, input: v.Obj, base: ShiftFields | undefined, selfId?: string): Promise<ShiftFields> {
  const f: ShiftFields = base
    ? { ...base }
    : {
        name: '', color: '#3b6ea5', kind: 'regular', start_time: '', end_time: '', weekdays: 31, day_times: [], breaks: [], valid_from: '', valid_to: null,
        is_critical: false, on_holiday: 'skip', holiday_scope: 'all', holiday_keys: [], holiday_works: true, assignment: 'none',
        user_id: null, rotation_group_id: null, source_shift_id: null, rotation_offset: 0, sort: 0,
      }
  const maybe = <K extends keyof ShiftFields>(key: K, value: ShiftFields[K] | undefined) => {
    if (value !== undefined) f[key] = value
  }
  maybe('name', v.name(input, 'name', 100, !!base))
  maybe('color', v.color(input, 'color') ?? undefined)
  if (!base) maybe('kind', v.oneOf(input, 'kind', ['regular', 'holiday'] as const))
  maybe('start_time', v.time(input, 'startTime'))
  maybe('end_time', v.time(input, 'endTime'))
  maybe('weekdays', v.integer(input, 'weekdays', 0, 127))
  maybe('day_times', dayTimes(input))
  maybe('breaks', breaks(input))
  maybe('valid_from', v.date(input, 'validFrom', true))
  if (input.validTo !== undefined) f.valid_to = input.validTo === null ? null : v.date(input, 'validTo')!
  maybe('is_critical', v.boolean(input, 'critical'))
  maybe('on_holiday', v.oneOf(input, 'onHoliday', ['skip', 'run'] as const))
  maybe('holiday_scope', v.oneOf(input, 'holidayScope', ['all', 'selected'] as const))
  if (input.holidayKeys !== undefined) {
    if (!Array.isArray(input.holidayKeys) || input.holidayKeys.length > 50 || input.holidayKeys.some((k) => typeof k !== 'string' || k.length > 60)) {
      throw problems.invalidInput('Feld "holidayKeys" muss eine Liste von Feiertagen sein.')
    }
    f.holiday_keys = input.holidayKeys as string[]
  }
  maybe('holiday_works', v.boolean(input, 'holidayWorks'))
  maybe('assignment', v.oneOf(input, 'assignment', ['fixed', 'rotation', 'shift', 'none'] as const))
  if (input.userId !== undefined) f.user_id = (v.uuid(input, 'userId', true) as string | null) ?? null
  if (input.rotationGroupId !== undefined) f.rotation_group_id = (v.uuid(input, 'rotationGroupId', true) as string | null) ?? null
  if (input.sourceShiftId !== undefined) f.source_shift_id = (v.uuid(input, 'sourceShiftId', true) as string | null) ?? null
  maybe('rotation_offset', v.integer(input, 'rotationOffset', 0, 100))
  maybe('sort', v.integer(input, 'sort', -1000, 1000))

  if (!f.start_time || !f.end_time) throw problems.invalidInput('Start- und Endzeit fehlen.')
  if (!f.valid_from) throw problems.invalidInput('Feld "validFrom" fehlt.')
  if (f.valid_to && f.valid_to < f.valid_from) throw problems.invalidInput('„Gültig bis“ liegt vor „gültig ab“.')
  if (f.kind === 'regular' && f.weekdays === 0) throw problems.invalidInput('Bitte mindestens einen Wochentag wählen.')
  // Feiertagsschicht, an der nicht gearbeitet wird: braucht keine Besetzung und ist nie unbesetzt
  if (f.kind === 'holiday' && !f.holiday_works) {
    f.assignment = 'none'
    f.is_critical = false
  }
  // Nur die Angaben behalten, die zur Besetzung passen
  if (f.assignment !== 'fixed') f.user_id = null
  if (f.assignment !== 'rotation') f.rotation_group_id = null
  if (f.assignment !== 'shift') f.source_shift_id = null
  if (f.assignment === 'fixed') {
    if (!f.user_id) throw problems.invalidInput('Bitte eine Person wählen.')
    await requireMembers(db, teamId, [f.user_id])
  }
  if (f.assignment === 'rotation') {
    if (!f.rotation_group_id) throw problems.invalidInput('Bitte eine Rotationsgruppe wählen.')
    const ok = (await db.query('SELECT 1 FROM rotation_groups WHERE id = $1 AND team_id = $2', [f.rotation_group_id, teamId])).rowCount
    if (!ok) throw problems.invalidInput('Unbekannte Rotationsgruppe.')
  }
  if (f.assignment === 'shift') {
    if (!f.source_shift_id || f.source_shift_id === selfId) throw problems.invalidInput('Bitte eine andere Schicht wählen.')
    const ok = (await db.query(`SELECT 1 FROM shifts WHERE id = $1 AND team_id = $2 AND kind = 'regular'`, [f.source_shift_id, teamId])).rowCount
    if (!ok) throw problems.invalidInput('Die gewählte Schicht muss eine normale Schicht im selben Team sein.')
  }
  return f
}

async function insertShift(db: Db, teamId: string, f: ShiftFields): Promise<ShiftRow> {
  const values = COLUMNS.map((c) => (c === 'breaks' || c === 'day_times' ? JSON.stringify(f[c]) : f[c]))
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO shifts (team_id, ${COLUMNS.join(', ')}) VALUES ($1, ${COLUMNS.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
    [teamId, ...values],
  )
  return (await db.query<ShiftRow>(`${SHIFT_SELECT} WHERE id = $1`, [rows[0]!.id])).rows[0]!
}

async function shiftAccess(app: FastifyInstance, actor: Actor, id: string, need: 'view' | 'admin'): Promise<{ row: ShiftRow; access: TeamAccess }> {
  const row = (await app.deps.db.query<ShiftRow>(`${SHIFT_SELECT} WHERE id = $1`, [id])).rows[0]
  if (!row) throw problems.notFound()
  return { row, access: await teamAccess(app.deps.db, actor, row.team_id, need) }
}

export async function shiftRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  app.get<{ Params: { id: string }; Querystring: { all?: string } }>('/v1/teams/:id/shifts', async (request) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id))
    // Standard: nur Schichten, die heute oder später gelten
    const all = request.query.all === 'true'
    const { rows } = await db.query<ShiftRow>(
      `${SHIFT_SELECT} WHERE team_id = $1 AND ($2 OR valid_to IS NULL OR valid_to >= current_date) ORDER BY kind, sort, start_time, lower(name)`,
      [team.id, all],
    )
    return rows.map(toShift)
  })

  app.post<{ Params: { id: string } }>('/v1/teams/:id/shifts', async (request, reply) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const fields = await shiftFields(db, team.id, input, undefined)
    // Ohne Angabe kommt eine neue Schicht ans Ende der Reihenfolge
    if (input.sort === undefined) fields.sort = (await db.query<{ next: number }>('SELECT coalesce(max(sort), 0) + 1 AS next FROM shifts WHERE team_id = $1', [team.id])).rows[0]!.next
    const row = await insertShift(db, team.id, fields)
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'create', entity: 'shift', entityId: row.id, data: { name: row.name } })
    return reply.code(201).send(toShift(row))
  })

  /** Reihenfolge der Schichten festlegen; sie bestimmt auch den Versatz in Rotationen */
  app.put<{ Params: { id: string } }>('/v1/teams/:id/shifts/order', async (request) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const ids = input.shiftIds
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== 'string')) throw problems.invalidInput('Feld "shiftIds" muss eine Liste von IDs sein.')
    const list = (ids as string[]).map((id) => v.idParam(id))
    const known = (await db.query<{ id: string }>('SELECT id FROM shifts WHERE team_id = $1 AND id = ANY ($2::uuid[])', [team.id, list])).rows.length
    if (known !== new Set(list).size) throw problems.invalidInput('Unbekannte Schicht in der Liste.')
    await db.query('UPDATE shifts SET sort = o.i, updated_at = now() FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, i) WHERE shifts.id = o.id', [list])
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'update', entity: 'shift_order', entityId: team.id, data: { shiftIds: list } })
    const { rows } = await db.query<ShiftRow>(`${SHIFT_SELECT} WHERE team_id = $1 AND (valid_to IS NULL OR valid_to >= current_date) ORDER BY kind, sort, start_time, lower(name)`, [team.id])
    return rows.map(toShift)
  })

  /**
   * Ändern. Mit `effectiveFrom` (nach dem bisherigen Beginn) bleibt die Vergangenheit unverändert:
   * Die alte Fassung endet am Vortag, ab dem Stichtag gilt eine neue Fassung mit eigener ID.
   */
  app.patch<{ Params: { id: string } }>('/v1/shifts/:id', async (request) => {
    const actor = await app.actor(request)
    const { row, access } = await shiftAccess(app, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const effectiveFrom = v.date(input, 'effectiveFrom', true)
    const base = Object.fromEntries(COLUMNS.map((c) => [c, row[c]])) as ShiftFields
    if (effectiveFrom && effectiveFrom > row.valid_from) {
      if (row.valid_to && effectiveFrom > row.valid_to) throw problems.invalidInput('Der Stichtag liegt nach dem Ende der Schicht.')
      const fields = await shiftFields(db, row.team_id, { ...input, validFrom: effectiveFrom }, base, row.id)
      const client = await db.connect()
      let created: ShiftRow
      try {
        await client.query('BEGIN')
        await client.query('UPDATE shifts SET valid_to = $2, updated_at = now() WHERE id = $1', [row.id, addDays(effectiveFrom, -1)])
        created = await insertShift(client as unknown as Db, row.team_id, fields)
        // Feiertagsschichten, die sich auf die alte Fassung beziehen, und Änderungen ab dem Stichtag mitnehmen
        await client.query('UPDATE shifts SET source_shift_id = $2 WHERE source_shift_id = $1 AND (valid_to IS NULL OR valid_to >= $3)', [row.id, created.id, effectiveFrom])
        await client.query('UPDATE plan_overrides SET shift_id = $2 WHERE shift_id = $1 AND date >= $3', [row.id, created.id, effectiveFrom])
        // Aufgaben hängen an der neuen Fassung
        await client.query('UPDATE tasks SET shift_id = $2 WHERE shift_id = $1', [row.id, created.id])
        await client.query('UPDATE tasks SET shift_ids = array_replace(shift_ids, $1::uuid, $2::uuid) WHERE $1::uuid = ANY (shift_ids)', [row.id, created.id])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
      await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'update', entity: 'shift', entityId: row.id, data: { ...input, newId: created.id } })
      return toShift(created)
    }
    const fields = await shiftFields(db, row.team_id, input, base, row.id)
    await db.query(
      `UPDATE shifts SET ${COLUMNS.filter((c) => c !== 'kind').map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
      [row.id, ...COLUMNS.filter((c) => c !== 'kind').map((c) => (c === 'breaks' || c === 'day_times' ? JSON.stringify(fields[c]) : fields[c]))],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'update', entity: 'shift', entityId: row.id, data: input })
    return toShift((await db.query<ShiftRow>(`${SHIFT_SELECT} WHERE id = $1`, [row.id])).rows[0]!)
  })

  /** Löschen, oder mit ?from=JJJJ-MM-TT ab diesem Tag beenden (Vergangenheit bleibt im Plan) */
  app.delete<{ Params: { id: string }; Querystring: { from?: string } }>('/v1/shifts/:id', async (request, reply) => {
    const actor = await app.actor(request)
    const { row, access } = await shiftAccess(app, actor, v.idParam(request.params.id), 'admin')
    if (request.query.from) {
      const from = v.dateParam(request.query.from, 'from')
      if (from > row.valid_from) {
        await db.query('UPDATE shifts SET valid_to = $2, updated_at = now() WHERE id = $1', [row.id, addDays(from, -1)])
        await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'end', entity: 'shift', entityId: row.id, data: { from } })
        return reply.code(204).send()
      }
    }
    await db.query('DELETE FROM shifts WHERE id = $1', [row.id])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'delete', entity: 'shift', entityId: row.id, data: { name: row.name } })
    return reply.code(204).send()
  })

  // Rotationsgruppen
  app.get<{ Params: { id: string } }>('/v1/teams/:id/rotation-groups', async (request) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id))
    return loadGroups(db, team.id)
  })

  const userIds = (input: v.Obj) => {
    const ids = input.userIds
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200 || !ids.every(v.isUuid)) {
      throw problems.invalidInput('Feld "userIds" muss eine Liste mit mindestens einer Person sein.')
    }
    if (new Set(ids).size !== ids.length) throw problems.invalidInput('Jede Person darf nur einmal in der Reihenfolge stehen.')
    return (ids as string[]).map((id) => id.toLowerCase())
  }

  app.post<{ Params: { id: string } }>('/v1/teams/:id/rotation-groups', async (request, reply) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const name = v.name(input)!
    const unit = v.oneOf(input, 'unit', ['day', 'week', 'holiday'] as const)
    if (!unit) throw problems.invalidInput('Feld "unit" fehlt.')
    const length = v.integer(input, 'length', 1, 52) ?? 1
    // Wechseltag nur bei wöchentlicher Rotation; später nicht änderbar, sonst verschöbe sich der bisherige Plan
    const changeWeekday = unit === 'week' ? (v.integer(input, 'changeWeekday', 0, 6) ?? 0) : 0
    const direction = v.oneOf(input, 'direction', ['forward', 'backward'] as const) ?? 'forward'
    const startDate = v.date(input, 'startDate')!
    const ids = userIds(input)
    await requireMembers(db, team.id, ids)
    const { rows } = await db.query<{ id: string }>(
      'INSERT INTO rotation_groups (team_id, name, period_unit, period_length, change_weekday, direction, start_date) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [team.id, name, unit, length, changeWeekday, direction, startDate],
    )
    const id = rows[0]!.id
    await db.query('INSERT INTO rotation_segments (group_id, valid_from, user_ids) VALUES ($1, $2, $3)', [id, startDate, ids])
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'create', entity: 'rotation_group', entityId: id, data: { name, unit, length, changeWeekday, direction, startDate, userIds: ids } })
    return reply.code(201).send((await loadGroups(db, team.id)).find((g) => g.id === id))
  })

  const groupAccess = async (actor: Actor, id: string) => {
    const group = (await db.query<{ id: string; team_id: string; start_date: string }>('SELECT id, team_id, start_date::text FROM rotation_groups WHERE id = $1', [id])).rows[0]
    if (!group) throw problems.notFound()
    return { group, access: await teamAccess(db, actor, group.team_id, 'admin') }
  }

  app.patch<{ Params: { id: string } }>('/v1/rotation-groups/:id', async (request) => {
    const actor = await app.actor(request)
    const { group, access } = await groupAccess(actor, v.idParam(request.params.id))
    const input = v.body(request.body)
    const name = v.name(input, 'name', 100, true)
    // Die Richtung darf sich ändern: sie gilt dann für den ganzen Plan der Gruppe
    const direction = v.oneOf(input, 'direction', ['forward', 'backward'] as const)
    if (name) await db.query('UPDATE rotation_groups SET name = $2 WHERE id = $1', [group.id, name])
    if (direction) await db.query('UPDATE rotation_groups SET direction = $2 WHERE id = $1', [group.id, direction])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'update', entity: 'rotation_group', entityId: group.id, data: { name, direction } })
    return (await loadGroups(db, group.team_id)).find((g) => g.id === group.id)
  })

  /** Neue Reihenfolge ab einem Stichtag (am Startdatum: ersetzt die erste) */
  app.put<{ Params: { id: string } }>('/v1/rotation-groups/:id/members', async (request) => {
    const actor = await app.actor(request)
    const { group, access } = await groupAccess(actor, v.idParam(request.params.id))
    const input = v.body(request.body)
    const validFrom = v.date(input, 'validFrom')!
    if (validFrom < group.start_date) throw problems.invalidInput('Der Stichtag liegt vor dem Start der Rotation.')
    const ids = userIds(input)
    await requireMembers(db, group.team_id, ids)
    await db.query(
      `INSERT INTO rotation_segments (group_id, valid_from, user_ids) VALUES ($1, $2, $3)
       ON CONFLICT (group_id, valid_from) DO UPDATE SET user_ids = EXCLUDED.user_ids`,
      [group.id, validFrom, ids],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'update', entity: 'rotation_members', entityId: group.id, data: { validFrom, userIds: ids } })
    return (await loadGroups(db, group.team_id)).find((g) => g.id === group.id)
  })

  app.delete<{ Params: { id: string; validFrom: string } }>('/v1/rotation-groups/:id/members/:validFrom', async (request, reply) => {
    const actor = await app.actor(request)
    const { group, access } = await groupAccess(actor, v.idParam(request.params.id))
    const validFrom = v.dateParam(request.params.validFrom, 'validFrom')
    if (validFrom === group.start_date) throw problems.invalidInput('Die erste Reihenfolge lässt sich nur ersetzen, nicht löschen.')
    await db.query('DELETE FROM rotation_segments WHERE group_id = $1 AND valid_from = $2', [group.id, validFrom])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'delete', entity: 'rotation_members', entityId: group.id, data: { validFrom } })
    return reply.code(204).send()
  })

  app.delete<{ Params: { id: string } }>('/v1/rotation-groups/:id', async (request, reply) => {
    const actor = await app.actor(request)
    const { group, access } = await groupAccess(actor, v.idParam(request.params.id))
    const used = (await db.query('SELECT 1 FROM shifts WHERE rotation_group_id = $1', [group.id])).rowCount
    if (used) throw problems.conflict('Die Rotationsgruppe wird noch von Schichten genutzt.')
    await db.query('DELETE FROM rotation_groups WHERE id = $1', [group.id])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'delete', entity: 'rotation_group', entityId: group.id })
    return reply.code(204).send()
  })
}
