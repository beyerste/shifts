import type { FastifyInstance } from 'fastify'
import { randomToken } from '../auth/tokens.ts'
import { limiter } from '../auth/routes.ts'
import { audit } from '../audit.ts'
import { addDays, today } from '../plan/dates.ts'
import { myPlan } from '../plan/routes.ts'
import { problems } from '../problem.ts'

/** Wie weit der Kalender zurück und voraus reicht */
const PAST_DAYS = 30
const FUTURE_DAYS = 365

/** Text für iCal: Backslash, Semikolon, Komma und Zeilenumbrüche maskieren */
export function icsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

/** Zeitpunkt als UTC-Zeit für iCal (20270105T050000Z) */
export function icsUtc(value: string | Date): string {
  return new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

/** Zeilen nach RFC 5545 auf 75 Bytes falten */
export function icsFold(line: string): string {
  const bytes = Buffer.from(line, 'utf8')
  if (bytes.length <= 75) return line
  const parts: string[] = []
  let current = ''
  let size = 0
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8')
    // erste Zeile 75 Bytes, Folgezeilen 74 Bytes plus führendes Leerzeichen
    if (size + n > (parts.length ? 74 : 75)) {
      parts.push(current)
      current = ''
      size = 0
    }
    current += ch
    size += n
  }
  parts.push(current)
  return parts.join('\r\n ')
}

type IcsEvent = { uid: string; start: string; end: string; summary: string; description?: string }

export function buildIcs(name: string, events: IcsEvent[], now = new Date()): string {
  const stamp = icsUtc(now)
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Shifts//Schichtplan//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H']
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`, `DTSTART:${icsUtc(e.start)}`, `DTEND:${icsUtc(e.end)}`, `SUMMARY:${icsText(e.summary)}`)
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`)
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(icsFold).join('\r\n') + '\r\n'
}

const REASON = { de: { cover: 'Vertretung', swap: 'Tausch', manual: 'geändert' }, en: { cover: 'Cover', swap: 'Swap', manual: 'changed' } } as const

export async function icalRoutes(app: FastifyInstance): Promise<void> {
  const { config, db } = app.deps
  const ipLimit = limiter(120, 15)
  const linkOf = (token: string) => `${config.publicUrl}/v1/ical/${token}.ics`

  /** Eigener Abo-Link (null = ausgeschaltet) */
  app.get('/v1/me/ical', async (request) => {
    const actor = await app.actor(request)
    const token = (await db.query<{ ical_token: string | null }>('SELECT ical_token FROM users WHERE id = $1', [actor.userId])).rows[0]?.ical_token
    return { url: token ? linkOf(token) : null }
  })

  /** Link anlegen oder erneuern; ein bisheriger Link wird ungültig */
  app.post('/v1/me/ical', async (request) => {
    const actor = await app.actor(request)
    const token = randomToken()
    await db.query('UPDATE users SET ical_token = $2 WHERE id = $1', [actor.userId, token])
    if (actor.organizationId) await audit(db, { organizationId: actor.organizationId, actorId: actor.userId, action: 'create', entity: 'ical_link', entityId: actor.userId })
    return { url: linkOf(token) }
  })

  app.delete('/v1/me/ical', async (request, reply) => {
    const actor = await app.actor(request)
    await db.query('UPDATE users SET ical_token = NULL WHERE id = $1', [actor.userId])
    if (actor.organizationId) await audit(db, { organizationId: actor.organizationId, actorId: actor.userId, action: 'delete', entity: 'ical_link', entityId: actor.userId })
    return reply.code(204).send()
  })

  // Öffentlich, der Token im Link ist der Schlüssel: eigene Schichten der letzten 30 und nächsten 365 Tage
  app.get<{ Params: { file: string } }>('/v1/ical/:file', async (request, reply) => {
    ipLimit(request.ip)
    const token = request.params.file.replace(/\.ics$/, '')
    if (!/^[\w-]{20,}$/.test(token)) throw problems.notFound()
    const user = (
      await db.query<{ id: string; organization_id: string | null; locale: string | null; org_locale: string | null; timezone: string | null }>(
        `SELECT u.id, u.organization_id, u.locale, o.locale AS org_locale, o.timezone FROM users u JOIN organizations o ON o.id = u.organization_id
         WHERE u.ical_token = $1 AND o.blocked_at IS NULL`,
        [token],
      )
    ).rows[0]
    if (!user) throw problems.notFound()
    const lang = (user.locale ?? user.org_locale) === 'en' ? 'en' : 'de'
    const day = today(user.timezone ?? 'Europe/Berlin')
    const plan = await myPlan(app, user.id, user.organization_id, addDays(day, -PAST_DAYS), addDays(day, FUTURE_DAYS))
    const host = new URL(config.publicUrl).hostname || 'shifts'
    const events = plan.entries
      .filter((e) => e.userId === user.id)
      .map((e) => {
        const reason = e.reason ? REASON[lang][e.reason] : undefined
        return {
          uid: `${e.shiftId}-${e.date}@${host}`,
          start: e.start,
          end: e.end,
          summary: `${e.shiftName} (${e.teamName})`,
          description: [reason, `${config.publicUrl}/teams/${e.teamId}`].filter(Boolean).join('\n'),
        }
      })
    return reply
      .header('Content-Type', 'text/calendar; charset=utf-8')
      .header('Content-Disposition', 'inline; filename="shifts.ics"')
      .header('Cache-Control', 'private, max-age=900')
      .send(buildIcs(lang === 'en' ? 'My shifts' : 'Meine Schichten', events))
  })
}
