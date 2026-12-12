import { buildApp } from './app.ts'
import { createMicrosoftProvider } from './auth/microsoft.ts'
import { loadConfig } from './config.ts'
import { createPool, migrate } from './db.ts'
import { createMailer } from './mail.ts'

const config = loadConfig()
const db = createPool(config.database)
await migrate(db, (msg) => console.log(msg))

const app = buildApp({
  config,
  db,
  mailer: createMailer(config.mail, (msg) => console.log(msg)),
  ...(config.microsoft ? { microsoft: createMicrosoftProvider(config.microsoft, `${config.publicUrl}/v1/auth/microsoft/callback`) } : {}),
  logger: true,
})

const shutdown = async () => {
  await app.close()
  await db.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

await app.listen({ host: config.host, port: config.port })
