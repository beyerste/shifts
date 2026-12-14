import type { FastifyInstance } from 'fastify'
import { audit } from '../audit.ts'
import { teamAccess, type TeamRow } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { dayNumber, today } from './dates.ts'
import { createPlanner, coverCandidates, type Entry } from './engine.ts'
import { loadTeamRules, teamRegion } from './load.ts'
import { memberColor } from '../teams/colors.ts'
import { notify } from '../notify/notify.ts'
import { teamTasks } from '../tasks/routes.ts'
import { loadCalendar } from '../calendar/routes.ts'

/** Höchstens etwas mehr als ein Jahr auf einmal */
const MAX_DAYS = 400

function range(query: { from?: string; to?: string }) {
  const from = v.dateParam(query.from, 'from')
  const to = v.dateParam(query.to, 'to')
  if (to < from) throw problems.invalidInput('"to" liegt vor "from".')
  if (dayNumber(to) - dayNumber(from) >= MAX_DAYS) throw problems.invalidInput(`Höchstens ${MAX_DAYS} Tage auf einmal.`)
  return { from, to }
}

export async function teamPlan(app: FastifyInstance, team: TeamRow, from: string, to: string, admin: boolean, viewerId?: string) {
  const { db } = app.deps
  const rules = await loadTeamRules(db, team, from, to)
  const plan = createPlanner(rules).plan(from, to)
  const userIds = new Set<string>()
  for (const e of plan.entries) for (const id of [e.userId, e.plannedUserId]) if (id) userIds.add(id)
  const tasks = await teamTasks(db, team, from, to)
  for (const t of tasks) for (const id of [t.userId, t.plannedUserId]) if (id) userIds.add(id)
  // Alle eingeplanten Mitglieder, damit der Plan auch Personen ohne Schicht zeigt
  const members = (
    await db.query<{ user_id: string }>(
      `SELECT m.user_id FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND m.is_scheduled ORDER BY lower(u.display_name)`,
      [team.id],
    )
  ).rows.map((r) => r.user_id)
  for (const id of members) userIds.add(id)
  const { rows } = await db.query<{ id: string; display_name: string; color: string | null }>(
    `SELECT u.id, u.display_name, m.color FROM users u LEFT JOIN team_members m ON m.user_id = u.id AND m.team_id = $2
     WHERE u.id = ANY ($1::uuid[])`,
    [[...userIds], team.id],
  )
  const absences = (rules.absences ?? []).map((a) =>
    admin || a.userId === viewerId ? { userId: a.userId, from: a.from, to: a.to, kind: a.kind } : { userId: a.userId, from: a.from, to: a.to },
  )
  // Art der Abwesenheit (Urlaub, Krankheit) sehen nur Admins und die Person selbst; alle anderen sehen „fällt aus“
  const entries = admin ? plan.entries : plan.entries.map((e) => (e.absence && e.absence.userId !== viewerId ? { ...e, absence: { userId: e.absence.userId } } : e))
  return {
    from,
    to,
    holidays: plan.holidays,
    entries,
    // Zeilen im Plan nach Anfangszeit, bei gleicher Zeit nach Name
    shifts: [...rules.shifts]
      .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name, 'de'))
      .map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind, critical: s.critical, startTime: s.startTime, endTime: s.endTime })),
    people: rows.map((r) => ({ id: r.id, displayName: r.display_name, color: memberColor(r.id, r.color) })),
    // Eingeplante Mitglieder in alphabetischer Reihenfolge, und ihre Abwesenheiten (Art wie bei den Einsätzen nur für Admins und die Person selbst)
    members,
    absences,
    tasks,
    // Kalendereinträge der Firma und des Teams
    calendar: await loadCalendar(db, team.organization_id, [team.id], from, to),
  }
}

async function entryOf(app: FastifyInstance, team: TeamRow, shiftId: string, date: string) {
  const plan = createPlanner(await loadTeamRules(app.deps.db, team, date, date)).plan(date, date)
  return plan.entries.find((e) => e.shiftId === shiftId)
}

/**
 * Wer durch eine Änderung einen Einsatz bekommt oder verliert, erfährt es; die Person, die
 * geändert hat, nicht. Vergangene Tage lösen keine Nachricht aus.
 */
