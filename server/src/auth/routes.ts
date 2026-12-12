import type { FastifyInstance, FastifyRequest } from 'fastify'
import { createPasswordReset, createSession, findUserByEmail, findUserById, mailLocale, sessionResponse, setPassword } from '../accounts.ts'
import { passwordResetMail } from '../mail.ts'
import { problems } from '../problem.ts'
import { RateLimiter } from '../rateLimit.ts'
import * as v from '../validate.ts'
import { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from './passwords.ts'
import { hashToken, randomToken } from './tokens.ts'

const MINUTE = 60_000
/** So lange darf das vorige Refresh-Token nach einem Tausch noch einmal kommen (zweiter Tab, Funkloch). */
const REFRESH_GRACE_SECONDS = 60

export function clientOf(request: FastifyRequest): string | undefined {
  const value = request.headers['x-shifts-client']
  return typeof value === 'string' ? value : undefined
}

export function limiter(limit: number, minutes: number) {
  const l = new RateLimiter(limit, minutes * MINUTE)
  return (key: string) => {
    const wait = l.hit(key)
    if (wait !== undefined) throw problems.tooManyRequests(wait)
  }
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const { config, db, mailer } = app.deps
  const loginIp = limiter(30, 15)
  const loginEmail = new RateLimiter(10, 15 * MINUTE)
  const tokenIp = limiter(60, 15)
  const forgotIp = limiter(10, 60)
  const forgotEmail = new RateLimiter(3, 60 * MINUTE)

  app.post('/v1/auth/login', async (request) => {
    loginIp(request.ip)
    const input = v.body(request.body)
    const email = v.email(input)
    const password = v.string(input, 'password', { max: 1000 })!
    const wait = loginEmail.hit(email)
    if (wait !== undefined) throw problems.tooManyRequests(wait)

    const user = await findUserByEmail(db, email)
    if (!user?.password_hash) {
      await burnPasswordCheck(password)
      throw problems.invalidCredentials()
    }
    if (!(await verifyPassword(password, user.password_hash))) throw problems.invalidCredentials()
    if (user.org_blocked) throw problems.organizationBlocked()
    loginEmail.reset(email)
    return createSession(db, config, user, clientOf(request))
  })

  app.post('/v1/auth/refresh', async (request) => {
    tokenIp(request.ip)
    const token = v.string(v.body(request.body), 'refreshToken', { max: 200 })!
    const hash = hashToken(token)
    const next = randomToken()
    const rotated = await db.query<{ id: string; user_id: string }>(
      `UPDATE sessions SET previous_refresh_hash = refresh_hash, refresh_hash = $2, last_used_at = now(), rotated_at = now(),
         expires_at = now() + make_interval(days => $3)
       WHERE refresh_hash = $1 AND revoked_at IS NULL AND expires_at > now()
       RETURNING id, user_id`,
      [hash, hashToken(next), config.refreshTokenDays],
    )
    const session =
      rotated.rows[0] ??
      (
        await db.query<{ id: string; user_id: string }>(
          `UPDATE sessions SET refresh_hash = $2, last_used_at = now()
           WHERE previous_refresh_hash = $1 AND revoked_at IS NULL AND expires_at > now()
             AND rotated_at > now() - make_interval(secs => $3)
           RETURNING id, user_id`,
          [hash, hashToken(next), REFRESH_GRACE_SECONDS],
        )
      ).rows[0]
    if (!session) {
      // Ein schon getauschtes Token taucht wieder auf: vermutlich gestohlen, Sitzung beenden.
      await db.query('UPDATE sessions SET revoked_at = now() WHERE previous_refresh_hash = $1 AND revoked_at IS NULL', [hash])
      throw problems.invalidToken()
    }
    const user = (await findUserById(db, session.user_id))!
    if (user.org_blocked) throw problems.organizationBlocked()
    return sessionResponse(config, user, session.id, next)
  })

  app.post('/v1/auth/logout', async (request, reply) => {
    const actor = await app.actor(request)
    await db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [actor.sessionId])
    return reply.code(204).send()
  })

  // Passwort vergessen: immer 204, egal ob es die Adresse gibt (sonst ließe sich nach Konten suchen).
  app.post('/v1/auth/password/forgot', async (request, reply) => {
    forgotIp(request.ip)
    const email = v.email(v.body(request.body))
    if (forgotEmail.hit(email) === undefined) {
      void (async () => {
        const user = await findUserByEmail(db, email)
        if (!user) return
        const token = await createPasswordReset(db, user)
        const link = `${config.publicUrl}/passwort/${token}`
        await mailer(passwordResetMail(user.email, await mailLocale(db, user.id), { name: user.display_name, link }))
      })().catch((error) => app.log.error({ err: error }, 'E-Mail zum Zurücksetzen des Passworts konnte nicht verschickt werden'))
    }
    return reply.code(204).send()
  })

  // Neues Passwort mit dem Token aus der E-Mail; meldet auf diesem Gerät an, alle anderen ab.
  app.post('/v1/auth/password/reset', async (request) => {
    tokenIp(request.ip)
    const input = v.body(request.body)
    const token = v.string(input, 'token', { max: 200 })!
    const password = v.string(input, 'password', { max: 1000 })!
    const pwProblem = passwordProblem(password)
    if (pwProblem) throw problems.invalidInput(pwProblem)
    const { rows } = await db.query<{ user_id: string; email: string }>(
      'DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING user_id, email',
      [hashToken(token)],
    )
    const row = rows[0]
    const user = row && (await findUserById(db, row.user_id))
    if (!user || user.email !== row.email) throw problems.invalidToken()
    await setPassword(db, user.id, await hashPassword(password))
    if (user.org_blocked) throw problems.organizationBlocked()
    return createSession(db, config, (await findUserById(db, user.id))!, clientOf(request))
  })
}
