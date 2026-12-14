import { findPlaceholder, replacePlaceholder } from '../teams/placeholders.ts'
import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.ts'
import { createSession, findUserByEmail, findUserById, mailLocale } from '../accounts.ts'
import { audit } from '../audit.ts'
import { teamAccess, type Actor } from '../access.ts'
import { hashPassword, passwordProblem, verifyPassword } from '../auth/passwords.ts'
import { hashToken, randomToken } from '../auth/tokens.ts'
import { clientOf, limiter } from '../auth/routes.ts'
import { addedToTeamMail, invitationMail } from '../mail.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'

type InvitationRow = {
  id: string
  organization_id: string
  email: string
  org_admin: boolean
  team_id: string | null
  team_admin: boolean
  team_scheduled: boolean
  replaces_user_id: string | null
  token: string | null
  created_at: Date
  expires_at: Date
  organization_name: string
  organization_locale: v.Locale
  team_name: string | null
}

const SELECT = `
  SELECT i.*, o.name AS organization_name, o.locale AS organization_locale, t.name AS team_name
  FROM invitations i JOIN organizations o ON o.id = i.organization_id LEFT JOIN teams t ON t.id = i.team_id`

function toInvitation(row: InvitationRow, publicUrl: string) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    email: row.email,
    orgAdmin: row.org_admin,
    teamId: row.team_id,
    teamName: row.team_name,
    teamAdmin: row.team_admin,
    scheduled: row.team_scheduled,
    replacesUserId: row.replaces_user_id,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    // Einladungen von vor dem Speichern des Tokens haben keinen Link mehr, siehe POST /v1/invitations/:id/link
    link: row.token ? `${publicUrl}/einladung/${row.token}` : null,
  }
}

export async function findOpenInvitation(db: Db, token: string): Promise<InvitationRow | undefined> {
  return (
    await db.query<InvitationRow>(
      `${SELECT} WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.expires_at > now() AND o.blocked_at IS NULL`,
      [hashToken(token)],
    )
  ).rows[0]
}

/**
 * Nimmt eine Einladung an: legt das Konto an (die Einladung beweist, dass die Adresse der Person gehört)
 * und trägt Firmen-Admin-Rolle bzw. Team ein. Gibt die ID des Kontos zurück.
 */
