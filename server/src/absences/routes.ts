import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.ts'
import { audit } from '../audit.ts'
import { teamAccess, type Actor, type TeamRow } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { addDays, dayNumber, today } from '../plan/dates.ts'
import { createPlanner, vacationDays } from '../plan/engine.ts'
import { loadTeamRules } from '../plan/load.ts'
import { notify, teamAdmins } from '../notify/notify.ts'

type AbsenceRow = {
  id: string
  organization_id: string
  user_id: string
  kind: 'vacation' | 'sick'
  start_date: string
  end_date: string
  status: 'requested' | 'approved' | 'rejected' | 'cancelled'
  note: string | null
  created_by: string | null
  created_at: Date
  display_name: string
}

const SELECT = `SELECT a.id, a.organization_id, a.user_id, a.kind, a.start_date::text, a.end_date::text, a.status, a.note, a.created_by, a.created_at, u.display_name
  FROM absences a JOIN users u ON u.id = a.user_id`

/** Höchstens ein Jahr am Stück */
const MAX_DAYS = 366

async function teamsOf(db: Db, userId: string): Promise<TeamRow[]> {
  return (await db.query<TeamRow>('SELECT t.* FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1 ORDER BY lower(t.name)', [userId])).rows
}

/** Firmen-Admin der Firma oder Team-Admin in einem Team der Person */
async function isAdminOf(db: Db, actor: Actor, userId: string, organizationId: string): Promise<boolean> {
  if (actor.orgAdmin && actor.organizationId === organizationId) return true
  const { rowCount } = await db.query(
    'SELECT 1 FROM team_members t JOIN team_members a ON a.team_id = t.team_id AND a.user_id = $2 AND a.is_admin WHERE t.user_id = $1',
    [userId, actor.userId],
  )
  return !!rowCount
}

/** Wer krankmelden darf, legt jedes Team fest (Standard: jedes Mitglied für sich und andere) */
async function canReportSick(db: Db, actor: Actor, userId: string, organizationId: string): Promise<boolean> {
  if (actor.orgAdmin && actor.organizationId === organizationId) return true
  const { rows } = await db.query<{ policy: TeamRow['sick_report_policy']; is_admin: boolean }>(
    `SELECT t.sick_report_policy AS policy, a.is_admin FROM team_members m
     JOIN teams t ON t.id = m.team_id JOIN team_members a ON a.team_id = t.id AND a.user_id = $2
     WHERE m.user_id = $1`,
    [userId, actor.userId],
  )
  return rows.some((r) => r.is_admin || r.policy === 'members' || (r.policy === 'self_and_admins' && actor.userId === userId))
}

async function orgToday(db: Db, organizationId: string): Promise<string> {
  const tz = (await db.query<{ timezone: string }>('SELECT timezone FROM organizations WHERE id = $1', [organizationId])).rows[0]!.timezone
  return today(tz)
}

/**
 * Was eine Abwesenheit im Team bedeutet: Urlaubstage nach den Arbeitstagen des Teams und wichtige
 * Schichten der Person im Zeitraum, die (ohne Vertretung) unbesetzt sind bzw. wären.
 */
export async function impact(db: Db, team: TeamRow, userId: string, from: string, to: string) {
  const rules = await loadTeamRules(db, team, from, to)
  const planner = createPlanner(rules)
  const plan = planner.plan(from, to)
  const critical = plan.entries.filter((e) => e.critical && e.plannedUserId === userId)
  return {
    teamId: team.id,
    teamName: team.name,
    days: vacationDays(from, to, team.workdays, planner.holidayOn),
    criticalShifts: critical.map((e) => ({ shiftId: e.shiftId, shiftName: rules.shifts.find((s) => s.id === e.shiftId)?.name ?? '', date: e.date })),
  }
}

async function approvalsOf(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, { teamId: string; teamName: string; status: string; decidedBy: string | null }[]>()
  const { rows } = await db.query<{ absence_id: string; team_id: string; team_name: string; status: string; decided_by: string | null }>(
    `SELECT p.absence_id, p.team_id, t.name AS team_name, p.status, u.display_name AS decided_by
     FROM absence_approvals p JOIN teams t ON t.id = p.team_id LEFT JOIN users u ON u.id = p.decided_by
     WHERE p.absence_id = ANY ($1::uuid[]) ORDER BY lower(t.name)`,
    [ids],
  )
  const map = new Map<string, { teamId: string; teamName: string; status: string; decidedBy: string | null }[]>()
  for (const r of rows) map.set(r.absence_id, [...(map.get(r.absence_id) ?? []), { teamId: r.team_id, teamName: r.team_name, status: r.status, decidedBy: r.decided_by }])
  return map
}

