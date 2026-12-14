import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.ts'
import { audit } from '../audit.ts'
import { requireOrgMember, teamAccess, type Actor } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'

type Row = {
  id: string
  organization_id: string
  team_id: string | null
  date_from: string
  date_to: string
  title: string
  note: string | null
  start_time: string | null
  end_time: string | null
  team_name: string | null
}

const SELECT = `
  SELECT c.id, c.organization_id, c.team_id, c.date_from::text, c.date_to::text, c.title, c.note,
    to_char(c.start_time, 'HH24:MI') AS start_time, to_char(c.end_time, 'HH24:MI') AS end_time, t.name AS team_name
  FROM calendar_entries c LEFT JOIN teams t ON t.id = c.team_id`

export type CalendarEntry = ReturnType<typeof toEntry>

function toEntry(row: Row) {
  return { id: row.id, teamId: row.team_id, teamName: row.team_name, from: row.date_from, to: row.date_to, title: row.title, note: row.note, startTime: row.start_time, endTime: row.end_time }
}

/** Einträge der Firma und der angegebenen Teams, die den Zeitraum berühren */
export async function loadCalendar(db: Db, organizationId: string, teamIds: string[], from: string, to: string): Promise<CalendarEntry[]> {
  const { rows } = await db.query<Row>(
    `${SELECT} WHERE c.organization_id = $1 AND (c.team_id IS NULL OR c.team_id = ANY ($2::uuid[])) AND c.date_from <= $4 AND c.date_to >= $3
     ORDER BY c.date_from, c.team_id NULLS FIRST, lower(c.title)`,
    [organizationId, teamIds, from, to],
  )
  return rows.map(toEntry)
}

/** Für die ganze Firma: Firmen-Admins; für ein Team: dessen Admins (und Firmen-Admins) */
async function checkEdit(db: Db, actor: Actor, organizationId: string, teamId: string | null) {
  requireOrgMember(actor, organizationId)
  if (teamId) {
    const { team } = await teamAccess(db, actor, teamId, 'admin')
    if (team.organization_id !== organizationId) throw problems.notFound()
  } else if (!actor.orgAdmin) throw problems.forbidden()
}

function fields(input: Record<string, unknown>, partial: boolean) {
  const from = v.date(input, 'from', partial)
  const to = v.date(input, 'to', true)
  const title = v.name(input, 'title', 100, partial)
  const noteRaw = v.string(input, 'note', { optional: true, max: 1000 })
  const note = noteRaw === undefined ? undefined : noteRaw.trim() || null
  // null = ganztägig; Endzeit nur zusammen mit Anfangszeit
  const startTime = input.startTime === null ? null : v.time(input, 'startTime')
  const endTime = input.endTime === null ? null : v.time(input, 'endTime')
  return { from, to, title, note, startTime, endTime }
}

/** Zeiten prüfen: ohne Anfangszeit keine Endzeit; an einem Tag muss das Ende nach dem Anfang liegen */
function checkTimes(from: string, to: string, startTime: string | null, endTime: string | null) {
  if (endTime && !startTime) throw problems.invalidInput('Endzeit nur zusammen mit einer Anfangszeit.')
  if (startTime && endTime && from === to && endTime <= startTime) throw problems.invalidInput('Die Endzeit liegt vor der Anfangszeit.')
}