export async function acceptInvitation(
  db: Db,
  tokenHash: Buffer,
  account: { displayName: string | null; passwordHash: string | null; locale: v.Locale | null },
): Promise<string> {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const inv = (
      await client.query<InvitationRow>(
        `SELECT i.* FROM invitations i JOIN organizations o ON o.id = i.organization_id
         WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.expires_at > now() AND o.blocked_at IS NULL FOR UPDATE OF i`,
        [tokenHash],
      )
    ).rows[0]
    if (!inv) throw problems.invalidToken()
    const existing = (await client.query<{ id: string; organization_id: string | null }>('SELECT id, organization_id FROM users WHERE email = $1', [inv.email])).rows[0]
    let userId: string
    if (existing) {
      if (existing.organization_id !== inv.organization_id) throw problems.emailInOtherOrganization()
      userId = existing.id
    } else {
      const name = (account.displayName?.trim() || inv.email.split('@')[0]!).slice(0, 60)
      userId = (
        await client.query<{ id: string }>(
          `INSERT INTO users (organization_id, email, password_hash, display_name, locale, is_org_admin)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [inv.organization_id, inv.email, account.passwordHash, name, account.locale, inv.org_admin],
        )
      ).rows[0]!.id
    }
    if (inv.org_admin) await client.query('UPDATE users SET is_org_admin = true WHERE id = $1', [userId])
    if (inv.team_id) {
      await client.query(
        `INSERT INTO team_members (team_id, user_id, is_admin, is_scheduled) VALUES ($1, $2, $3, $4)
         ON CONFLICT (team_id, user_id) DO UPDATE SET is_admin = team_members.is_admin OR EXCLUDED.is_admin`,
        [inv.team_id, userId, inv.team_admin, inv.team_scheduled],
      )
      // Einladung anstelle eines Platzhalters: die neue Person übernimmt dessen Einsätze
      if (inv.replaces_user_id && (await findPlaceholder(client, inv.team_id, inv.replaces_user_id))) {
        await replacePlaceholder(client, inv.team_id, inv.replaces_user_id, userId)
      }
    }
    await client.query('UPDATE invitations SET accepted_at = now(), token = NULL WHERE id = $1', [inv.id])
    await client.query('COMMIT')
    return userId
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

/** Darf diese Person in diese Firma bzw. dieses Team einladen? */
async function checkRowPermission(db: Db, actor: Actor, row: InvitationRow) {
  if (actor.systemAdmin && row.org_admin) return
  if (row.organization_id !== actor.organizationId) throw problems.notFound()
  if (!actor.orgAdmin) {
    if (!row.team_id) throw problems.forbidden()
    await teamAccess(db, actor, row.team_id, 'admin')
  }
}

async function checkInvitePermission(db: Db, actor: Actor, organizationId: string, input: { orgAdmin: boolean; teamId: string | null }) {
  if (actor.systemAdmin && actor.organizationId !== organizationId) {
    // System-Admins laden nur Firmen-Admins ein (den ersten und weitere)
    if (!input.orgAdmin || input.teamId) throw problems.forbidden()
    const exists = (await db.query('SELECT 1 FROM organizations WHERE id = $1', [organizationId])).rowCount
    if (!exists) throw problems.notFound()
    return
  }
  if (actor.organizationId !== organizationId) throw problems.notFound()
  if (actor.orgAdmin) {
    if (input.teamId) {
      const team = (await db.query('SELECT 1 FROM teams WHERE id = $1 AND organization_id = $2', [input.teamId, organizationId])).rowCount
      if (!team) throw problems.invalidInput('Unbekanntes Team.')
    }
    return
  }
  // Team-Admins laden nur in ihr Team ein
  if (input.orgAdmin || !input.teamId) throw problems.forbidden()
  await teamAccess(db, actor, input.teamId, 'admin')
}

export async function invitationRoutes(app: FastifyInstance): Promise<void> {
  const { config, db, mailer } = app.deps
  const inviteLimit = limiter(100, 60)
  const tokenIp = limiter(60, 15)

  app.post<{ Params: { orgId: string } }>('/v1/organizations/:orgId/invitations', async (request, reply) => {
    const actor = await app.actor(request)
    inviteLimit(actor.userId)
    const organizationId = v.idParam(request.params.orgId)
    const input = v.body(request.body)
    const email = v.email(input)
    const orgAdmin = v.boolean(input, 'orgAdmin') ?? false
    const teamId = (v.uuid(input, 'teamId', true) as string | null | undefined) ?? null
    const teamAdmin = v.boolean(input, 'teamAdmin') ?? false
    const scheduled = v.boolean(input, 'scheduled') ?? true
    const replacesUserId = (v.uuid(input, 'replacesUserId', true) as string | null | undefined) ?? null
    if (!orgAdmin && !teamId) throw problems.invalidInput('Bitte ein Team wählen oder als Firmen-Admin einladen.')
    await checkInvitePermission(db, actor, organizationId, { orgAdmin, teamId })
    if (replacesUserId && !(teamId && (await findPlaceholder(db, teamId, replacesUserId)))) throw problems.invalidInput('Unbekannter Platzhalter.')
    const inviter = (await findUserById(db, actor.userId))!

    const existing = await findUserByEmail(db, email)
    if (existing) {
      if (existing.organization_id !== organizationId) throw problems.emailInOtherOrganization()
      // Schon in der Firma: direkt eintragen, keine Einladung nötig
      if (orgAdmin) await db.query('UPDATE users SET is_org_admin = true, updated_at = now() WHERE id = $1', [existing.id])
      let teamName: string | undefined
      if (teamId) {
        await db.query(
          `INSERT INTO team_members (team_id, user_id, is_admin, is_scheduled) VALUES ($1, $2, $3, $4)
           ON CONFLICT (team_id, user_id) DO UPDATE SET is_admin = team_members.is_admin OR EXCLUDED.is_admin`,
          [teamId, existing.id, teamAdmin, scheduled],
        )
        if (replacesUserId) {
          const client = await db.connect()
          try {
            await client.query('BEGIN')
            await replacePlaceholder(client, teamId, replacesUserId, existing.id)
            await client.query('COMMIT')
          } catch (error) {
            await client.query('ROLLBACK')
            throw error
          } finally {
            client.release()
          }
        }
        teamName = (await db.query<{ name: string }>('SELECT name FROM teams WHERE id = $1', [teamId])).rows[0]?.name
      }
      await audit(db, { organizationId, actorId: actor.userId, action: 'add', entity: teamId ? 'team_member' : 'org_admin', entityId: existing.id, data: { teamId, teamAdmin, orgAdmin } })
      if (teamName) {
        const locale = await mailLocale(db, existing.id)
        void mailer(addedToTeamMail(existing.email, locale, { name: existing.display_name, team: teamName, inviter: inviter.display_name, link: config.publicUrl }))
          .catch((error) => app.log.error({ err: error }, 'Hinweis-E-Mail konnte nicht verschickt werden'))
      }
      return reply.code(200).send({ status: 'added', userId: existing.id })
    }

    const token = randomToken()
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO invitations (organization_id, email, org_admin, team_id, team_admin, team_scheduled, token_hash, token, invited_by, expires_at, replaces_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(days => $10), $11) RETURNING id`,
      [organizationId, email, orgAdmin, teamId, teamAdmin, scheduled, hashToken(token), token, actor.userId, config.invitationDays, replacesUserId],
    )
    const row = (await db.query<InvitationRow>(`${SELECT} WHERE i.id = $1`, [rows[0]!.id])).rows[0]!
    await audit(db, { organizationId, actorId: actor.userId, action: 'invite', entity: 'invitation', entityId: row.id, data: { email, orgAdmin, teamId, teamAdmin } })
    const link = `${config.publicUrl}/einladung/${token}`
    void mailer(
      invitationMail(email, row.organization_locale, {
        inviter: inviter.display_name,
        organization: row.organization_name,
        team: row.team_name ? (row.organization_locale === 'en' ? ` (team ${row.team_name})` : ` (Team ${row.team_name})`) : '',
        link,
        days: String(config.invitationDays),
      }),
    ).catch((error) => app.log.error({ err: error }, 'Einladung konnte nicht verschickt werden'))
    return reply.code(201).send({ status: 'invited', invitation: toInvitation(row, config.publicUrl) })
  })

  app.get<{ Params: { orgId: string }; Querystring: { teamId?: string } }>('/v1/organizations/:orgId/invitations', async (request) => {
    const actor = await app.actor(request)
    const organizationId = v.idParam(request.params.orgId)
    const teamId = request.query.teamId ? v.idParam(request.query.teamId) : undefined
    if (actor.organizationId !== organizationId) {
      if (!actor.systemAdmin) throw problems.notFound()
    } else if (!actor.orgAdmin) {
      if (!teamId) throw problems.forbidden()
      await teamAccess(db, actor, teamId, 'admin')
    }
    const { rows } = await db.query<InvitationRow>(
      `${SELECT} WHERE i.organization_id = $1 AND i.accepted_at IS NULL AND i.expires_at > now() AND ($2::uuid IS NULL OR i.team_id = $2)
       ORDER BY i.created_at DESC`,
      [organizationId, teamId ?? null],
    )
    return rows.map((row) => toInvitation(row, config.publicUrl))
  })

  app.delete<{ Params: { id: string } }>('/v1/invitations/:id', async (request, reply) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    const row = (await db.query<InvitationRow>(`${SELECT} WHERE i.id = $1`, [id])).rows[0]
    if (!row) throw problems.notFound()
    await checkRowPermission(db, actor, row)
    await db.query('DELETE FROM invitations WHERE id = $1', [id])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'delete', entity: 'invitation', entityId: id })
    return reply.code(204).send()
  })

  // Neuer Link für eine offene Einladung (z. B. ältere ohne gespeicherten Link); der bisherige Link wird ungültig
  app.post<{ Params: { id: string } }>('/v1/invitations/:id/link', async (request) => {
    const actor = await app.actor(request)
    const id = v.idParam(request.params.id)
    const row = (await db.query<InvitationRow>(`${SELECT} WHERE i.id = $1 AND i.accepted_at IS NULL AND i.expires_at > now()`, [id])).rows[0]
    if (!row) throw problems.notFound()
    await checkRowPermission(db, actor, row)
    const token = randomToken()
    await db.query('UPDATE invitations SET token_hash = $2, token = $3 WHERE id = $1', [id, hashToken(token), token])
    await audit(db, { organizationId: row.organization_id, actorId: actor.userId, action: 'renew_link', entity: 'invitation', entityId: id })
    return toInvitation({ ...row, token }, config.publicUrl)
  })

  // Öffentlich: Angaben zur Einladung für die Seite „Einladung annehmen“
  app.get<{ Params: { token: string } }>('/v1/invitations/token/:token', async (request) => {
    tokenIp(request.ip)
    const row = await findOpenInvitation(db, request.params.token)
    if (!row) throw problems.invalidToken()
    const hasLogo = (await db.query('SELECT variant FROM organization_logos WHERE organization_id = $1', [row.organization_id])).rows.map((r) => r.variant)
    const org = (await db.query<{ color_primary: string | null; color_accent: string | null }>('SELECT color_primary, color_accent FROM organizations WHERE id = $1', [row.organization_id])).rows[0]!
    return {
      email: row.email,
      organization: { id: row.organization_id, name: row.organization_name, locale: row.organization_locale, colorPrimary: org.color_primary, colorAccent: org.color_accent, logos: hasLogo },
      team: row.team_id ? { id: row.team_id, name: row.team_name } : null,
      orgAdmin: row.org_admin,
      teamAdmin: row.team_admin,
      existingAccount: !!(await findUserByEmail(db, row.email)),
      microsoft: !!app.deps.microsoft,
    }
  })

  app.post<{ Params: { token: string } }>('/v1/invitations/token/:token/accept', async (request) => {
    tokenIp(request.ip)
    const input = v.body(request.body)
    const token = request.params.token
    const invitation = await findOpenInvitation(db, token)
    if (!invitation) throw problems.invalidToken()
    const existing = await findUserByEmail(db, invitation.email)
    let passwordHash: string | null = null
    let displayName: string | null = null
    if (existing) {
      // Konto gibt es schon (z. B. zweite Einladung in ein weiteres Team): Passwort prüfen wie beim Anmelden
      const password = v.string(input, 'password', { max: 1000 })!
      if (!existing.password_hash || !(await verifyPassword(password, existing.password_hash))) throw problems.invalidCredentials()
    } else {
      const password = v.string(input, 'password', { max: 1000 })!
      const pwProblem = passwordProblem(password)
      if (pwProblem) throw problems.invalidInput(pwProblem)
      displayName = v.name(input, 'displayName', 60)!
      passwordHash = await hashPassword(password)
    }
    const locale = v.oneOf(input, 'locale', v.LOCALES) ?? null
    const userId = await acceptInvitation(db, hashToken(token), { displayName, passwordHash, locale })
    return createSession(db, config, (await findUserById(db, userId))!, clientOf(request))
  })
}
