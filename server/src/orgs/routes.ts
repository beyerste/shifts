import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import type { Db } from '../db.ts'
import { audit } from '../audit.ts'
import { requireOrgAdmin, requireSystemAdmin, type Actor } from '../access.ts'
import { contrast, MIN_CONTRAST, readableOnWhiteText } from '../colors.ts'
import { SUBDIVISIONS } from '../holidays/calc.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'

type OrgRow = {
  id: string
  name: string
  timezone: string
  locale: v.Locale
  holiday_country: string
  holiday_subdivision: string | null
  color_primary: string | null
  color_accent: string | null
  blocked_at: Date | null
  absence_retention_months: number | null
  created_at: Date
  logos: string[]
  user_count?: number
  team_count?: number
}

const SELECT = `
  SELECT o.*, coalesce((SELECT array_agg(l.variant ORDER BY l.variant) FROM organization_logos l WHERE l.organization_id = o.id), '{}') AS logos,
    (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id) AS user_count,
    (SELECT count(*)::int FROM teams t WHERE t.organization_id = o.id) AS team_count
  FROM organizations o`

export function toOrganization(row: OrgRow) {
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    locale: row.locale,
    holidayCountry: row.holiday_country,
    holidaySubdivision: row.holiday_subdivision,
    colorPrimary: row.color_primary,
    colorAccent: row.color_accent,
    logos: row.logos,
    absenceRetentionMonths: row.absence_retention_months,
    blocked: row.blocked_at !== null,
    createdAt: row.created_at.toISOString(),
    ...(row.user_count !== undefined ? { userCount: row.user_count, teamCount: row.team_count } : {}),
  }
}

export async function findOrganization(db: Db, id: string): Promise<OrgRow | undefined> {
  return (await db.query<OrgRow>(`${SELECT} WHERE o.id = $1`, [id])).rows[0]
}

const TIMEZONES = new Set(Intl.supportedValuesOf('timeZone'))

function subdivision(input: v.Obj, key: string): string | null | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string' || !(SUBDIVISIONS as readonly string[]).includes(value)) throw problems.invalidInput(`Unbekanntes Bundesland in "${key}".`)
  return value
}

/** Farbe nur speichern, wenn weiße Schrift darauf gut lesbar ist (WCAG AA), sonst mit Vorschlag ablehnen */
function brandColor(input: v.Obj, key: string): string | null | undefined {
  const value = v.color(input, key)
  if (value && contrast(value, '#ffffff') < MIN_CONTRAST) throw problems.lowContrast(key, readableOnWhiteText(value))
  return value
}

/** Sicht auf eine Firma: eigene (alle Mitglieder), alle (System-Admins) */
function canView(actor: Actor, id: string) {
  return actor.organizationId === id || actor.systemAdmin
}