export async function notifyChange(app: FastifyInstance, team: TeamRow, actorId: string, shiftId: string, date: string, before: Entry | undefined) {
  const { db } = app.deps
  const { timezone } = await teamRegion(db, team)
  if (date < today(timezone)) return
  const after = await entryOf(app, team, shiftId, date)
  if (before?.userId === after?.userId) return
  const shift = (await db.query<{ name: string }>('SELECT name FROM shifts WHERE id = $1', [shiftId])).rows[0]
  const person = (await db.query<{ display_name: string }>('SELECT display_name FROM users WHERE id = $1', [actorId])).rows[0]?.display_name ?? ''
  const entry = after ?? before
  const data = {
    team: team.name,
    teamId: team.id,
    shift: shift?.name,
    date,
    time: entry ? `${entry.start.slice(11, 16)}–${entry.end.slice(11, 16)}` : undefined,
    person,
    link: `/teams/${team.id}`,
  }
  if (after?.userId) await notify(db, { userIds: [after.userId], event: 'plan_changed', data: { ...data, accepted: true }, exceptUserId: actorId })
  if (before?.userId) await notify(db, { userIds: [before.userId], event: 'plan_changed', data: { ...data, accepted: false }, exceptUserId: actorId })
}

/** Eigene Einsätze, Aufgaben, Feiertage und Kalender über alle Teams einer Person */
export async function myPlan(app: FastifyInstance, userId: string, organizationId: string | null, from: string, to: string) {
  const { db } = app.deps
  const teams = (await db.query<TeamRow>(
    'SELECT t.* FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1 ORDER BY lower(t.name)',
    [userId],
  )).rows

  const entries = []
  const tasks = []
  const holidays: Record<string, unknown[]> = {}
  for (const team of teams) {
    const plan = await teamPlan(app, team, from, to, true)
    holidays[team.id] = plan.holidays
    for (const t of plan.tasks) if (t.userId === userId) tasks.push({ ...t, teamId: team.id, teamName: team.name })
    for (const e of plan.entries) {
      if (e.userId !== userId && e.plannedUserId !== userId) continue
      const shift = plan.shifts.find((s) => s.id === e.shiftId)!
      entries.push({ ...e, teamId: team.id, teamName: team.name, teamColor: team.color, shiftName: shift.name, shiftColor: shift.color })
    }
  }
  entries.sort((a, b) => a.start.localeCompare(b.start))
  // Stabil nach Datum: innerhalb eines Tages bleibt die Reihenfolge der Aufgaben im Team erhalten
  tasks.sort((a, b) => a.date.localeCompare(b.date))
  const calendar = organizationId ? await loadCalendar(db, organizationId, teams.map((t) => t.id), from, to) : []
  return { from, to, entries, tasks, holidays, calendar, teams: teams.map((t) => ({ id: t.id, name: t.name, color: t.color })) }
}

