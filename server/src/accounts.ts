import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { hashToken, randomToken, signAccessToken } from './auth/tokens.ts'
import type { Locale } from './validate.ts'

export type UserRow = {
  id: string
  organization_id: string | null
  email: string
  password_hash: string | null
  display_name: string
  locale: Locale | null
  is_system_admin: boolean
  is_org_admin: boolean
  created_at: Date
  providers: string[]
  org_blocked: boolean
}

/** Konto, wie es die API liefert (Schema `User` in openapi.yaml). */
export type User = {
  id: string
  organizationId: string | null
  email: string
  displayName: string
  locale: Locale | null
  systemAdmin: boolean
  orgAdmin: boolean
  providers: string[]
  createdAt: string
}

export type Session = { accessToken: string; refreshToken: string; expiresIn: number; user: User }

const USER_SELECT = `
  SELECT u.*, coalesce(o.blocked_at IS NOT NULL, false) AS org_blocked,
    array_remove(
      ARRAY[CASE WHEN u.password_hash IS NOT NULL THEN 'email' END]
        || coalesce((SELECT array_agg(DISTINCT i.provider) FROM user_identities i WHERE i.user_id = u.id), '{}'),
      NULL) AS providers
  FROM users u LEFT JOIN organizations o ON o.id = u.organization_id`

export function toUser(row: UserRow): User {
  return {
    id: row.id,
    organizationId: row.organization_id,
    email: row.email,
    displayName: row.display_name,
    locale: row.locale,
    systemAdmin: row.is_system_admin,
    orgAdmin: row.is_org_admin,
    providers: row.providers,
    createdAt: row.created_at.toISOString(),
  }
}

export async function findUserById(db: Db, id: string): Promise<UserRow | undefined> {
  return (await db.query<UserRow>(`${USER_SELECT} WHERE u.id = $1`, [id])).rows[0]
}

export async function findUserByEmail(db: Db, email: string): Promise<UserRow | undefined> {
  return (await db.query<UserRow>(`${USER_SELECT} WHERE u.email = $1`, [email.trim().toLowerCase()])).rows[0]
}

export async function sessionResponse(config: Config, user: UserRow, sessionId: string, refreshToken: string): Promise<Session> {
  return {
    accessToken: await signAccessToken({ userId: user.id, sessionId }, config.jwtSecret, config.accessTokenSeconds),
    refreshToken,
    expiresIn: config.accessTokenSeconds,
    user: toUser(user),
  }
}

/** Neue Sitzung (ein Gerät). Im Client steht, welche App bzw. welcher Browser es war. */
export async function createSession(db: Db, config: Config, user: UserRow, client?: string): Promise<Session> {
  const refreshToken = randomToken()
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO sessions (user_id, refresh_hash, client, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(days => $4)) RETURNING id`,
    [user.id, hashToken(refreshToken), client?.slice(0, 100) ?? null, config.refreshTokenDays],
  )
  return sessionResponse(config, user, rows[0]!.id, refreshToken)
}

/** Link zum Setzen des Passworts (Passwort vergessen, neue System-Admins). Gültigkeit in Minuten. */
export async function createPasswordReset(db: Db, user: { id: string; email: string }, minutes = 60): Promise<string> {
  const token = randomToken()
  await db.query('DELETE FROM password_resets WHERE user_id = $1', [user.id])
  await db.query(
    'INSERT INTO password_resets (token_hash, user_id, email, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4))',
    [hashToken(token), user.id, user.email, minutes],
  )
  return token
}

/** Neues Passwort; meldet alle Geräte ab. */
export async function setPassword(db: Db, userId: string, passwordHash: string): Promise<void> {
  await db.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [userId, passwordHash])
  await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId])
  await db.query('DELETE FROM password_resets WHERE user_id = $1', [userId])
}

/** Sprache für Mails: eigene, sonst die der Firma, sonst Deutsch */
export async function mailLocale(db: Db, userId: string): Promise<Locale> {
  const { rows } = await db.query<{ locale: Locale }>(
    `SELECT coalesce(u.locale, o.locale, 'de') AS locale FROM users u LEFT JOIN organizations o ON o.id = u.organization_id WHERE u.id = $1`,
    [userId],
  )
  return rows[0]?.locale ?? 'de'
}
