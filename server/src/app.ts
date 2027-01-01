import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { Mailer } from './mail.ts'
import { Problem, problems, sendProblem } from './problem.ts'
import { IMAGE_TYPES } from './validate.ts'
import { verifyAccessToken } from './auth/tokens.ts'
import { loadActor, type Actor } from './access.ts'
import { authRoutes } from './auth/routes.ts'
import { microsoftRoutes, type MicrosoftProvider } from './auth/microsoft.ts'
import { meRoutes } from './me/routes.ts'
import { reportRoutes } from './reports/routes.ts'
import { icalRoutes } from './me/ical.ts'
import { organizationRoutes } from './orgs/routes.ts'
import { invitationRoutes } from './orgs/invitations.ts'
import { teamRoutes } from './teams/routes.ts'
import { placeholderRoutes } from './teams/placeholders.ts'
import { shiftRoutes } from './plan/shiftRoutes.ts'
import { planRoutes } from './plan/routes.ts'
import { holidayRoutes } from './holidays/routes.ts'
import { calendarRoutes } from './calendar/routes.ts'
import { notificationRoutes } from './notify/routes.ts'
import { absenceRoutes } from './absences/routes.ts'
import { swapRoutes } from './swaps/routes.ts'
import { taskRoutes } from './tasks/routes.ts'
import { privacyRoutes } from './privacy/routes.ts'
import { updateRoutes } from './updates/routes.ts'
import type { Updates } from './updates/updates.ts'

export type AppDeps = {
  config: Config
  db: Db
  mailer: Mailer
  /** Anmeldung mit Microsoft; ohne Client-ID und Geheimnis in shifts.env nicht verfügbar */
  microsoft?: MicrosoftProvider
  updates: Updates
  logger?: boolean
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: AppDeps
    /** Prüft Zugangstoken und Sitzung und lädt den aktuellen Stand der Person */
    actor: (request: FastifyRequest) => Promise<Actor>
  }
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? false,
    // Caddy läuft auf demselben Rechner; nur ihm wird X-Forwarded-For geglaubt.
    trustProxy: '127.0.0.1',
    bodyLimit: 64 * 1024,
  })
  app.decorate('deps', deps)
  app.addContentTypeParser([...IMAGE_TYPES], { parseAs: 'buffer', bodyLimit: 512 * 1024 }, (_req, payload, done) => done(null, payload))

  app.decorate('actor', async (request: FastifyRequest): Promise<Actor> => {
    const header = request.headers.authorization ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : ''
    const claims = token ? await verifyAccessToken(token, deps.config.jwtSecret) : undefined
    if (!claims) throw problems.unauthorized()
    const { rowCount } = await deps.db.query(
      'SELECT 1 FROM sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()',
      [claims.sessionId, claims.userId],
    )
    if (!rowCount) throw problems.unauthorized()
    const actor = await loadActor(deps.db, claims.userId, claims.sessionId)
    if (!actor) throw problems.unauthorized()
    return actor
  })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof Problem) return sendProblem(reply, error)
    const status = (error as { statusCode?: number }).statusCode
    if (status === 413) return sendProblem(reply, new Problem(413, 'too_large', 'Die Datei ist zu groß'))
    if (status === 415) return sendProblem(reply, new Problem(415, 'unsupported_type', 'Dieses Format wird nicht unterstützt'))
    if (status && status >= 400 && status < 500) {
      return sendProblem(reply, new Problem(status, 'invalid_input', 'Ungültige Anfrage', (error as Error).message))
    }
    request.log.error(error)
    return sendProblem(reply, new Problem(500, 'internal_error', 'Interner Fehler'))
  })
  app.setNotFoundHandler((_request, reply) => sendProblem(reply, problems.notFound()))

  app.get('/v1/health', async () => {
    await deps.db.query('SELECT 1')
    return { status: 'ok' }
  })
  app.register(authRoutes)
  app.register(notificationRoutes)
  app.register(absenceRoutes)
  app.register(swapRoutes)
  app.register(taskRoutes)
  app.register(privacyRoutes)
  app.register(microsoftRoutes)
  app.register(meRoutes)
  app.register(icalRoutes)
  app.register(organizationRoutes)
  app.register(invitationRoutes)
  app.register(teamRoutes)
  app.register(placeholderRoutes)
  app.register(shiftRoutes)
  app.register(planRoutes)
  app.register(holidayRoutes)
  app.register(calendarRoutes)
  app.register(reportRoutes)
  app.register(updateRoutes)
  return app
}