export async function planRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>('/v1/teams/:id/plan', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    const { from, to } = range(request.query)
    return teamPlan(app, access.team, from, to, access.admin, actor.userId)
  })

  /** Eigene Einsätze über alle Teams */
  app.get<{ Querystring: { from?: string; to?: string } }>('/v1/me/plan', async (request) => {
    const actor = await app.actor(request)
    const { from, to } = range(request.query)
    return myPlan(app, actor.userId, actor.organizationId, from, to)
  })

  /** Manuelle Änderung eines Einsatzes durch Team-Admins (userId null = niemand) */
  app.put<{ Params: { id: string } }>('/v1/teams/:id/plan/overrides', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const shiftId = v.uuid(input, 'shiftId')!
    const date = v.date(input, 'date')!
    const userId = (v.uuid(input, 'userId', true) as string | null | undefined) ?? null
    const shift = (await db.query('SELECT 1 FROM shifts WHERE id = $1 AND team_id = $2', [shiftId, access.team.id])).rowCount
    if (!shift) throw problems.invalidInput('Unbekannte Schicht.')
    if (userId) {
      const member = (await db.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [access.team.id, userId])).rowCount
      if (!member) throw problems.invalidInput('Die Person ist nicht im Team.')
    }
    const before = await entryOf(app, access.team, shiftId, date)
    await db.query(
      `INSERT INTO plan_overrides (team_id, shift_id, date, reason, user_id, created_by) VALUES ($1, $2, $3, 'manual', $4, $5)
       ON CONFLICT (shift_id, date, reason) DO UPDATE SET user_id = EXCLUDED.user_id, created_by = EXCLUDED.created_by, created_at = now()`,
      [access.team.id, shiftId, date, userId, actor.userId],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'override', entity: 'plan', entityId: shiftId, data: { date, userId } })
    await notifyChange(app, access.team, actor.userId, shiftId, date, before)
    return teamPlan(app, access.team, date, date, true)
  })

  /** Vorschläge für eine Vertretung: anwesende, eingeplante Mitglieder ohne anderen Einsatz an dem Tag */
  app.get<{ Params: { id: string }; Querystring: { date?: string } }>('/v1/teams/:id/plan/cover-candidates', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const date = v.dateParam(request.query.date, 'date')
    const rules = await loadTeamRules(db, access.team, date, date)
    const plan = createPlanner(rules).plan(date, date)
    const members = (await db.query<{ user_id: string; display_name: string }>(
      `SELECT m.user_id, u.display_name FROM team_members m JOIN users u ON u.id = m.user_id
       WHERE m.team_id = $1 AND m.is_scheduled ORDER BY lower(u.display_name)`,
      [access.team.id],
    )).rows
    const free = new Set(coverCandidates(plan.entries, date, members.map((m) => m.user_id), rules.absences))
    return members.filter((m) => free.has(m.user_id)).map((m) => ({ userId: m.user_id, displayName: m.display_name }))
  })

  /** Vertretung für eine wichtige Schicht eintragen (nur Team-Admins) */
  app.put<{ Params: { id: string } }>('/v1/teams/:id/plan/covers', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const shiftId = v.uuid(input, 'shiftId')!
    const date = v.date(input, 'date')!
    const userId = v.uuid(input, 'userId')!
    const shift = (await db.query<{ is_critical: boolean }>('SELECT is_critical FROM shifts WHERE id = $1 AND team_id = $2', [shiftId, access.team.id])).rows[0]
    if (!shift) throw problems.invalidInput('Unbekannte Schicht.')
    if (!shift.is_critical) throw problems.conflict('Vertretungen gibt es nur für wichtige Schichten.')
    const member = (await db.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [access.team.id, userId])).rowCount
    if (!member) throw problems.invalidInput('Die Person ist nicht im Team.')
    const before = await entryOf(app, access.team, shiftId, date)
    if (!before) throw problems.invalidInput('An diesem Tag gibt es diese Schicht nicht.')
    const rules = await loadTeamRules(db, access.team, date, date)
    if (rules.absences?.some((a) => a.userId === userId && a.from <= date && a.to >= date)) throw problems.conflict('Die Person ist an diesem Tag abwesend.')
    await db.query(
      `INSERT INTO plan_overrides (team_id, shift_id, date, reason, user_id, created_by) VALUES ($1, $2, $3, 'cover', $4, $5)
       ON CONFLICT (shift_id, date, reason) DO UPDATE SET user_id = EXCLUDED.user_id, created_by = EXCLUDED.created_by, created_at = now()`,
      [access.team.id, shiftId, date, userId, actor.userId],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'cover', entity: 'plan', entityId: shiftId, data: { date, userId } })
    await notifyChange(app, access.team, actor.userId, shiftId, date, before)
    return teamPlan(app, access.team, date, date, true)
  })

  app.delete<{ Params: { id: string }; Querystring: { shiftId?: string; date?: string } }>('/v1/teams/:id/plan/covers', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const shiftId = v.idParam(request.query.shiftId)
    const date = v.dateParam(request.query.date, 'date')
    const before = await entryOf(app, access.team, shiftId, date)
    await db.query(`DELETE FROM plan_overrides WHERE team_id = $1 AND shift_id = $2 AND date = $3 AND reason = 'cover'`, [access.team.id, shiftId, date])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'uncover', entity: 'plan', entityId: shiftId, data: { date } })
    await notifyChange(app, access.team, actor.userId, shiftId, date, before)
    return reply.code(204).send()
  })

  app.delete<{ Params: { id: string }; Querystring: { shiftId?: string; date?: string } }>('/v1/teams/:id/plan/overrides', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const shiftId = v.idParam(request.query.shiftId)
    const date = v.dateParam(request.query.date, 'date')
    const before = await entryOf(app, access.team, shiftId, date)
    await db.query(`DELETE FROM plan_overrides WHERE team_id = $1 AND shift_id = $2 AND date = $3 AND reason = 'manual'`, [access.team.id, shiftId, date])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'reset', entity: 'plan', entityId: shiftId, data: { date } })
    await notifyChange(app, access.team, actor.userId, shiftId, date, before)
    return reply.code(204).send()
  })
}
