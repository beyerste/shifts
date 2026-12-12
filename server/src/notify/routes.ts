import type { FastifyInstance } from 'fastify'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { loadPrefs } from './notify.ts'
import { ADMIN_EVENTS, EVENTS, renderNotification, type NotificationData } from './texts.ts'

const LEADS = [30, 60, 120, 240, 720, 1440] as const

export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  /** Eigene Nachrichten, neueste zuerst, im Text der eigenen Sprache */
  app.get<{ Querystring: { limit?: string } }>('/v1/me/notifications', async (request) => {
    const actor = await app.actor(request)
    const limit = Math.min(Math.max(Number(request.query.limit ?? 50) || 50, 1), 200)
    const locale = (await db.query<{ locale: v.Locale }>(
      `SELECT coalesce(u.locale, o.locale, 'de') AS locale FROM users u LEFT JOIN organizations o ON o.id = u.organization_id WHERE u.id = $1`,
      [actor.userId],
    )).rows[0]!.locale
    const { rows } = await db.query<{ id: string; event: string; data: NotificationData; created_at: Date; read_at: Date | null }>(
      'SELECT id, event, data, created_at, read_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [actor.userId, limit],
    )
    const unread = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [actor.userId])).rows[0]!.n
    return {
      unread,
      items: rows.map((r) => ({
        id: r.id,
        event: r.event,
        ...renderNotification(r.event, r.data, locale),
        link: r.data.link ?? null,
        createdAt: r.created_at.toISOString(),
        read: r.read_at !== null,
      })),
    }
  })

  /** Als gelesen markieren: bestimmte Nachrichten oder (ohne ids) alle */
  app.post('/v1/me/notifications/read', async (request, reply) => {
    const actor = await app.actor(request)
    const input = v.body(request.body ?? {})
    if (input.ids !== undefined) {
      if (!Array.isArray(input.ids) || input.ids.length > 200 || input.ids.some((id) => !v.isUuid(id))) {
        throw problems.invalidInput('Feld "ids" muss eine Liste von IDs sein.')
      }
      await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY ($2::uuid[]) AND read_at IS NULL', [actor.userId, input.ids])
    } else {
      await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [actor.userId])
    }
    return reply.code(204).send()
  })

  app.get('/v1/me/notification-settings', async (request) => {
    const actor = await app.actor(request)
    const prefs = await loadPrefs(db, actor.userId)
    const admin = actor.orgAdmin || !!(await db.query('SELECT 1 FROM team_members WHERE user_id = $1 AND is_admin', [actor.userId])).rowCount
    return { ...prefs, events: EVENTS.filter((e) => admin || !ADMIN_EVENTS.includes(e)), leadOptions: LEADS }
  })

  app.put('/v1/me/notification-settings', async (request) => {
    const actor = await app.actor(request)
    const input = v.body(request.body)
    const prefs = await loadPrefs(db, actor.userId)
    if (input.channels !== undefined) {
      const channels = v.body(input.channels)
      for (const [event, channel] of Object.entries(channels)) {
        if (!(EVENTS as readonly string[]).includes(event)) throw problems.invalidInput(`Unbekannter Anlass "${event}".`)
        if (channel !== 'email' && channel !== 'off') throw problems.invalidInput('Kanal muss "email" oder "off" sein.')
        prefs.channels[event as keyof typeof prefs.channels] = channel
      }
    }
    if (input.upcomingLeadMinutes !== undefined) {
      const lead = input.upcomingLeadMinutes
      if (lead !== null && !LEADS.includes(lead as (typeof LEADS)[number])) throw problems.invalidInput(`Vorlauf muss einer von ${LEADS.join(', ')} Minuten sein.`)
      prefs.upcomingLeadMinutes = lead as number | null
    }
    await db.query(
      `INSERT INTO notification_prefs (user_id, channels, upcoming_lead_minutes) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET channels = EXCLUDED.channels, upcoming_lead_minutes = EXCLUDED.upcoming_lead_minutes, updated_at = now()`,
      [actor.userId, JSON.stringify(prefs.channels), prefs.upcomingLeadMinutes],
    )
    return prefs
  })
}
