import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.ts'
import { audit } from '../audit.ts'
import { teamAccess, type Actor, type TeamRow } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { addDays, dayNumber, today } from '../plan/dates.ts'
import { createPlanner, type Task, type TaskEntry } from '../plan/engine.ts'
import { loadTeamRules, teamRegion } from '../plan/load.ts'

export type TaskRow = {
  id: string
  team_id: string
  name: string
  description: string | null
  weekdays: number
  valid_from: string
  valid_to: string | null
  on_holiday: 'skip' | 'run'
  requires_confirmation: boolean
  target: Task['target']
  shift_id: string | null
  rotation_group_id: string | null
  shift_ids: string[]
  start_time: string | null
  end_time: string | null
}

const SELECT = `SELECT id, team_id, name, description, weekdays, valid_from::text, valid_to::text, on_holiday, requires_confirmation,
  target, shift_id, rotation_group_id, shift_ids, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time FROM tasks`

export function toTask(r: TaskRow): Task & { description: string | null; startTime: string | null; endTime: string | null } {
  return {
    id: r.id, name: r.name, description: r.description, weekdays: r.weekdays, validFrom: r.valid_from, validTo: r.valid_to, onHoliday: r.on_holiday,
    requiresConfirmation: r.requires_confirmation, target: r.target, shiftId: r.shift_id, rotationGroupId: r.rotation_group_id, shiftIds: r.shift_ids,
    startTime: r.start_time, endTime: r.end_time,
  }
}

export async function loadTasks(db: Db, teamId: string): Promise<TaskRow[]> {
  return (await db.query<TaskRow>(`${SELECT} WHERE team_id = $1 ORDER BY sort, lower(name)`, [teamId])).rows
}

export type PlannedTask = TaskEntry & {
  /** Von Team-Admins für diesen Tag manuell zugewiesen */
  manual?: true
  name: string
  requiresConfirmation: boolean
  startTime: string | null
  endTime: string | null
  done: boolean
  doneBy: string | null
}

/** Aufgaben eines Teams mit Zuständigen und Erledigt-Stand für einen Zeitraum */
export async function teamTasks(db: Db, team: TeamRow, from: string, to: string): Promise<PlannedTask[]> {
  const rows = await loadTasks(db, team.id)
  if (!rows.length) return []
  const rules = await loadTeamRules(db, team, from, to)
  const planner = createPlanner(rules)
  const entries = planner.tasks(rows.map(toTask), planner.plan(from, to).entries, from, to)
  const done = new Map(
    (
      await db.query<{ task_id: string; date: string; user_id: string | null }>(
        'SELECT task_id, date::text, user_id FROM task_completions WHERE task_id = ANY ($1::uuid[]) AND date BETWEEN $2 AND $3',
        [rows.map((r) => r.id), from, to],
      )
    ).rows.map((c) => [`${c.task_id}|${c.date}`, c.user_id]),
  )
  const manual = new Map(
    (
      await db.query<{ task_id: string; date: string; user_id: string | null }>(
        'SELECT task_id, date::text, user_id FROM task_assignments WHERE task_id = ANY ($1::uuid[]) AND date BETWEEN $2 AND $3',
        [rows.map((r) => r.id), from, to],
      )
    ).rows.map((a) => [`${a.task_id}|${a.date}`, a.user_id]),
  )
  const byId = new Map(rows.map((r) => [r.id, r]))
  return entries.map((planned) => {
    const row = byId.get(planned.taskId)!
    const key = `${planned.taskId}|${planned.date}`
    // Manuelle Zuweisung geht vor die berechnete (auch vor Vertretung und nächster Schicht)
    const e: TaskEntry & { manual?: true } = manual.has(key)
      ? { taskId: planned.taskId, date: planned.date, plannedUserId: planned.plannedUserId, userId: manual.get(key)!, status: manual.get(key) ? 'assigned' : 'open', manual: true, ...(planned.shiftId ? { shiftId: planned.shiftId } : {}) }
      : planned
    return { ...e, name: row.name, requiresConfirmation: row.requires_confirmation, startTime: row.start_time, endTime: row.end_time, done: done.has(key), doneBy: done.get(key) ?? null }
  })
}

type Fields = Omit<TaskRow, 'id' | 'team_id'>

