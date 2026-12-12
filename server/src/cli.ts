// Verwaltung auf dem Server, z. B. den ersten System-Admin anlegen.
// Auf dem Server:  sudo shifts-admin systemadmin anna@example.de "Anna Muster"
import { createPasswordReset, findUserByEmail } from './accounts.ts'
import { loadConfig } from './config.ts'
import { createPool, migrate } from './db.ts'

const HELP = `Shifts-Verwaltung

  shifts-admin systemadmin <E-Mail> [Name]     System-Admin anlegen (oder ein Konto dazu machen)
                                               und einen Link zum Setzen des Passworts ausgeben
  shifts-admin systemadmin <E-Mail> --entfernen  Rolle System-Admin entziehen
  shifts-admin systemadmins                    alle System-Admins anzeigen
  shifts-admin passwort-link <E-Mail>          Link zum Setzen des Passworts (24 Stunden gültig)
  shifts-admin firmen                          alle Firmen mit Anzahl Personen und Teams`

const [command, ...args] = process.argv.slice(2)
const config = loadConfig()
const db = createPool(config.database)

const link = async (user: { id: string; email: string }) => `${config.publicUrl}/passwort/${await createPasswordReset(db, user, 24 * 60)}`

try {
  await migrate(db)
  if (command === 'systemadmin' && args.length >= 1) {
    const email = args[0]!.trim().toLowerCase()
    const user = await findUserByEmail(db, email)
    if (args[1] === '--entfernen') {
      if (!user?.is_system_admin) throw new Error(`${email} ist kein System-Admin.`)
      const count = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM users WHERE is_system_admin')).rows[0]!.n
      if (count <= 1) throw new Error('Es muss mindestens ein System-Admin bleiben.')
      if (!user.organization_id) throw new Error('Dieses Konto gehört zu keiner Firma und wäre danach nutzlos. Lösche es stattdessen in der Datenbank.')
      await db.query('UPDATE users SET is_system_admin = false WHERE id = $1', [user.id])
      console.log(`${user.display_name} <${user.email}> ist kein System-Admin mehr.`)
    } else if (user) {
      await db.query('UPDATE users SET is_system_admin = true WHERE id = $1', [user.id])
      console.log(`${user.display_name} <${user.email}> ist jetzt System-Admin.`)
    } else {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Bitte eine gültige E-Mail-Adresse angeben.')
      const name = (args[1] ?? email.split('@')[0]!).slice(0, 60)
      const { rows } = await db.query<{ id: string; email: string }>(
        'INSERT INTO users (email, display_name, is_system_admin) VALUES ($1, $2, true) RETURNING id, email',
        [email, name],
      )
      console.log(`System-Admin ${name} <${email}> angelegt.\nPasswort festlegen (24 Stunden gültig):\n  ${await link(rows[0]!)}`)
    }
  } else if (command === 'systemadmins') {
    const { rows } = await db.query<{ display_name: string; email: string }>('SELECT display_name, email FROM users WHERE is_system_admin ORDER BY created_at')
    console.log(rows.length ? rows.map((r) => `${r.display_name} <${r.email}>`).join('\n') : 'Noch kein System-Admin.')
  } else if (command === 'passwort-link' && args.length === 1) {
    const user = await findUserByEmail(db, args[0]!)
    if (!user) throw new Error(`Kein Konto mit der E-Mail-Adresse ${args[0]}.`)
    console.log(`Passwort festlegen für ${user.display_name} (24 Stunden gültig):\n  ${await link(user)}`)
  } else if (command === 'firmen') {
    const { rows } = await db.query<{ name: string; users: number; teams: number; blocked: boolean }>(
      `SELECT o.name, (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id) AS users,
         (SELECT count(*)::int FROM teams t WHERE t.organization_id = o.id) AS teams, o.blocked_at IS NOT NULL AS blocked
       FROM organizations o ORDER BY lower(o.name)`,
    )
    console.log(rows.length ? rows.map((r) => `${r.name}: ${r.users} Personen, ${r.teams} Teams${r.blocked ? ' (gesperrt)' : ''}`).join('\n') : 'Noch keine Firma.')
  } else {
    console.log(HELP)
    process.exitCode = command ? 1 : 0
  }
} catch (error) {
  const message = error as { title?: string; detail?: string; message?: string }
  console.error(`Fehler: ${message.detail ?? message.title ?? message.message}`)
  process.exitCode = 1
} finally {
  await db.end()
}
