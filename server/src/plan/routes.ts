import type { FastifyInstance } from 'fastify'
import { audit } from '../audit.ts'
import { teamAccess, type TeamRow } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { dayNumber } from './dates.ts'
import { createPlanner } from './engine.ts'
import { loadTeamRules } from './load.ts'
import { memberColor } from '../teams/colors.ts'

/** Höchstens etwas mehr als ein Jahr auf einmal */
const MAX_DAYS = 400

function range(query: { from?: string; to?: string }) {
  const from = v.dateParam(query.from, 'from')
  const to = v.dateParam(query.to, 'to')
  if (to < from) throw problems.invalidInput('"to" liegt vor "from".')
  if (dayNumber(to) - dayNumber(from) >= MAX_DAYS) throw problems.invalidInput(`Höchstens ${MAX_DAYS} Tage auf einmal.`)
  return { from, to }
}

export async function teamPlan(app: FastifyInstance, team: TeamRow, from: string, to: string, admin: boolean) {
  const { db } = app.deps
  const rules = await loadTeamRules(db, team, from, to)
  const plan = createPlanner(rules).plan(from, to)
  const userIds = new Set<string>()
  for (const e of plan.entries) for (const id of [e.userId, e.plannedUserId]) if (id) userIds.add(id)
  const { rows } = await db.query<{ id: string; display_name: string; color: string | null }>(
    `SELECT u.id, u.display_name, m.color FROM users u LEFT JOIN team_members m ON m.user_id = u.id AND m.team_id = $2
     WHERE u.id = ANY ($1::uuid[])`,
    [[...userIds], team.id],
  )
  // Art der Abwesenheit (Urlaub, Krankheit) sehen nur Admins; alle anderen sehen „fällt aus“
  const entries = admin ? plan.entries : plan.entries.map((e) => (e.absence ? { ...e, absence: { userId: e.absence.userId } } : e))
  return {
    from,
    to,
    holidays: plan.holidays,
    entries,
    // Zeilen im Plan nach Anfangszeit, bei gleicher Zeit nach Name
    shifts: [...rules.shifts]
      .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name, 'de'))
      .map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind, critical: s.critical, startTime: s.startTime, endTime: s.endTime })),
    people: rows.map((r) => ({ id: r.id, displayName: r.display_name, color: memberColor(r.id, r.color) })),
  }
}

export async function planRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>('/v1/teams/:id/plan', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    const { from, to } = range(request.query)
    return teamPlan(app, access.team, from, to, access.admin)
  })

  /** Eigene Einsätze über alle Teams */
  app.get<{ Querystring: { from?: string; to?: string } }>('/v1/me/plan', async (request) => {
    const actor = await app.actor(request)
    const { from, to } = range(request.query)
    const teams = (await db.query<TeamRow>(
      'SELECT t.* FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1 ORDER BY lower(t.name)',
      [actor.userId],
    )).rows
    const entries = []
    const holidays: Record<string, unknown[]> = {}
    for (const team of teams) {
      const plan = await teamPlan(app, team, from, to, true)
      holidays[team.id] = plan.holidays
      for (const e of plan.entries) {
        if (e.userId !== actor.userId && e.plannedUserId !== actor.userId) continue
        const shift = plan.shifts.find((s) => s.id === e.shiftId)!
        entries.push({ ...e, teamId: team.id, teamName: team.name, teamColor: team.color, shiftName: shift.name, shiftColor: shift.color })
      }
    }
    entries.sort((a, b) => a.start.localeCompare(b.start))
    return { from, to, entries, holidays, teams: teams.map((t) => ({ id: t.id, name: t.name, color: t.color })) }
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
    await db.query(
      `INSERT INTO plan_overrides (team_id, shift_id, date, reason, user_id, created_by) VALUES ($1, $2, $3, 'manual', $4, $5)
       ON CONFLICT (shift_id, date, reason) DO UPDATE SET user_id = EXCLUDED.user_id, created_by = EXCLUDED.created_by, created_at = now()`,
      [access.team.id, shiftId, date, userId, actor.userId],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'override', entity: 'plan', entityId: shiftId, data: { date, userId } })
    return teamPlan(app, access.team, date, date, true)
  })

  app.delete<{ Params: { id: string }; Querystring: { shiftId?: string; date?: string } }>('/v1/teams/:id/plan/overrides', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const shiftId = v.idParam(request.query.shiftId)
    const date = v.dateParam(request.query.date, 'date')
    await db.query(`DELETE FROM plan_overrides WHERE team_id = $1 AND shift_id = $2 AND date = $3 AND reason = 'manual'`, [access.team.id, shiftId, date])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'reset', entity: 'plan', entityId: shiftId, data: { date } })
    return reply.code(204).send()
  })
}