function toAbsence(r: AbsenceRow, approvals: { teamId: string; teamName: string; status: string; decidedBy: string | null }[] = []) {
  return {
    id: r.id,
    userId: r.user_id,
    displayName: r.display_name,
    kind: r.kind,
    from: r.start_date,
    to: r.end_date,
    status: r.status,
    note: r.note,
    createdAt: r.created_at.toISOString(),
    approvals,
  }
}

async function load(db: Db, id: string): Promise<AbsenceRow> {
  const row = (await db.query<AbsenceRow>(`${SELECT} WHERE a.id = $1`, [id])).rows[0]
  if (!row) throw problems.notFound()
  return row
}

function range(input: v.Obj) {
  const from = v.date(input, 'from')!
  const to = v.date(input, 'to')!
  if (to < from) throw problems.invalidInput('„Bis“ liegt vor „von“.')
  if (dayNumber(to) - dayNumber(from) >= MAX_DAYS) throw problems.invalidInput('Höchstens ein Jahr am Stück.')
  return { from, to }
}

/** Keine zwei Abwesenheiten zur selben Zeit (abgelehnte und zurückgenommene zählen nicht) */
async function requireFree(db: Db, userId: string, from: string, to: string, exceptId?: string) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM absences WHERE user_id = $1 AND status IN ('requested', 'approved') AND start_date <= $3 AND end_date >= $2 AND id <> coalesce($4, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [userId, from, to, exceptId ?? null],
  )
  if (rowCount) throw problems.conflict('In diesem Zeitraum ist schon eine Abwesenheit eingetragen.')
}

/** Wichtige Schichten ohne Besetzung, für die Nachricht an die Admins */
async function notifySick(db: Db, actor: Actor, row: AbsenceRow, from: string, to: string) {
  for (const team of await teamsOf(db, row.user_id)) {
    const effect = await impact(db, team, row.user_id, from, to)
    await notify(db, {
      userIds: await teamAdmins(db, team.id),
      event: 'sick_report',
      data: { team: team.name, teamId: team.id, person: row.display_name, from, to, count: effect.criticalShifts.length, link: `/teams/${team.id}` },
      exceptUserId: actor.userId,
    })
  }
}

