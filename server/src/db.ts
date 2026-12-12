import { existsSync, readFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import type { Config } from './config.ts'

// Datumsspalten (date) als Text "JJJJ-MM-TT" liefern, nicht als JavaScript-Date in der Zeitzone des Servers
pg.types.setTypeParser(1082, (value) => value)

export type Db = pg.Pool

export function createPool(config: Config['database'], warn: (msg: string) => void = console.warn): Db {
  return new pg.Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: sslOptions(config, warn),
    max: 10,
  })
}

/**
 * TLS zur Datenbank. shifts-db nutzt ein selbst signiertes Zertifikat (unter Ubuntu „snakeoil“, ausgestellt auf
 * den Rechnernamen, nicht auf die IP). Deshalb wird genau dieses Zertifikat als einziges vertrauenswürdiges
 * hinterlegt (Pinning): Ein anderer Server im Netz kann sich nicht als shifts-db ausgeben. Der Name im Zertifikat
 * wird nicht verglichen, weil die API shifts-db über die IP anspricht.
 */
export function sslOptions(config: Config['database'], warn: (msg: string) => void = console.warn): pg.PoolConfig['ssl'] {
  if (config.ssl === 'disable') return false
  if (config.ssl === 'require') return { rejectUnauthorized: false }
  if (config.ssl === 'auto' && !existsSync(config.sslCaFile)) {
    warn(`Datenbank: ${config.sslCaFile} fehlt, Verbindung verschlüsselt, aber ohne Zertifikatsprüfung. ` +
      'Abhilfe: sudo /opt/shifts/infra/install.sh (holt das Zertifikat von shifts-db).')
    return { rejectUnauthorized: false }
  }
  return { ca: readFileSync(config.sslCaFile, 'utf8'), rejectUnauthorized: true, checkServerIdentity: () => undefined }
}

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'migrations')

/** Spielt alle noch nicht eingespielten SQL-Dateien aus migrations/ der Reihe nach ein. */
export async function migrate(db: Db, log: (msg: string) => void = () => {}): Promise<void> {
  const client = await db.connect()
  try {
    // Nur ein Prozess gleichzeitig (z. B. bei Neustart während eines Deploys).
    await client.query('SELECT pg_advisory_lock(814023)')
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name))
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort()
    for (const file of files) {
      if (done.has(file)) continue
      const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8')
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file])
        await client.query('COMMIT')
        log(`Migration eingespielt: ${file}`)
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(814023)').catch(() => {})
    client.release()
  }
}
