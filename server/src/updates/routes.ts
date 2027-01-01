import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireSystemAdmin, type Actor } from '../access.ts'
import { audit } from '../audit.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { SOURCES } from './updates.ts'

/** Update der Installation: betrifft alle Firmen, deshalb nur für System-Admins */
export async function updateRoutes(app: FastifyInstance): Promise<void> {
  const { db, updates } = app.deps

  const systemAdmin = async (request: FastifyRequest): Promise<Actor> => {
    const actor = await app.actor(request)
    requireSystemAdmin(actor)
    return actor
  }

  app.get('/v1/system/update', async (request) => {
    await systemAdmin(request)
    return updates.state()
  })

  app.get('/v1/system/update/run', async (request) => {
    await systemAdmin(request)
    return updates.lastRun()
  })

  app.post('/v1/system/update/check', async (request) => {
    await systemAdmin(request)
    await updates.check()
    return updates.state()
  })

  app.put('/v1/system/update/source', async (request) => {
    const actor = await systemAdmin(request)
    const source = v.oneOf(v.body(request.body), 'source', SOURCES)
    if (!source) throw problems.invalidInput('Feld "source" fehlt.')
    if (source !== updates.source()) {
      try {
        updates.setSource(source)
      } catch (error) {
        // Verzeichnis fehlt noch: Server vor dieser Version eingerichtet
        request.log.error(error)
        throw problems.updateNotInstalled()
      }
      await audit(db, { organizationId: null, actorId: actor.userId, action: 'update', entity: 'update_source', data: { source } })
    }
    await updates.check()
    return updates.state()
  })

  app.post('/v1/system/update/start', async (request, reply) => {
    const actor = await systemAdmin(request)
    if (!updates.canInstall()) throw problems.updateNotInstalled()
    if (!updates.requestInstall()) throw problems.updateRunning()
    await audit(db, { organizationId: null, actorId: actor.userId, action: 'start', entity: 'update' })
    return reply.code(202).send(updates.lastRun())
  })
}