export async function organizationRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  app.get('/v1/organizations', async (request) => {
    requireSystemAdmin(await app.actor(request))
    return (await db.query<OrgRow>(`${SELECT} ORDER BY lower(o.name)`)).rows.map(toOrganization)
  })

  app.post('/v1/organizations', async (request, reply) => {
    const actor = await app.actor(request)
    requireSystemAdmin(actor)
    const input = v.body(request.body)
    const name = v.name(input)!
    const locale = v.oneOf(input, 'locale', v.LOCALES) ?? 'de'
    const timezone = v.string(input, 'timezone', { optional: true }) ?? 'Europe/Berlin'
    if (!TIMEZONES.has(timezone)) throw problems.invalidInput('Unbekannte Zeitzone.')
    const sub = subdivision(input, 'holidaySubdivision') ?? null
    const { rows } = await db.query<{ id: string }>(
      'INSERT INTO organizations (name, locale, timezone, holiday_subdivision) VALUES ($1, $2, $3, $4) RETURNING id',
      [name, locale, timezone, sub],
    )
    const id = rows[0]!.id
    await audit(db, { organizationId: id, actorId: actor.userId, action: 'create', entity: 'organization', entityId: id, data: { name } })
    return reply.code(201).send(toOrganization((await findOrganization(db, id))!))
  })

  app.get<{ Params: { id: string } }>('/v1/organizations/:id', async (request) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    if (!canView(actor, id)) throw problems.notFound()
    const row = await findOrganization(db, id)
    if (!row) throw problems.notFound()
    return toOrganization(row)
  })

  app.patch<{ Params: { id: string } }>('/v1/organizations/:id', async (request) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    const input = v.body(request.body)
    const row = await findOrganization(db, id)
    if (!row) throw problems.notFound()
    const sets: string[] = []
    const values: unknown[] = []
    const set = (column: string, value: unknown) => {
      if (value === undefined) return
      values.push(value)
      sets.push(`${column} = $${values.length + 1}`)
    }
    const isOrgAdmin = actor.organizationId === id && actor.orgAdmin
    const blocked = v.boolean(input, 'blocked')
    if (blocked !== undefined) {
      requireSystemAdmin(actor)
      sets.push(blocked ? 'blocked_at = coalesce(blocked_at, now())' : 'blocked_at = NULL')
    }
    const name = v.name(input, 'name', 100, true)
    if (name !== undefined && !isOrgAdmin) requireSystemAdmin(actor)
    set('name', name)
    const orgFields = ['locale', 'timezone', 'holidaySubdivision', 'colorPrimary', 'colorAccent', 'absenceRetentionMonths']
    if (orgFields.some((f) => input[f] !== undefined)) {
      if (!isOrgAdmin) throw actor.organizationId === id || actor.systemAdmin ? problems.forbidden() : problems.notFound()
      set('locale', v.oneOf(input, 'locale', v.LOCALES))
      const timezone = v.string(input, 'timezone', { optional: true })
      if (timezone !== undefined && !TIMEZONES.has(timezone)) throw problems.invalidInput('Unbekannte Zeitzone.')
      set('timezone', timezone)
      set('holiday_subdivision', subdivision(input, 'holidaySubdivision'))
      set('color_primary', brandColor(input, 'colorPrimary'))
      set('color_accent', brandColor(input, 'colorAccent'))
      // Löschfrist für Abwesenheiten in Monaten, null = nie löschen
      if (input.absenceRetentionMonths !== undefined) {
        set('absence_retention_months', input.absenceRetentionMonths === null ? null : v.integer(input, 'absenceRetentionMonths', 1, 120))
      }
    }
    if (!isOrgAdmin && !actor.systemAdmin) throw problems.notFound()
    if (sets.length) {
      await db.query(`UPDATE organizations SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [id, ...values])
      await audit(db, { organizationId: id, actorId: actor.userId, action: 'update', entity: 'organization', entityId: id, data: input })
    }
    return toOrganization((await findOrganization(db, id))!)
  })

  app.delete<{ Params: { id: string } }>('/v1/organizations/:id', async (request, reply) => {
    const actor = await app.actor(request)
    requireSystemAdmin(actor)
    const id = v.idParam(request.params.id)
    const { rowCount } = await db.query('DELETE FROM organizations WHERE id = $1', [id])
    if (!rowCount) throw problems.notFound()
    await audit(db, { organizationId: null, actorId: actor.userId, action: 'delete', entity: 'organization', entityId: id })
    return reply.code(204).send()
  })

  // Logos: öffentlich lesbar (auch vor der Anmeldung, z. B. auf der Einladungsseite), ändern nur Firmen-Admins
  app.get<{ Params: { id: string; variant: string } }>('/v1/organizations/:id/logo/:variant', async (request, reply) => {
    const id = v.idParam(request.params.id)
    const { rows } = await db.query<{ content_type: string; data: Buffer; updated_at: Date }>(
      'SELECT content_type, data, updated_at FROM organization_logos WHERE organization_id = $1 AND variant = $2',
      [id, request.params.variant],
    )
    const logo = rows[0]
    if (!logo) throw problems.notFound()
    const etag = `"${createHash('sha256').update(logo.data).digest('base64url').slice(0, 16)}"`
    reply.header('ETag', etag).header('Cache-Control', 'public, max-age=300').header('X-Content-Type-Options', 'nosniff')
    if (request.headers['if-none-match'] === etag) return reply.code(304).send()
    return reply.type(logo.content_type).send(logo.data)
  })

  app.put<{ Params: { id: string; variant: string } }>('/v1/organizations/:id/logo/:variant', async (request, reply) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    requireOrgAdmin(actor, id)
    const variant = request.params.variant
    if (variant !== 'light' && variant !== 'dark') throw problems.notFound()
    const type = (request.headers['content-type'] ?? '').split(';')[0]!.trim()
    if (!(v.IMAGE_TYPES as readonly string[]).includes(type) || !Buffer.isBuffer(request.body)) {
      throw problems.invalidInput('Logo als PNG, JPEG oder WebP hochladen.')
    }
    const data = request.body
    if (!looksLikeImage(data, type)) throw problems.invalidInput('Die Datei ist kein gültiges Bild.')
    await db.query(
      `INSERT INTO organization_logos (organization_id, variant, content_type, data) VALUES ($1, $2, $3, $4)
       ON CONFLICT (organization_id, variant) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, updated_at = now()`,
      [id, variant, type, data],
    )
    await audit(db, { organizationId: id, actorId: actor.userId, action: 'upload', entity: 'logo', entityId: variant })
    return reply.code(204).send()
  })

  app.delete<{ Params: { id: string; variant: string } }>('/v1/organizations/:id/logo/:variant', async (request, reply) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    requireOrgAdmin(actor, id)
    await db.query('DELETE FROM organization_logos WHERE organization_id = $1 AND variant = $2', [id, request.params.variant])
    await audit(db, { organizationId: id, actorId: actor.userId, action: 'delete', entity: 'logo', entityId: request.params.variant })
    return reply.code(204).send()
  })

  // Personen der Firma (Firmen-Admins: alle; System-Admins: nur die Firmen-Admins)
  app.get<{ Params: { id: string } }>('/v1/organizations/:id/users', async (request) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    const onlyAdmins = !(actor.organizationId === id && actor.orgAdmin)
    if (onlyAdmins && !actor.systemAdmin) throw actor.organizationId === id ? problems.forbidden() : problems.notFound()
    const { rows } = await db.query<{ id: string; email: string | null; display_name: string; is_org_admin: boolean; is_placeholder: boolean; created_at: Date; teams: { id: string; name: string; admin: boolean; scheduled: boolean }[]; providers: string[] }>(
      `SELECT u.id, u.email, u.display_name, u.is_org_admin, u.is_placeholder, u.created_at,
         coalesce((SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'admin', m.is_admin, 'scheduled', m.is_scheduled) ORDER BY lower(t.name))
           FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = u.id), '[]') AS teams,
         array_remove(ARRAY[CASE WHEN u.password_hash IS NOT NULL THEN 'email' END]
           || coalesce((SELECT array_agg(DISTINCT i.provider) FROM user_identities i WHERE i.user_id = u.id), '{}'), NULL) AS providers
       FROM users u WHERE u.organization_id = $1 AND ($2 = false OR u.is_org_admin) ORDER BY lower(u.display_name)`,
      [id, onlyAdmins],
    )
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      displayName: r.display_name,
      orgAdmin: r.is_org_admin,
      placeholder: r.is_placeholder,
      providers: r.providers,
      createdAt: r.created_at.toISOString(),
      ...(onlyAdmins ? {} : { teams: r.teams }),
    }))
  })

  app.patch<{ Params: { id: string; userId: string } }>('/v1/organizations/:id/users/:userId', async (request) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    const userId = v.idParam(request.params.userId)
    requireOrgAdmin(actor, id)
    const input = v.body(request.body)
    const orgAdmin = v.boolean(input, 'orgAdmin')
    const displayName = v.name(input, 'displayName', 60, true)
    if (orgAdmin) {
      const placeholder = (await db.query('SELECT 1 FROM users WHERE id = $1 AND is_placeholder', [userId])).rowCount
      if (placeholder) throw problems.invalidInput('Ein Platzhalter kann kein Firmen-Admin sein.')
    }
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      // Sperre auf die Firma: gleichzeitige Änderungen können den letzten Admin nicht entfernen
      await client.query('SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE', [id])
      const { rowCount } = await client.query(
        `UPDATE users SET is_org_admin = coalesce($3, is_org_admin), display_name = coalesce($4, display_name), updated_at = now()
         WHERE id = $1 AND organization_id = $2`,
        [userId, id, orgAdmin ?? null, displayName ?? null],
      )
      if (!rowCount) throw problems.notFound()
      const admins = (await client.query<{ n: number }>('SELECT count(*)::int AS n FROM users WHERE organization_id = $1 AND is_org_admin', [id])).rows[0]!.n
      if (admins === 0) throw problems.lastOrgAdmin()
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await audit(db, { organizationId: id, actorId: actor.userId, action: 'update', entity: 'user', entityId: userId, data: input })
    return { id: userId, orgAdmin, displayName }
  })

  app.delete<{ Params: { id: string; userId: string } }>('/v1/organizations/:id/users/:userId', async (request, reply) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    const userId = v.idParam(request.params.userId)
    requireOrgAdmin(actor, id)
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE', [id])
      const { rowCount } = await client.query('DELETE FROM users WHERE id = $1 AND organization_id = $2', [userId, id])
      if (!rowCount) throw problems.notFound()
      const admins = (await client.query<{ n: number }>('SELECT count(*)::int AS n FROM users WHERE organization_id = $1 AND is_org_admin', [id])).rows[0]!.n
      if (admins === 0) throw problems.lastOrgAdmin()
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await audit(db, { organizationId: id, actorId: actor.userId, action: 'delete', entity: 'user', entityId: userId })
    return reply.code(204).send()
  })

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/v1/organizations/:id/audit', async (request) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    requireOrgAdmin(actor, id)
    const limit = Math.min(500, Math.max(1, Number(request.query.limit) || 100))
    const { rows } = await db.query<{ id: string; actor_name: string | null; action: string; entity: string; entity_id: string | null; data: unknown; created_at: Date }>(
      `SELECT a.id, u.display_name AS actor_name, a.action, a.entity, a.entity_id, a.data, a.created_at
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.organization_id = $1 ORDER BY a.created_at DESC LIMIT $2`,
      [id, limit],
    )
    return rows.map((r) => ({ id: String(r.id), actor: r.actor_name, action: r.action, entity: r.entity, entityId: r.entity_id, data: r.data, createdAt: r.created_at.toISOString() }))
  })
}

/** Prüft die ersten Bytes, damit kein HTML oder Skript als Bild durchgeht */
function looksLikeImage(data: Buffer, type: string): boolean {
  if (type === 'image/png') return data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (type === 'image/jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
  if (type === 'image/webp') return data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP'
  return false
}
