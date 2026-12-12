import type { FastifyInstance } from 'fastify'
import type { PoolClient } from 'pg'
import { audit } from '../audit.ts'
import { teamAccess } from '../access.ts'
import type { Db } from '../db.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'

/** Ist diese Person ein Platzhalter in diesem Team? */
export async function findPlaceholder(db: Db | PoolClient, teamId: string, userId: string): Promise<{ id: string; display_name: string; is_scheduled: boolean; color: string | null } | undefined> {
  return (
    await db.query<{ id: string; display_name: string; is_scheduled: boolean; color: string | null }>(
      `SELECT u.id, u.display_name, m.is_scheduled, m.color FROM users u JOIN team_members m ON m.user_id = u.id AND m.team_id = $1
       WHERE u.id = $2 AND u.is_placeholder`,
      [teamId, userId],
    )
  ).rows[0]
}

/**
 * Ersetzt einen Platzhalter durch eine echte Person: feste Schichten, Rotationen und Änderungen im Plan
 * gehen auf sie über, danach wird der Platzhalter gelöscht. Läuft in der Transaktion des Aufrufers.
 */
export async function replacePlaceholder(client: PoolClient, teamId: string, placeholderId: string, userId: string): Promise<void> {
  const placeholder = await findPlaceholder(client, teamId, placeholderId)
  if (!placeholder) throw problems.notFound()
  await client.query(
    `INSERT INTO team_members (team_id, user_id, is_admin, is_scheduled, color) VALUES ($1, $2, false, $3, $4) ON CONFLICT (team_id, user_id) DO NOTHING`,
    [teamId, userId, placeholder.is_scheduled, placeholder.color],
  )
  await client.query('UPDATE shifts SET user_id = $3, updated_at = now() WHERE team_id = $1 AND user_id = $2', [teamId, placeholderId, userId])
  // Steht die Person schon in der Reihenfolge, fällt der Platzhalter nur weg (niemand steht doppelt drin)
  await client.query(
    `UPDATE rotation_segments s
     SET user_ids = CASE WHEN $3 = ANY (s.user_ids) THEN array_remove(s.user_ids, $2) ELSE array_replace(s.user_ids, $2, $3) END
     FROM rotation_groups g WHERE g.id = s.group_id AND g.team_id = $1 AND $2 = ANY (s.user_ids)`,
    [teamId, placeholderId, userId],
  )
  await client.query('UPDATE plan_overrides SET user_id = $3 WHERE team_id = $1 AND user_id = $2', [teamId, placeholderId, userId])
  await client.query('DELETE FROM users WHERE id = $1', [placeholderId])
}

export async function placeholderRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  app.post<{ Params: { id: string } }>('/v1/teams/:id/placeholders', async (request, reply) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const input = v.body(request.body)
    const displayName = v.name(input, 'displayName', 60)!
    const scheduled = v.boolean(input, 'scheduled') ?? true
    const client = await db.connect()
    let userId: string
    try {
      await client.query('BEGIN')
      userId = (
        await client.query<{ id: string }>(
          'INSERT INTO users (organization_id, display_name, is_placeholder) VALUES ($1, $2, true) RETURNING id',
          [team.organization_id, displayName],
        )
      ).rows[0]!.id
      await client.query('INSERT INTO team_members (team_id, user_id, is_admin, is_scheduled) VALUES ($1, $2, false, $3)', [team.id, userId, scheduled])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'create', entity: 'placeholder', entityId: userId, data: { teamId: team.id, name: displayName } })
    return reply.code(201).send({ userId, displayName, admin: false, scheduled, placeholder: true })
  })

  app.post<{ Params: { id: string; userId: string } }>('/v1/teams/:id/placeholders/:userId/replace', async (request, reply) => {
    const actor = await app.actor(request)
    const { team } = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const placeholderId = v.idParam(request.params.userId)
    const userId = v.uuid(v.body(request.body), 'userId')!
    const real = (
      await db.query<{ is_placeholder: boolean }>('SELECT is_placeholder FROM users WHERE id = $1 AND organization_id = $2', [userId, team.organization_id])
    ).rows[0]
    if (!real || real.is_placeholder) throw problems.invalidInput('Bitte eine echte Person der Firma wählen.')
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      await replacePlaceholder(client, team.id, placeholderId, userId)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'replace', entity: 'placeholder', entityId: placeholderId, data: { teamId: team.id, userId } })
    return reply.code(204).send()
  })
}
