import type { FastifyInstance } from 'fastify'
import { audit } from '../audit.ts'
import { requireOrgMember, teamAccess } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { HOLIDAY_NAMES, SUBDIVISION_NAMES, SUBDIVISIONS, holidaysForYear } from './calc.ts'
import { loadCustomHolidays, teamRegion } from '../plan/load.ts'

export async function holidayRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  /** Bundesländer und Feiertage zur Auswahl (öffentlich, ändert sich nicht) */
  app.get('/v1/holiday-regions', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=86400')
    return {
      regions: SUBDIVISIONS.map((code) => ({ code, name: SUBDIVISION_NAMES[code] })),
      holidays: Object.entries(HOLIDAY_NAMES).map(([key, name]) => ({ key, name })),
    }
  })

  app.get<{ Params: { id: string }; Querystring: { year?: string } }>('/v1/teams/:id/holidays', async (request) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id))
    const year = Number(request.query.year)
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw problems.invalidInput('Parameter "year" fehlt.')
    const region = await teamRegion(db, team)
    return { subdivision: region.subdivision, holidays: holidaysForYear(year, region.subdivision, await loadCustomHolidays(db, team.organization_id, team.id)) }
  })

  /** Eigene freie Tage und ausgeblendete Feiertage der Firma (und mit ?teamId eines Teams) */
  app.get<{ Params: { orgId: string }; Querystring: { teamId?: string } }>('/v1/organizations/:orgId/custom-holidays', async (request) => {
    const actor = await app.actor(request)
    const orgId = v.idParam(request.params.orgId)
    requireOrgMember(actor, orgId)
    let teamId: string | null = null
    if (request.query.teamId) teamId = (await teamAccess(db, actor, v.idParam(request.query.teamId))).team.id
    return loadCustomHolidays(db, orgId, teamId)
  })

  app.post<{ Params: { orgId: string } }>('/v1/organizations/:orgId/custom-holidays', async (request, reply) => {
    const actor = await app.actor(request)
    const orgId = v.idParam(request.params.orgId)
    requireOrgMember(actor, orgId)
    const input = v.body(request.body)
    const teamId = (v.uuid(input, 'teamId', true) as string | null | undefined) ?? null
    // Für die ganze Firma: Firmen-Admins; für ein Team: dessen Admins
    if (teamId) await teamAccess(db, actor, teamId, 'admin')
    else if (!actor.orgAdmin) throw problems.forbidden()
    const kind = v.oneOf(input, 'kind', ['extra', 'suppress'] as const)
    if (!kind) throw problems.invalidInput('Feld "kind" fehlt.')
    let row: { id: string }
    if (kind === 'extra') {
      const date = v.date(input, 'date')!
      const name = v.name(input)!
      const yearly = v.boolean(input, 'yearly') ?? false
      row = (await db.query<{ id: string }>(
        `INSERT INTO custom_holidays (organization_id, team_id, kind, date, yearly, name) VALUES ($1, $2, 'extra', $3, $4, $5) RETURNING id`,
        [orgId, teamId, date, yearly, name],
      )).rows[0]!
    } else {
      const key = v.string(input, 'holidayKey', { max: 60 })!
      if (!(key in HOLIDAY_NAMES)) throw problems.invalidInput('Unbekannter Feiertag.')
      row = (await db.query<{ id: string }>(
        `INSERT INTO custom_holidays (organization_id, team_id, kind, holiday_key) VALUES ($1, $2, 'suppress', $3) RETURNING id`,
        [orgId, teamId, key],
      )).rows[0]!
    }
    await audit(db, { organizationId: orgId, actorId: actor.userId, action: 'create', entity: 'custom_holiday', entityId: row.id, data: input })
    return reply.code(201).send((await loadCustomHolidays(db, orgId, teamId)).find((h) => h.id === row.id))
  })

  app.delete<{ Params: { id: string } }>('/v1/custom-holidays/:id', async (request, reply) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    const row = (await db.query<{ organization_id: string; team_id: string | null }>('SELECT organization_id, team_id FROM custom_holidays WHERE id = $1', [id])).rows[0]
    if (!row || row.organization_id !== actor.organizationId) throw problems.notFound()
    if (row.team_id) await teamAccess(db, actor, row.team_id, 'admin')
    else if (!actor.orgAdmin) throw problems.forbidden()
    await db.query('DELETE FROM custom_holidays WHERE id = $1', [id])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'delete', entity: 'custom_holiday', entityId: id })
    return reply.code(204).send()
  })
}
