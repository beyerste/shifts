/**
 * Einstellungen aus der Umgebung (auf dem Server: /etc/shifts/shifts.env und /etc/shifts/api.env).
 */
export type Config = {
  host: string
  port: number
  publicUrl: string
  jwtSecret: Uint8Array
  accessTokenSeconds: number
  refreshTokenDays: number
  invitationDays: number
  database: {
    host: string
    port: number
    database: string
    user: string
    password: string
    /**
     * disable = unverschlüsselt (gleicher Rechner über Unix-Socket, Entwicklung), require = verschlüsselt ohne Prüfung,
     * verify = verschlüsselt und nur mit dem Zertifikat aus `sslCaFile` (Datenbank-Server, selbst signiert).
     * Ohne SHIFTS_DB_SSL: disable bei Unix-Socket oder localhost, sonst verify, wenn die Datei da ist, sonst require.
     */
    ssl: 'disable' | 'require' | 'verify' | 'auto'
    sslCaFile: string
  }
  mail: { smtpUrl: string | undefined; from: string }
  microsoft: { clientId: string; clientSecret: string } | undefined
  updates: {
    /** Repo und Zweig, die shifts-deploy ausrollt; der Hinweis auf eine neue Version vergleicht mit demselben Stand */
    repo: string
    branch: string
    /** Im Hintergrund auf eine neue Version prüfen; mit SHIFTS_UPDATE_CHECK=0 nur noch auf Knopfdruck */
    autoCheck: boolean
    /** Einziges Verzeichnis, in das die API schreiben darf (StateDirectory in shifts-api.service) */
    dataDir: string
  }
}

function parseSslMode(value: string | undefined): Config['database']['ssl'] {
  if (!value) return 'auto'
  if (value === 'disable' || value === 'require' || value === 'verify') return value
  throw new Error(`SHIFTS_DB_SSL muss disable, require oder verify sein (ist: ${value}).`)
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const secret = env.SHIFTS_JWT_SECRET ?? ''
  if (secret.length < 32) {
    throw new Error('SHIFTS_JWT_SECRET fehlt oder ist kürzer als 32 Zeichen (erzeugen: openssl rand -hex 32).')
  }
  const publicUrl =
    env.SHIFTS_PUBLIC_URL || (env.SHIFTS_DOMAIN ? `https://${env.SHIFTS_DOMAIN}` : `http://${env.SHIFTS_WEB_IP ?? 'localhost:5173'}`)
  const roles = (env.SHIFTS_ROLES ?? '').split(/\s+/)
  // Datenbank auf demselben Rechner: über den Unix-Socket, sonst über die IP des Datenbank-Servers.
  const local = roles.includes('db') || !env.SHIFTS_DB_IP || env.SHIFTS_DB_IP === env.SHIFTS_WEB_IP || env.SHIFTS_DB_IP === '127.0.0.1'
  const host = env.SHIFTS_DB_HOST || (local ? (env.SHIFTS_ROLES ? '/var/run/postgresql' : 'localhost') : env.SHIFTS_DB_IP!)
  const msId = env.SHIFTS_MICROSOFT_CLIENT_ID || ''
  const msSecret = env.SHIFTS_MICROSOFT_CLIENT_SECRET || ''

  return {
    host: env.SHIFTS_API_HOST || '127.0.0.1',
    port: Number(env.SHIFTS_API_PORT || 8080),
    publicUrl: publicUrl.replace(/\/$/, ''),
    jwtSecret: new TextEncoder().encode(secret),
    accessTokenSeconds: 15 * 60,
    refreshTokenDays: 60,
    invitationDays: 14,
    database: {
      host,
      port: Number(env.SHIFTS_DB_PORT || 5432),
      database: env.SHIFTS_DB_NAME || 'shifts',
      user: env.SHIFTS_DB_USER || 'shifts',
      password: env.SHIFTS_DB_PASSWORD || '',
      ssl: parseSslMode(env.SHIFTS_DB_SSL) === 'auto' && (host.startsWith('/') || host === 'localhost') ? 'disable' : parseSslMode(env.SHIFTS_DB_SSL),
      sslCaFile: env.SHIFTS_DB_SSL_CA || '/etc/shifts/db-server.pem',
    },
    mail: { smtpUrl: env.SHIFTS_SMTP_URL || undefined, from: env.SHIFTS_MAIL_FROM || 'Shifts <keine-antwort@localhost>' },
    microsoft: msId && msSecret ? { clientId: msId, clientSecret: msSecret } : undefined,
    updates: {
      repo: env.SHIFTS_REPO || 'git@github.com:beyerste/shifts.git',
      branch: env.SHIFTS_BRANCH || 'main',
      autoCheck: env.SHIFTS_UPDATE_CHECK !== '0',
      dataDir: env.SHIFTS_DATA_DIR || '/var/lib/shifts-api',
    },
  }
}
