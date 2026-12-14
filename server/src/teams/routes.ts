import type { FastifyInstance } from 'fastify'
import { audit } from '../audit.ts'
import { requireOrgAdmin, requireOrgMember, teamAccess, type TeamAccess, type TeamRow } from '../access.ts'
import { SUBDIVISIONS } from '../holidays/calc.ts'
import { problems } from '../problem.ts'
import { findPlaceholder } from './placeholders.ts'
import { memberColor } from './colors.ts'
import * as v from '../validate.ts'

export function toTeam(team: TeamRow, access?: Pick<TeamAccess, 'admin' | 'member'>) {
  return {
    id: team.id,
    organizationId: team.organization_id,
    name: team.name,
    color: team.color,
    holidaySubdivision: team.holiday_subdivision,
    holidayMode: team.holiday_mode,
    workdays: team.workdays,
    weekStart: team.week_start,
    officeHours: team.office_hours ?? [],
    sickReportPolicy: team.sick_report_policy,
    createdAt: team.created_at.toISOString(),
    ...(access ? { admin: access.admin, member: access.member } : {}),
  }
}

/** Bürozeiten: höchstens ein Eintrag je Wochentag, Ende nach Anfang, nach Wochentag sortiert; leer = nicht festgelegt */
function officeHours(input: v.Obj): TeamRow['office_hours'] | undefined {
  const value = input.officeHours
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 7) throw problems.invalidInput('Feld "officeHours" muss eine Liste mit höchstens 7 Einträgen sein.')
  const list = value.map((d) => {
    const o = v.body(d)
    const weekday = v.integer(o, 'weekday', 0, 6)
    const startTime = v.time(o, 'startTime')
    const endTime = v.time(o, 'endTime')
    if (weekday === undefined || !startTime || !endTime) throw problems.invalidInput('Jeder Eintrag in "officeHours" braucht "weekday", "startTime" und "endTime".')
    if (endTime <= startTime) throw problems.invalidInput('Bei den Bürozeiten muss das Ende nach dem Anfang liegen.')
    return { weekday, startTime, endTime }
  })
  if (new Set(list.map((d) => d.weekday)).size !== list.length) throw problems.invalidInput('Jeder Wochentag darf in "officeHours" nur einmal vorkommen.')
  return list.sort((a, b) => a.weekday - b.weekday)
}