async function fields(db: Db, teamId: string, input: v.Obj, base: Fields | undefined): Promise<Fields> {
  const f: Fields = base
    ? { ...base }
    : { name: '', description: null, weekdays: 31, valid_from: '', valid_to: null, on_holiday: 'skip', requires_confirmation: false, target: 'rotation', shift_id: null, rotation_group_id: null, shift_ids: [], start_time: null, end_time: null }
  const name = v.name(input, 'name', 100, !!base)
  if (name !== undefined) f.name = name
  if (input.description !== undefined) f.description = input.description === null ? null : (v.string(input, 'description', { max: 1000, optional: true }) || null)
  const weekdays = v.integer(input, 'weekdays', 1, 127)
  if (weekdays !== undefined) f.weekdays = weekdays
  const validFrom = v.date(input, 'validFrom', true)
  if (validFrom) f.valid_from = validFrom
  if (input.validTo !== undefined) f.valid_to = input.validTo === null ? null : v.date(input, 'validTo')!
  f.on_holiday = v.oneOf(input, 'onHoliday', ['skip', 'run'] as const) ?? f.on_holiday
  f.requires_confirmation = v.boolean(input, 'requiresConfirmation') ?? f.requires_confirmation
  f.target = v.oneOf(input, 'target', ['shift', 'rotation', 'shift_rotation'] as const) ?? f.target
  if (input.shiftId !== undefined) f.shift_id = (v.uuid(input, 'shiftId', true) as string | null) ?? null
  if (input.rotationGroupId !== undefined) f.rotation_group_id = (v.uuid(input, 'rotationGroupId', true) as string | null) ?? null
  if (input.shiftIds !== undefined) {
    if (!Array.isArray(input.shiftIds) || input.shiftIds.length > 20 || !input.shiftIds.every(v.isUuid)) {
      throw problems.invalidInput('Feld "shiftIds" muss eine Liste mit höchstens 20 Schichten sein.')
    }
    f.shift_ids = input.shiftIds as string[]
  }
  if (input.startTime !== undefined) f.start_time = input.startTime === null ? null : v.time(input, 'startTime')!
  if (input.endTime !== undefined) f.end_time = input.endTime === null ? null : v.time(input, 'endTime')!
  if ((f.start_time === null) !== (f.end_time === null)) throw problems.invalidInput('Bitte Anfangs- und Endzeit angeben oder beide leer lassen.')
  if (!f.valid_from) throw problems.invalidInput('Feld "validFrom" fehlt.')
  if (f.valid_to && f.valid_to < f.valid_from) throw problems.invalidInput('„Gültig bis“ liegt vor „gültig ab“.')
  // Nur die Angaben behalten, die zur Zuordnung passen
  if (f.target !== 'shift') f.shift_id = null
  if (f.target !== 'rotation') f.rotation_group_id = null
  if (f.target !== 'shift_rotation') f.shift_ids = []
  if (f.target === 'shift') {
    if (!f.shift_id) throw problems.invalidInput('Bitte eine Schicht wählen.')
    if (!(await db.query('SELECT 1 FROM shifts WHERE id = $1 AND team_id = $2', [f.shift_id, teamId])).rowCount) throw problems.invalidInput('Unbekannte Schicht.')
  }
  if (f.target === 'rotation') {
    if (!f.rotation_group_id) throw problems.invalidInput('Bitte eine Rotationsgruppe wählen.')
    if (!(await db.query('SELECT 1 FROM rotation_groups WHERE id = $1 AND team_id = $2', [f.rotation_group_id, teamId])).rowCount) {
      throw problems.invalidInput('Unbekannte Rotationsgruppe.')
    }
  }
  if (f.target === 'shift_rotation') {
    if (f.shift_ids.length < 1) throw problems.invalidInput('Bitte mindestens eine Schicht für die Reihenfolge wählen.')
    const { rows } = await db.query<{ id: string }>('SELECT id FROM shifts WHERE id = ANY ($1::uuid[]) AND team_id = $2', [f.shift_ids, teamId])
    if (new Set(rows.map((r) => r.id)).size !== new Set(f.shift_ids).size) throw problems.invalidInput('Unbekannte Schicht in der Reihenfolge.')
  }
  return f
}

