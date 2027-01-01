import { buildApp } from './app.ts'
import { createMicrosoftProvider } from './auth/microsoft.ts'
import { loadConfig } from './config.ts'
import { createPool, migrate } from './db.ts'
import { createMailer } from './mail.ts'
import { startNotificationWorker } from './notify/notify.ts'
import { startRetentionWorker } from './privacy/routes.ts'
import { createUpdates } from './updates/updates.ts'

const config = loadConfig()
const db = createPool(config.database)
await migrate(db, (msg) => console.log(msg))

const mailer = createMailer(config.mail, (msg) => console.log(msg))
const updates = createUpdates({ ...config.updates, warn: (msg) => console.warn(msg) })
const app = buildApp({
  config,
  db,
  mailer,
  updates,
  ...(config.microsoft ? { microsoft: createMicrosoftProvider(config.microsoft, `${config.publicUrl}/v1/auth/microsoft/callback`) } : {}),
  logger: true,
})

const stopWorker = startNotificationWorker(db, mailer, config.publicUrl, (msg) => console.error(msg))
const stopRetention = startRetentionWorker(db, (msg) => console.log(msg))

const stopUpdates = updates.start()

const shutdown = async () => {
  stopWorker()
  stopRetention()
  stopUpdates()
  await app.close()
  await db.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

await app.listen({ host: config.host, port: config.port })