export async function absenceRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  /** Eigene Abwesenheiten (ab einem Jahr zurück) */
  app.get('/v1/me/absences', async (request) => {
    const actor = await app.actor(request)
    const { rows } = await db.query<AbsenceRow>(`${SELECT} WHERE a.user_id = $1 AND a.end_date >= current_date - 365 ORDER BY a.start_date DESC`, [actor.userId])
    const approvals = await approvalsOf(db, rows.map((r) => r.id))
    return rows.map((r) => toAbsence(r, approvals.get(r.id)))
  })

  /** Vorschau vor dem Antrag: Urlaubstage und wichtige Schichten pro Team */
  app.get<{ Querystring: { from?: string; to?: string } }>('/v1/me/absences/preview', async (request) => {
    const actor = await app.actor(request)
    const { from, to } = range({ from: request.query.from, to: request.query.to })
    return Promise.all((await teamsOf(db, actor.userId)).map((team) => impact(db, team, actor.userId, from, to)))
  })

  /** Urlaub beantragen; die Admins jedes Teams der Person bekommen eine Nachricht */
  app.post('/v1/me/absences', async (request, reply) => {
    const actor = await app.actor(request)
    if (!actor.organizationId) throw problems.forbidden()
    const input = v.body(request.body)
    if (v.oneOf(input, 'kind', ['vacation'] as const) !== 'vacation') throw problems.invalidInput('Feld "kind" muss "vacation" sein; Krankmeldungen über /v1/absences/sick.')
    const { from, to } = range(input)
    const note = v.string(input, 'note', { optional: true, max: 500 })?.trim() || null
    const teams = await teamsOf(db, actor.userId)
    if (!teams.length) throw problems.invalidInput('Du bist in keinem Team.')
    await requireFree(db, actor.userId, from, to)
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO absences (organization_id, user_id, kind, start_date, end_date, status, note, created_by) VALUES ($1, $2, 'vacation', $3, $4, 'requested', $5, $2) RETURNING id`,
      [actor.organizationId, actor.userId, from, to, note],
    )
    const id = rows[0]!.id
    await db.query('INSERT INTO absence_approvals (absence_id, team_id) SELECT $1, unnest($2::uuid[])', [id, teams.map((t) => t.id)])
    const row = await load(db, id)
    for (const team of teams) {
      const effect = await impact(db, team, actor.userId, from, to)
      await notify(db, {
        userIds: await teamAdmins(db, team.id),
        event: 'vacation_requested',
        data: { team: team.name, teamId: team.id, person: row.display_name, from, to, count: effect.criticalShifts.length, link: `/teams/${team.id}/verwaltung?tab=absences` },
        exceptUserId: actor.userId,
      })
    }
    return reply.code(201).send(toAbsence(row, (await approvalsOf(db, [id])).get(id)))
  })

  /** Krankmelden: für sich oder (je nach Team-Einstellung) für andere; alle Team-Admins erfahren es sofort */
  app.post('/v1/absences/sick', async (request, reply) => {
    const actor = await app.actor(request)
    const input = v.body(request.body)
    const userId = (v.uuid(input, 'userId', true) as string | null | undefined) ?? actor.userId
    const { from, to } = range(input)
    const user = (await db.query<{ organization_id: string | null }>('SELECT organization_id FROM users WHERE id = $1', [userId])).rows[0]
    if (!user?.organization_id || user.organization_id !== actor.organizationId) throw problems.notFound()
    if (!(await canReportSick(db, actor, userId, user.organization_id))) throw problems.forbidden()
    await requireFree(db, userId, from, to)
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO absences (organization_id, user_id, kind, start_date, end_date, status, created_by) VALUES ($1, $2, 'sick', $3, $4, 'approved', $5) RETURNING id`,
      [user.organization_id, userId, from, to, actor.userId],
    )
    const row = await load(db, rows[0]!.id)
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'create', entity: 'sick_report', entityId: row.id, data: { userId, from, to } })
    await notifySick(db, actor, row, from, to)
    return reply.code(201).send(toAbsence(row))
  })

  /** Krankmeldung verlängern oder verkürzen */
  app.patch<{ Params: { id: string } }>('/v1/absences/:id', async (request) => {
    const actor = await app.actor(request)
    const row = await load(db, v.idParam(request.params.id))
    if (row.organization_id !== actor.organizationId) throw problems.notFound()
    if (row.kind !== 'sick' || row.status !== 'approved') throw problems.conflict('Nur laufende Krankmeldungen lassen sich ändern.')
    if (!(await canReportSick(db, actor, row.user_id, row.organization_id))) throw problems.forbidden()
    const input = v.body(request.body)
    const { from, to } = range({ from: input.from ?? row.start_date, to: input.to ?? row.end_date })
    await requireFree(db, row.user_id, from, to, row.id)
    await db.query('UPDATE absences SET start_date = $2, end_date = $3, updated_at = now() WHERE id = $1', [row.id, from, to])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'update', entity: 'sick_report', entityId: row.id, data: { from, to } })
    // Admins nur bei Verlängerung erneut benachrichtigen
    if (to > row.end_date) await notifySick(db, actor, row, addDays(row.end_date, 1), to)
    return toAbsence(await load(db, row.id))
  })

  /** Gesund melden: Krankmeldung endet gestern (oder entfällt, wenn sie erst heute beginnt) */
  app.post<{ Params: { id: string } }>('/v1/absences/:id/end', async (request) => {
    const actor = await app.actor(request)
    const row = await load(db, v.idParam(request.params.id))
    if (row.organization_id !== actor.organizationId) throw problems.notFound()
    if (row.kind !== 'sick' || row.status !== 'approved') throw problems.conflict('Nur laufende Krankmeldungen lassen sich beenden.')
    if (row.user_id !== actor.userId && !(await isAdminOf(db, actor, row.user_id, row.organization_id))) throw problems.forbidden()
    const yesterday = addDays(await orgToday(db, row.organization_id), -1)
    if (row.start_date > yesterday) await db.query(`UPDATE absences SET status = 'cancelled', updated_at = now() WHERE id = $1`, [row.id])
    else if (row.end_date > yesterday) await db.query('UPDATE absences SET end_date = $2, updated_at = now() WHERE id = $1', [row.id, yesterday])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'end', entity: 'sick_report', entityId: row.id })
    return toAbsence(await load(db, row.id))
  })

  /**
   * Zurücknehmen: eigenen Urlaub (beantragt oder freigegeben) zieht die Person selbst zurück,
   * eine Krankmeldung nimmt ein Admin zurück.
   */
  app.post<{ Params: { id: string } }>('/v1/absences/:id/cancel', async (request) => {
    const actor = await app.actor(request)
    const row = await load(db, v.idParam(request.params.id))
    if (row.organization_id !== actor.organizationId) throw problems.notFound()
    if (row.status === 'cancelled' || row.status === 'rejected') throw problems.conflict('Diese Abwesenheit gilt schon nicht mehr.')
    const admin = await isAdminOf(db, actor, row.user_id, row.organization_id)
    if (row.kind === 'vacation' ? row.user_id !== actor.userId && !admin : !admin) throw problems.forbidden()
    await db.query(`UPDATE absences SET status = 'cancelled', updated_at = now() WHERE id = $1`, [row.id])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'cancel', entity: row.kind === 'sick' ? 'sick_report' : 'vacation', entityId: row.id })
    return toAbsence(await load(db, row.id), (await approvalsOf(db, [row.id])).get(row.id))
  })

  /** Urlaub im eigenen Team freigeben oder ablehnen; gilt erst, wenn alle Teams freigegeben haben */
  app.post<{ Params: { id: string } }>('/v1/absences/:id/decision', async (request) => {
    const actor = await app.actor(request)
    const row = await load(db, v.idParam(request.params.id))
    if (row.organization_id !== actor.organizationId) throw problems.notFound()
    const input = v.body(request.body)
    const teamId = v.uuid(input, 'teamId')!
    const approve = v.boolean(input, 'approve')
    if (approve === undefined) throw problems.invalidInput('Feld "approve" fehlt.')
    const access = await teamAccess(db, actor, teamId, 'admin')
    if (row.kind !== 'vacation' || row.status !== 'requested') throw problems.conflict('Über diesen Antrag ist schon entschieden.')
    const updated = await db.query(
      `UPDATE absence_approvals SET status = $3, decided_by = $4, decided_at = now() WHERE absence_id = $1 AND team_id = $2`,
      [row.id, teamId, approve ? 'approved' : 'rejected', actor.userId],
    )
    if (!updated.rowCount) throw problems.notFound()
    const states = (await db.query<{ status: string }>('SELECT status FROM absence_approvals WHERE absence_id = $1', [row.id])).rows.map((r) => r.status)
    const status = states.includes('rejected') ? 'rejected' : states.every((s) => s === 'approved') ? 'approved' : 'requested'
    if (status !== 'requested') await db.query('UPDATE absences SET status = $2, updated_at = now() WHERE id = $1', [row.id, status])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: approve ? 'approve' : 'reject', entity: 'vacation', entityId: row.id, data: { teamId } })
    if (status !== 'requested') {
      const person = (await db.query<{ display_name: string }>('SELECT display_name FROM users WHERE id = $1', [actor.userId])).rows[0]!.display_name
      await notify(db, {
        userIds: [row.user_id],
        event: 'vacation_decided',
        data: { team: access.team.name, teamId, person, from: row.start_date, to: row.end_date, accepted: status === 'approved', link: '/abwesenheiten' },
      })
    }
    return toAbsence(await load(db, row.id), (await approvalsOf(db, [row.id])).get(row.id))
  })

  /** Für Team-Admins: Abwesenheiten der Mitglieder; offene Anträge mit Hinweis auf wichtige Schichten */
  app.get<{ Params: { id: string }; Querystring: { from?: string } }>('/v1/teams/:id/absences', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const from = request.query.from ? v.dateParam(request.query.from, 'from') : addDays(await orgToday(db, access.team.organization_id), -30)
    const { rows } = await db.query<AbsenceRow>(
      `${SELECT} JOIN team_members m ON m.user_id = a.user_id AND m.team_id = $1
       WHERE a.end_date >= $2 AND a.status IN ('requested', 'approved') ORDER BY a.start_date, lower(u.display_name)`,
      [access.team.id, from],
    )
    const approvals = await approvalsOf(db, rows.map((r) => r.id))
    return Promise.all(
      rows.map(async (r) => ({
        ...toAbsence(r, approvals.get(r.id)),
        impact: await impact(db, access.team, r.user_id, r.start_date, r.end_date),
      })),
    )
  })
}