export async function calendarRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  /** Einträge der Firma, mit ?teamId die eines Teams; ohne Zeitraum alle ab heute (für die Verwaltung) */
  app.get<{ Params: { orgId: string }; Querystring: { teamId?: string; from?: string; to?: string } }>('/v1/organizations/:orgId/calendar', async (request) => {
    const actor = await app.actor(request)
    const orgId = v.idParam(request.params.orgId)
    requireOrgMember(actor, orgId)
    let teamId: string | null = null
    if (request.query.teamId) teamId = (await teamAccess(db, actor, v.idParam(request.query.teamId))).team.id
    const from = request.query.from ? v.dateParam(request.query.from, 'from') : new Date().toISOString().slice(0, 10)
    const to = request.query.to ? v.dateParam(request.query.to, 'to') : '9999-12-31'
    const { rows } = await db.query<Row>(
      `${SELECT} WHERE c.organization_id = $1 AND c.team_id IS NOT DISTINCT FROM $2 AND c.date_from <= $4 AND c.date_to >= $3
       ORDER BY c.date_from, lower(c.title)`,
      [orgId, teamId, from, to],
    )
    return rows.map(toEntry)
  })

  app.post<{ Params: { orgId: string } }>('/v1/organizations/:orgId/calendar', async (request, reply) => {
    const actor = await app.actor(request)
    const orgId = v.idParam(request.params.orgId)
    const input = v.body(request.body)
    const teamId = (v.uuid(input, 'teamId', true) as string | null | undefined) ?? null
    await checkEdit(db, actor, orgId, teamId)
    const f = fields(input, false)
    const to = f.to ?? f.from!
    if (to < f.from!) throw problems.invalidInput('Das Ende liegt vor dem Beginn.')
    const startTime = f.startTime ?? null
    const endTime = startTime ? (f.endTime ?? null) : null
    checkTimes(f.from!, to, startTime, f.endTime ?? null)
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO calendar_entries (organization_id, team_id, date_from, date_to, title, note, start_time, end_time, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [orgId, teamId, f.from, to, f.title, f.note ?? null, startTime, endTime, actor.userId],
      )
    ).rows[0]!.id
    await audit(db, { organizationId: orgId, actorId: actor.userId, action: 'create', entity: 'calendar_entry', entityId: id, data: { teamId, from: f.from, to, title: f.title } })
    return reply.code(201).send(toEntry((await db.query<Row>(`${SELECT} WHERE c.id = $1`, [id])).rows[0]!))
  })

  const load = async (actor: Actor, id: string) => {
    const row = (await db.query<Row>(`${SELECT} WHERE c.id = $1`, [id])).rows[0]
    if (!row || row.organization_id !== actor.organizationId) throw problems.notFound()
    await checkEdit(db, actor, row.organization_id, row.team_id)
    return row
  }

  app.patch<{ Params: { id: string } }>('/v1/calendar/:id', async (request) => {
    const actor = await app.actor(request)
    const row = await load(actor, v.idParam(request.params.id))
    const f = fields(v.body(request.body), true)
    const from = f.from ?? row.date_from
    const to = f.to ?? (f.from && f.from > row.date_to ? f.from : row.date_to)
    if (to < from) throw problems.invalidInput('Das Ende liegt vor dem Beginn.')
    const startTime = f.startTime === undefined ? row.start_time : f.startTime
    // Ganztägig (startTime null) löscht auch die Endzeit
    const endTime = startTime === null ? null : f.endTime === undefined ? row.end_time : f.endTime
    checkTimes(from, to, startTime, f.startTime === null ? null : (f.endTime ?? endTime))
    await db.query(
      `UPDATE calendar_entries SET date_from = $2, date_to = $3, title = $4, note = $5, start_time = $6, end_time = $7, updated_at = now() WHERE id = $1`,
      [row.id, from, to, f.title ?? row.title, f.note === undefined ? row.note : f.note, startTime, endTime],
    )
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'update', entity: 'calendar_entry', entityId: row.id, data: { from, to, title: f.title ?? row.title } })
    return toEntry((await db.query<Row>(`${SELECT} WHERE c.id = $1`, [row.id])).rows[0]!)
  })

  app.delete<{ Params: { id: string } }>('/v1/calendar/:id', async (request, reply) => {
    const actor = await app.actor(request)
    const row = await load(actor, v.idParam(request.params.id))
    await db.query('DELETE FROM calendar_entries WHERE id = $1', [row.id])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'delete', entity: 'calendar_entry', entityId: row.id })
    return reply.code(204).send()
  })
}
