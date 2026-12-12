import { createHash, randomBytes } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { FastifyInstance } from 'fastify'
import { createSession, findUserById } from '../accounts.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { acceptInvitation, findOpenInvitation } from '../orgs/invitations.ts'
import { clientOf, limiter } from './routes.ts'
import { hashToken, randomToken } from './tokens.ts'

export type MicrosoftIdentity = { tenantId: string; subject: string; email?: string; name?: string }

/** Anmeldung mit Microsoft (Entra ID, Arbeits- und private Konten) über OpenID Connect mit PKCE. */
export type MicrosoftProvider = {
  authorizeUrl: (p: { state: string; nonce: string; codeChallenge: string }) => string
  /** Tauscht den Code gegen ein ID-Token und prüft es; undefined, wenn etwas nicht passt */
  exchange: (code: string, codeVerifier: string, nonce: string) => Promise<MicrosoftIdentity | undefined>
}

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0'

export function createMicrosoftProvider(config: { clientId: string; clientSecret: string }, redirectUri: string): MicrosoftProvider {
  const keys = createRemoteJWKSet(new URL('https://login.microsoftonline.com/common/discovery/v2.0/keys'))
  return {
    authorizeUrl: ({ state, nonce, codeChallenge }) => {
      const url = new URL(`${AUTHORITY}/authorize`)
      url.search = new URLSearchParams({
        client_id: config.clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        response_mode: 'query',
        scope: 'openid profile email',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString()
      return url.toString()
    },
    exchange: async (code, codeVerifier, nonce) => {
      const response = await fetch(`${AUTHORITY}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
          scope: 'openid profile email',
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) return undefined
      const idToken = ((await response.json()) as { id_token?: string }).id_token
      if (!idToken) return undefined
      try {
        const { payload } = await jwtVerify(idToken, keys, { audience: config.clientId, algorithms: ['RS256'] })
        const tid = typeof payload.tid === 'string' ? payload.tid : ''
        // Mandantenfähig: Der Aussteller muss zum Mandanten im Token passen.
        if (!tid || payload.iss !== `https://login.microsoftonline.com/${tid}/v2.0`) return undefined
        if (payload.nonce !== nonce || typeof payload.sub !== 'string') return undefined
        const email = typeof payload.email === 'string' ? payload.email : typeof payload.preferred_username === 'string' ? payload.preferred_username : undefined
        const name = typeof payload.name === 'string' ? payload.name : undefined
        return { tenantId: tid, subject: payload.sub, ...(email ? { email } : {}), ...(name ? { name } : {}) }
      } catch {
        return undefined
      }
    },
  }
}

type StateRow = {
  state: string
  nonce: string
  code_verifier: string
  mode: 'login' | 'invite' | 'link'
  user_id: string | null
  invitation_hash: Buffer | null
  client: string | null
  result_user_id: string | null
}

/**
 * Ablauf im Browser:
 *   1. POST /v1/auth/microsoft/start → Adresse bei Microsoft (Webseite leitet dorthin weiter)
 *   2. Microsoft leitet zu GET /v1/auth/microsoft/callback zurück; die API prüft alles und leitet
 *      zur Webseite weiter, mit einem einmaligen Code im Fragment (#ergebnis=…) oder einem Fehler (#fehler=…)
 *   3. POST /v1/auth/microsoft/complete mit dem Code → Sitzung (bzw. 204 beim Verbinden)
 *
 * Konten werden nie über die E-Mail-Adresse von Microsoft verbunden (sie ist dort nicht immer bestätigt),
 * sondern nur über eine Einladung oder ausdrücklich aus dem angemeldeten Konto heraus.
 */
export async function microsoftRoutes(app: FastifyInstance): Promise<void> {
  const { config, db, microsoft } = app.deps
  const startIp = limiter(30, 15)

  const back = (params: Record<string, string>) => `${config.publicUrl}/anmelden/microsoft#${new URLSearchParams(params).toString()}`

  /** Öffentlich: Welche Anmeldewege gibt es? (für die Anmeldeseite) */
  app.get('/v1/auth/providers', async () => ({ microsoft: !!microsoft }))

  app.post('/v1/auth/microsoft/start', async (request) => {
    startIp(request.ip)
    if (!microsoft) throw problems.providerNotConfigured()
    const input = v.body(request.body ?? {})
    const mode = v.oneOf(input, 'mode', ['login', 'invite', 'link'] as const) ?? 'login'
    let userId: string | null = null
    let invitationHash: Buffer | null = null
    if (mode === 'link') userId = (await app.actor(request)).userId
    if (mode === 'invite') {
      const token = v.string(input, 'invitationToken', { max: 200 })!
      if (!(await findOpenInvitation(db, token))) throw problems.invalidToken()
      invitationHash = hashToken(token)
    }
    const state = randomToken()
    const nonce = randomToken()
    const codeVerifier = randomBytes(48).toString('base64url')
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
    await db.query('DELETE FROM oauth_states WHERE expires_at < now()')
    await db.query(
      `INSERT INTO oauth_states (state, nonce, code_verifier, mode, user_id, invitation_hash, client, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '15 minutes')`,
      [state, nonce, codeVerifier, mode, userId, invitationHash, clientOf(request)?.slice(0, 100) ?? null],
    )
    return { url: microsoft.authorizeUrl({ state, nonce, codeChallenge }) }
  })

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/v1/auth/microsoft/callback', async (request, reply) => {
    const { code, state, error } = request.query
    const row = state
      ? (await db.query<StateRow>('SELECT * FROM oauth_states WHERE state = $1 AND expires_at > now() AND result_hash IS NULL', [state])).rows[0]
      : undefined
    if (!row || !microsoft) return reply.redirect(back({ fehler: 'invalid_token' }))
    if (error || !code) {
      await db.query('DELETE FROM oauth_states WHERE state = $1', [row.state])
      return reply.redirect(back({ fehler: error === 'access_denied' ? 'cancelled' : 'microsoft_failed', modus: row.mode }))
    }
    const fail = async (code: string) => {
      await db.query('DELETE FROM oauth_states WHERE state = $1', [row.state])
      return reply.redirect(back({ fehler: code, modus: row.mode }))
    }
    const identity = await microsoft.exchange(code, row.code_verifier, row.nonce).catch(() => undefined)
    if (!identity) return fail('microsoft_failed')

    const linked = (
      await db.query<{ user_id: string }>(
        `SELECT user_id FROM user_identities WHERE provider = 'microsoft' AND tenant_id = $1 AND subject = $2`,
        [identity.tenantId, identity.subject],
      )
    ).rows[0]?.user_id

    let userId: string
    if (row.mode === 'login') {
      if (!linked) return fail('identity_not_linked')
      userId = linked
    } else if (row.mode === 'link') {
      if (linked && linked !== row.user_id) return fail('identity_taken')
      userId = row.user_id!
    } else {
      if (linked) return fail('identity_taken')
      const invitation = (await db.query('SELECT 1 FROM invitations WHERE token_hash = $1', [row.invitation_hash])).rowCount
      if (!invitation) return fail('invalid_token')
      try {
        userId = await acceptInvitation(db, row.invitation_hash!, { displayName: identity.name ?? null, passwordHash: null, locale: null })
      } catch {
        return fail('invalid_token')
      }
    }
    await db.query(
      `INSERT INTO user_identities (provider, tenant_id, subject, user_id, email) VALUES ('microsoft', $1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [identity.tenantId, identity.subject, userId, identity.email ?? null],
    )
    const result = randomToken()
    await db.query(
      `UPDATE oauth_states SET result_hash = $2, result_user_id = $3, expires_at = now() + interval '5 minutes' WHERE state = $1`,
      [row.state, hashToken(result), userId],
    )
    return reply.redirect(back({ ergebnis: result, modus: row.mode }))
  })

  app.post('/v1/auth/microsoft/complete', async (request, reply) => {
    startIp(request.ip)
    const result = v.string(v.body(request.body), 'result', { max: 200 })!
    const row = (
      await db.query<StateRow>('DELETE FROM oauth_states WHERE result_hash = $1 AND expires_at > now() RETURNING *', [hashToken(result)])
    ).rows[0]
    if (!row?.result_user_id) throw problems.invalidToken()
    if (row.mode === 'link') return reply.code(204).send()
    const user = await findUserById(db, row.result_user_id)
    if (!user) throw problems.invalidToken()
    if (user.org_blocked) throw problems.organizationBlocked()
    return createSession(db, config, user, row.client ?? undefined)
  })
}