export async function teamRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  app.get<{ Params: { orgId: string } }>('/v1/organizations/:orgId/teams', async (request) => {
    const actor = await app.actor(request)
    const orgId = v.idParam(request.params.orgId)
    requireOrgMember(actor, orgId)
    const { rows } = await db.query<TeamRow & { is_admin: boolean | null; member_count: number }>(
      `SELECT t.*, m.is_admin, (SELECT count(*)::int FROM team_members x WHERE x.team_id = t.id) AS member_count
       FROM teams t LEFT JOIN team_members m ON m.team_id = t.id AND m.user_id = $2
       WHERE t.organization_id = $1 AND (m.user_id IS NOT NULL OR $3) ORDER BY lower(t.name)`,
      [orgId, actor.userId, actor.orgAdmin],
    )
    return rows.map((r) => ({ ...toTeam(r, { admin: actor.orgAdmin || r.is_admin === true, member: r.is_admin !== null }), memberCount: r.member_count }))
  })

  app.post<{ Params: { orgId: string } }>('/v1/organizations/:orgId/teams', async (request, reply) => {
    const actor = await app.actor(request)
    const orgId = v.idParam(request.params.orgId)
    requireOrgAdmin(actor, orgId)
    const input = v.body(request.body)
    const name = v.name(input)!
    const color = v.color(input, 'color') ?? '#3b6ea5'
    const { rows } = await db.query<TeamRow>('INSERT INTO teams (organization_id, name, color) VALUES ($1, $2, $3) RETURNING *', [orgId, name, color])
    const team = rows[0]!
    await audit(db, { organizationId: orgId, actorId: actor.userId, action: 'create', entity: 'team', entityId: team.id, data: { name } })
    return reply.code(201).send(toTeam(team, { admin: true, member: false }))
  })

  app.get<{ Params: { id: string } }>('/v1/teams/:id', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    return toTeam(access.team, access)
  })

  app.patch<{ Params: { id: string } }>('/v1/teams/:id', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const name = v.name(input, 'name', 100, true)
    const color = v.color(input, 'color')
    let subdivision: string | null | undefined
    if (input.holidaySubdivision !== undefined) {
      subdivision = input.holidaySubdivision as string | null
      if (subdivision !== null && !(SUBDIVISIONS as readonly string[]).includes(subdivision)) throw problems.invalidInput('Unbekanntes Bundesland.')
    }
    const holidayMode = v.oneOf(input, 'holidayMode', ['holiday_shifts', 'off', 'regular', 'per_shift'] as const)
    const workdays = v.integer(input, 'workdays', 1, 127)
    const sickReportPolicy = v.oneOf(input, 'sickReportPolicy', ['self_and_admins', 'members', 'admins'] as const)
    const weekStart = v.integer(input, 'weekStart', 0, 6)
    const office = officeHours(input)
    const { rows } = await db.query<TeamRow>(
      `UPDATE teams SET name = coalesce($2, name), color = coalesce($3, color),
         holiday_subdivision = CASE WHEN $4 THEN $5 ELSE holiday_subdivision END,
         holiday_mode = coalesce($6, holiday_mode), workdays = coalesce($7, workdays),
         sick_report_policy = coalesce($8, sick_report_policy), week_start = coalesce($9, week_start),
         office_hours = coalesce($10::jsonb, office_hours), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [access.team.id, name ?? null, color ?? null, subdivision !== undefined, subdivision ?? null, holidayMode ?? null, workdays ?? null, sickReportPolicy ?? null, weekStart ?? null, office ? JSON.stringify(office) : null],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'update', entity: 'team', entityId: access.team.id, data: input })
    return toTeam(rows[0]!, access)
  })

  app.delete<{ Params: { id: string } }>('/v1/teams/:id', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    requireOrgAdmin(actor, access.team.organization_id)
    await db.query('DELETE FROM teams WHERE id = $1', [access.team.id])
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'delete', entity: 'team', entityId: access.team.id, data: { name: access.team.name } })
    return reply.code(204).send()
  })

  app.get<{ Params: { id: string } }>('/v1/teams/:id/members', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    const { rows } = await db.query<{ user_id: string; display_name: string; email: string | null; is_admin: boolean; is_scheduled: boolean; is_placeholder: boolean; color: string | null }>(
      `SELECT m.user_id, u.display_name, u.email, m.is_admin, m.is_scheduled, u.is_placeholder, m.color FROM team_members m JOIN users u ON u.id = m.user_id
       WHERE m.team_id = $1 ORDER BY lower(u.display_name)`,
      [access.team.id],
    )
    // E-Mail-Adressen sehen nur Admins
    return rows.map((r) => ({
      userId: r.user_id,
      displayName: r.display_name,
      ...(access.admin && r.email ? { email: r.email } : {}),
      admin: r.is_admin,
      scheduled: r.is_scheduled,
      placeholder: r.is_placeholder,
      color: memberColor(r.user_id, r.color),
    }))
  })

  app.post<{ Params: { id: string } }>('/v1/teams/:id/members', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const userId = v.uuid(input, 'userId')!
    const admin = v.boolean(input, 'admin') ?? false
    const scheduled = v.boolean(input, 'scheduled') ?? true
    const person = (await db.query<{ is_placeholder: boolean }>('SELECT is_placeholder FROM users WHERE id = $1 AND organization_id = $2', [userId, access.team.organization_id])).rows[0]
    if (!person) throw problems.invalidInput('Diese Person gehört nicht zur Firma.')
    // Platzhalter gehören zu genau einem Team
    if (person.is_placeholder) throw problems.invalidInput('Platzhalter lassen sich nicht in ein anderes Team übernehmen.')
    await db.query(
      `INSERT INTO team_members (team_id, user_id, is_admin, is_scheduled) VALUES ($1, $2, $3, $4)
       ON CONFLICT (team_id, user_id) DO UPDATE SET is_admin = EXCLUDED.is_admin, is_scheduled = EXCLUDED.is_scheduled`,
      [access.team.id, userId, admin, scheduled],
    )
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'add', entity: 'team_member', entityId: userId, data: { teamId: access.team.id, admin, scheduled } })
    return reply.code(204).send()
  })

  app.patch<{ Params: { id: string; userId: string } }>('/v1/teams/:id/members/:userId', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const userId = v.idParam(request.params.userId)
    const input = v.body(request.body)
    const admin = v.boolean(input, 'admin')
    const scheduled = v.boolean(input, 'scheduled')
    const displayName = v.name(input, 'displayName', 60, true)
    // null = wieder automatisch
    const color = input.color === null ? null : v.color(input, 'color')
    const placeholder = await findPlaceholder(db, access.team.id, userId)
    if (displayName !== undefined) {
      // Namen ändern Team-Admins nur bei Platzhaltern; echte Personen ändern ihren Namen selbst
      if (!placeholder) throw problems.forbidden()
      await db.query('UPDATE users SET display_name = $2, updated_at = now() WHERE id = $1', [userId, displayName])
    }
    if (admin && placeholder) throw problems.invalidInput('Ein Platzhalter kann kein Admin sein.')
    const { rowCount } = await db.query(
      `UPDATE team_members SET is_admin = coalesce($3, is_admin), is_scheduled = coalesce($4, is_scheduled),
         color = CASE WHEN $5 THEN $6 ELSE color END WHERE team_id = $1 AND user_id = $2`,
      [access.team.id, userId, admin ?? null, scheduled ?? null, color !== undefined, color?.toLowerCase() ?? null],
    )
    if (!rowCount) throw problems.notFound()
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'update', entity: 'team_member', entityId: userId, data: { teamId: access.team.id, ...input } })
    return reply.code(204).send()
  })

  app.delete<{ Params: { id: string; userId: string } }>('/v1/teams/:id/members/:userId', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const userId = v.idParam(request.params.userId)
    const placeholder = await findPlaceholder(db, access.team.id, userId)
    if (placeholder) {
      // Platzhalter verschwinden ganz; vorher dürfen sie nirgends mehr eingeplant sein
      const used = (
        await db.query<{ name: string }>(
          `SELECT name FROM shifts WHERE team_id = $1 AND user_id = $2 AND (valid_to IS NULL OR valid_to >= current_date)
           UNION SELECT g.name FROM rotation_groups g JOIN rotation_segments s ON s.group_id = g.id WHERE g.team_id = $1 AND $2 = ANY (s.user_ids)`,
          [access.team.id, userId],
        )
      ).rows.map((r) => r.name)
      if (used.length) throw problems.conflict(`Der Platzhalter ist noch eingeplant: ${used.join(', ')}. Bitte zuerst durch eine echte Person ersetzen oder dort entfernen.`)
      await db.query('DELETE FROM users WHERE id = $1', [userId])
    } else {
      const { rowCount } = await db.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [access.team.id, userId])
      if (!rowCount) throw problems.notFound()
    }
    await audit(db, { organizationId: access.team.organization_id, actorId: actor.userId, action: 'remove', entity: 'team_member', entityId: userId, data: { teamId: access.team.id } })
    return reply.code(204).send()
  })
}