const COLUMNS: (keyof Fields)[] = ['name', 'description', 'weekdays', 'valid_from', 'valid_to', 'on_holiday', 'requires_confirmation', 'target', 'shift_id', 'rotation_group_id', 'shift_ids', 'start_time', 'end_time']

async function taskAccess(db: Db, actor: Actor, id: string, need: 'view' | 'admin') {
  const row = (await db.query<TaskRow>(`${SELECT} WHERE id = $1`, [id])).rows[0]
  if (!row) throw problems.notFound()
  return { row, access: await teamAccess(db, actor, row.team_id, need) }
}

export async function taskRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  app.get<{ Params: { id: string } }>('/v1/teams/:id/tasks', async (request) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id))
    return (await loadTasks(db, team.id)).map(toTask)
  })

  app.post<{ Params: { id: string } }>('/v1/teams/:id/tasks', async (request, reply) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const f = await fields(db, team.id, v.body(request.body), undefined)
    const { rows } = await db.query<{ id: string }>(
      // Neue Aufgaben kommen ans Ende der Reihenfolge
      `INSERT INTO tasks (team_id, ${COLUMNS.join(', ')}, sort) VALUES ($1, ${COLUMNS.map((_, i) => `$${i + 2}`).join(', ')},
         (SELECT coalesce(max(sort), 0) + 1 FROM tasks WHERE team_id = $1)) RETURNING id`,
      [team.id, ...COLUMNS.map((c) => f[c])],
    )
    const row = (await db.query<TaskRow>(`${SELECT} WHERE id = $1`, [rows[0]!.id])).rows[0]!
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'create', entity: 'task', entityId: row.id, data: { name: row.name } })
    return reply.code(201).send(toTask(row))
  })

  /** Reihenfolge der Aufgaben festlegen; so erscheinen sie überall */
  app.put<{ Params: { id: string } }>('/v1/teams/:id/tasks/order', async (request) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const ids = v.body(request.body).taskIds
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== 'string')) throw problems.invalidInput('Feld "taskIds" muss eine Liste von IDs sein.')
    const list = (ids as string[]).map((id) => v.idParam(id))
    const known = (await db.query('SELECT id FROM tasks WHERE team_id = $1 AND id = ANY ($2::uuid[])', [team.id, list])).rows.length
    if (known !== new Set(list).size) throw problems.invalidInput('Unbekannte Aufgabe in der Liste.')
    await db.query('UPDATE tasks SET sort = o.i, updated_at = now() FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, i) WHERE tasks.id = o.id', [list])
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'update', entity: 'task_order', entityId: team.id, data: { taskIds: list } })
    return (await loadTasks(db, team.id)).map(toTask)
  })

  app.patch<{ Params: { id: string } }>('/v1/tasks/:id', async (request) => {
    const actor = await app.actor(request)
    const { row, access } = await taskAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const f = await fields(db, row.team_id, input, Object.fromEntries(COLUMNS.map((c) => [c, row[c]])) as Fields)
    await db.query(`UPDATE tasks SET ${COLUMNS.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [row.id, ...COLUMNS.map((c) => f[c])])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'update', entity: 'task', entityId: row.id, data: input })
    return toTask((await db.query<TaskRow>(`${SELECT} WHERE id = $1`, [row.id])).rows[0]!)
  })

  /** Löschen, oder mit ?from=JJJJ-MM-TT ab diesem Tag beenden (Erledigungen davor bleiben) */
  app.delete<{ Params: { id: string }; Querystring: { from?: string } }>('/v1/tasks/:id', async (request, reply) => {
    const actor = await app.actor(request)
    const { row, access } = await taskAccess(db, actor, v.idParam(request.params.id), 'admin')
    const from = request.query.from ? v.dateParam(request.query.from, 'from') : undefined
    if (from && from > row.valid_from) {
      await db.query('UPDATE tasks SET valid_to = $2, updated_at = now() WHERE id = $1', [row.id, addDays(from, -1)])
      await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'end', entity: 'task', entityId: row.id, data: { from } })
    } else {
      await db.query('DELETE FROM tasks WHERE id = $1', [row.id])
      await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'delete', entity: 'task', entityId: row.id, data: { name: row.name } })
    }
    return reply.code(204).send()
  })

  /** Für Team-Admins: Aufgaben mit Bestätigung, die an den letzten Tagen (bis heute) nicht abgehakt wurden */
  app.get<{ Params: { id: string }; Querystring: { days?: string } }>('/v1/teams/:id/tasks/unconfirmed', async (request) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const days = Math.min(Math.max(Number(request.query.days) || 7, 1), 60)
    const { timezone } = await teamRegion(db, team)
    const to = today(timezone)
    const list = await teamTasks(db, team, addDays(to, -(days - 1)), to)
    return list.filter((t) => t.requiresConfirmation && !t.done)
  })

  /** Abhaken: die zuständige Person oder Team-Admins; nicht in der Zukunft */
  app.put<{ Params: { id: string; date: string } }>('/v1/tasks/:id/completions/:date', async (request, reply) => {
    const actor = await app.actor(request)
    const { row, access } = await taskAccess(db, actor, v.idParam(request.params.id), 'view')
    const date = v.dateParam(request.params.date, 'date')
    const entry = await taskEntry(db, access.team, row.id, date)
    if (!entry) throw problems.invalidInput('An diesem Tag ist die Aufgabe nicht fällig.')
    if (!access.admin && entry.userId !== actor.userId) throw problems.forbidden()
    const { timezone } = await teamRegion(db, access.team)
    if (dayNumber(date) > dayNumber(today(timezone))) throw problems.invalidInput('Aufgaben in der Zukunft lassen sich noch nicht abhaken.')
    await db.query('INSERT INTO task_completions (task_id, date, user_id) VALUES ($1, $2, $3) ON CONFLICT (task_id, date) DO NOTHING', [row.id, date, actor.userId])
    return reply.code(204).send()
  })

  /** Team-Admins: Aufgabe an einem Tag einer anderen Person geben (userId null = offen) */
  app.put<{ Params: { id: string; date: string } }>('/v1/tasks/:id/assignments/:date', async (request) => {
    const actor = await app.actor(request)
    const { row, access } = await taskAccess(db, actor, v.idParam(request.params.id), 'admin')
    const date = v.dateParam(request.params.date, 'date')
    const input = v.body(request.body)
    const userId = (v.uuid(input, 'userId', true) as string | null | undefined) ?? null
    if (userId && !(await db.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [access.team.id, userId])).rowCount) {
      throw problems.invalidInput('Die Person ist nicht im Team.')
    }
    if (!(await taskEntry(db, access.team, row.id, date))) throw problems.invalidInput('An diesem Tag ist die Aufgabe nicht fällig.')
    await db.query(
      `INSERT INTO task_assignments (task_id, date, user_id, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (task_id, date) DO UPDATE SET user_id = EXCLUDED.user_id, created_by = EXCLUDED.created_by, created_at = now()`,
      [row.id, date, userId, actor.userId],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'assign', entity: 'task', entityId: row.id, data: { date, userId } })
    return taskEntry(db, access.team, row.id, date)
  })

  app.delete<{ Params: { id: string; date: string } }>('/v1/tasks/:id/assignments/:date', async (request, reply) => {
    const actor = await app.actor(request)
    const { row, access } = await taskAccess(db, actor, v.idParam(request.params.id), 'admin')
    const date = v.dateParam(request.params.date, 'date')
    await db.query('DELETE FROM task_assignments WHERE task_id = $1 AND date = $2', [row.id, date])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'unassign', entity: 'task', entityId: row.id, data: { date } })
    return reply.code(204).send()
  })

  app.delete<{ Params: { id: string; date: string } }>('/v1/tasks/:id/completions/:date', async (request, reply) => {
    const actor = await app.actor(request)
    const { row, access } = await taskAccess(db, actor, v.idParam(request.params.id), 'view')
    const date = v.dateParam(request.params.date, 'date')
    const entry = await taskEntry(db, access.team, row.id, date)
    if (!access.admin && entry?.userId !== actor.userId) throw problems.forbidden()
    await db.query('DELETE FROM task_completions WHERE task_id = $1 AND date = $2', [row.id, date])
    return reply.code(204).send()
  })
}

async function taskEntry(db: Db, team: TeamRow, taskId: string, date: string) {
  return (await teamTasks(db, team, date, date)).find((t) => t.taskId === taskId)
}
