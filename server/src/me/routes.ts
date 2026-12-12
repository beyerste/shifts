import type { FastifyInstance } from 'fastify'
import { findUserById, mailLocale, toUser } from '../accounts.ts'
import { hashPassword, passwordProblem, verifyPassword } from '../auth/passwords.ts'
import { passwordChangedMail } from '../mail.ts'
import { findOrganization, toOrganization } from '../orgs/routes.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'

export async function meRoutes(app: FastifyInstance): Promise<void> {
  const { config, db, mailer } = app.deps

  /** Alles, was die Clients nach der Anmeldung brauchen: Konto, Firma (mit Branding), Teams mit Rollen */
  app.get('/v1/me', async (request) => {
    const actor = await app.actor(request)
    const user = (await findUserById(db, actor.userId))!
    const org = actor.organizationId ? await findOrganization(db, actor.organizationId) : undefined
    const { rows } = await db.query<{ id: string; name: string; color: string; is_admin: boolean | null; is_scheduled: boolean | null }>(
      `SELECT t.id, t.name, t.color, m.is_admin, m.is_scheduled FROM teams t
       LEFT JOIN team_members m ON m.team_id = t.id AND m.user_id = $1
       WHERE t.organization_id = $2 AND (m.user_id IS NOT NULL OR $3)
       ORDER BY lower(t.name)`,
      [actor.userId, actor.organizationId, actor.orgAdmin],
    )
    return {
      user: toUser(user),
      organization: org ? toOrganization({ ...org, user_count: undefined, team_count: undefined }) : null,
      teams: rows.map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        member: r.is_admin !== null,
        admin: actor.orgAdmin || r.is_admin === true,
        scheduled: r.is_scheduled === true,
      })),
      microsoft: !!app.deps.microsoft,
    }
  })

  app.patch('/v1/me', async (request) => {
    const actor = await app.actor(request)
    const input = v.body(request.body)
    const displayName = v.name(input, 'displayName', 60, true)
    // null = Sprache des Geräts bzw. der Firma
    const locale = input.locale === null ? null : v.oneOf(input, 'locale', v.LOCALES)
    await db.query(
      `UPDATE users SET display_name = coalesce($2, display_name),
         locale = CASE WHEN $3 THEN $4 ELSE locale END, updated_at = now() WHERE id = $1`,
      [actor.userId, displayName ?? null, locale !== undefined, locale ?? null],
    )
    return toUser((await findUserById(db, actor.userId))!)
  })

  app.post('/v1/me/password', async (request, reply) => {
    const actor = await app.actor(request)
    const input = v.body(request.body)
    const user = (await findUserById(db, actor.userId))!
    const next = v.string(input, 'newPassword', { max: 1000 })!
    const pwProblem = passwordProblem(next)
    if (pwProblem) throw problems.invalidInput(pwProblem)
    if (user.password_hash) {
      const current = v.string(input, 'currentPassword', { max: 1000 })!
      if (!(await verifyPassword(current, user.password_hash))) throw problems.wrongPassword()
    }
    await db.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [user.id, await hashPassword(next)])
    // Andere Geräte abmelden, dieses bleibt angemeldet
    await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [user.id, actor.sessionId])
    void mailer(passwordChangedMail(user.email, await mailLocale(db, user.id), { name: user.display_name, link: `${config.publicUrl}/anmelden` }))
      .catch((error) => app.log.error({ err: error }, 'Hinweis-E-Mail konnte nicht verschickt werden'))
    return reply.code(204).send()
  })

  app.delete('/v1/me/identities/microsoft', async (request, reply) => {
    const actor = await app.actor(request)
    const user = (await findUserById(db, actor.userId))!
    if (!user.password_hash) throw problems.conflict('Ohne Passwort ist Microsoft die einzige Anmeldung. Bitte zuerst ein Passwort festlegen.')
    await db.query(`DELETE FROM user_identities WHERE user_id = $1 AND provider = 'microsoft'`, [actor.userId])
    return reply.code(204).send()
  })
}
