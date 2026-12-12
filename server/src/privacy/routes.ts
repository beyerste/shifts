import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.ts'
import { findUserById, toUser } from '../accounts.ts'

/** Gelesene und ungelesene Benachrichtigungen werden nach so vielen Tagen gelöscht */
export const NOTIFICATION_DAYS = 180

/**
 * Löschfristen anwenden: beendete Abwesenheiten nach der Frist der Firma, alte Benachrichtigungen,
 * abgelaufene Einladungen und Sitzungen. Gibt zurück, wie viel gelöscht wurde.
 */
export async function applyRetention(db: Db, now: Date = new Date()): Promise<{ absences: number; notifications: number }> {
  const absences = await db.query(
    `DELETE FROM absences a USING users u, organizations o
     WHERE u.id = a.user_id AND o.id = u.organization_id AND o.absence_retention_months IS NOT NULL
       AND a.end_date < ($1::timestamptz AT TIME ZONE o.timezone)::date - make_interval(months => o.absence_retention_months)`,
    [now],
  )
  const notifications = await db.query(`DELETE FROM notifications WHERE created_at < $1::timestamptz - make_interval(days => $2)`, [now, NOTIFICATION_DAYS])
  return { absences: absences.rowCount ?? 0, notifications: notifications.rowCount ?? 0 }
}

/** Einmal beim Start, danach alle sechs Stunden */
export function startRetentionWorker(db: Db, log: (msg: string) => void, intervalMs = 6 * 3600_000): () => void {
  const tick = async () => {
    try {
      const done = await applyRetention(db)
      if (done.absences || done.notifications) log(`Löschfristen: ${done.absences} Abwesenheiten, ${done.notifications} Benachrichtigungen gelöscht`)
    } catch (error) {
      log(`Löschfristen: ${(error as Error).message}`)
    }
  }
  const timer = setInterval(() => void tick(), intervalMs)
  void tick()
  return () => clearInterval(timer)
}

const q = async <T>(db: Db, sql: string, values: unknown[]) => (await db.query<T & Record<string, unknown>>(sql, values)).rows

/** Alle Daten, die zu einer Person gespeichert sind (Art. 15 und 20 DSGVO) */
export async function exportUserData(db: Db, userId: string) {
  const user = (await findUserById(db, userId))!
  return {
    exportedAt: new Date().toISOString(),
    account: toUser(user),
    organization: (await q(db, 'SELECT o.name FROM organizations o JOIN users u ON u.organization_id = o.id WHERE u.id = $1', [userId]))[0] ?? null,
    identities: await q(db, 'SELECT provider, email, created_at AS "createdAt" FROM user_identities WHERE user_id = $1', [userId]),
    sessions: await q(db, 'SELECT client, created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM sessions WHERE user_id = $1 ORDER BY created_at', [userId]),
    teams: await q(
      db,
      `SELECT t.name AS team, m.is_admin AS admin, m.is_scheduled AS scheduled, m.color, m.joined_at AS "joinedAt"
       FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 ORDER BY lower(t.name)`,
      [userId],
    ),
    absences: await q(
      db,
      `SELECT a.kind, a.start_date::text AS "from", a.end_date::text AS "to", a.status, a.note, a.created_at AS "createdAt",
         coalesce((SELECT json_agg(json_build_object('team', t.name, 'status', p.status, 'decidedAt', p.decided_at))
                   FROM absence_approvals p JOIN teams t ON t.id = p.team_id WHERE p.absence_id = a.id), '[]') AS approvals
       FROM absences a WHERE a.user_id = $1 ORDER BY a.start_date`,
      [userId],
    ),
    swaps: await q(
      db,
      `SELECT CASE WHEN s.from_user_id = $1 THEN 'sent' ELSE 'received' END AS direction, t.name AS team,
         (SELECT display_name FROM users WHERE id = CASE WHEN s.from_user_id = $1 THEN s.to_user_id ELSE s.from_user_id END) AS "otherPerson",
         s.status, s.message, s.created_at AS "createdAt", s.answered_at AS "answeredAt",
         coalesce((SELECT json_agg(json_build_object('shift', sh.name, 'date', i.date, 'direction', i.direction) ORDER BY i.date)
                   FROM swap_items i JOIN shifts sh ON sh.id = i.shift_id WHERE i.swap_request_id = s.id), '[]') AS items
       FROM swap_requests s JOIN teams t ON t.id = s.team_id WHERE s.from_user_id = $1 OR s.to_user_id = $1 ORDER BY s.created_at`,
      [userId],
    ),
    taskCompletions: await q(
      db,
      `SELECT k.name AS task, c.date::text AS date, c.created_at AS "createdAt" FROM task_completions c JOIN tasks k ON k.id = c.task_id
       WHERE c.user_id = $1 ORDER BY c.date`,
      [userId],
    ),
    notificationSettings: (await q(db, 'SELECT channels, upcoming_lead_minutes AS "upcomingLeadMinutes" FROM notification_prefs WHERE user_id = $1', [userId]))[0] ?? null,
    notifications: await q(db, 'SELECT event, data, created_at AS "createdAt", read_at AS "readAt" FROM notifications WHERE user_id = $1 ORDER BY created_at', [userId]),
    changesByMe: await q(
      db,
      'SELECT action, entity, entity_id AS "entityId", data, created_at AS "createdAt" FROM audit_log WHERE actor_id = $1 ORDER BY created_at',
      [userId],
    ),
  }
}

export async function privacyRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps
  app.get('/v1/me/export', async (request, reply) => {
    const actor = await app.actor(request)
    const data = await exportUserData(db, actor.userId)
    return reply.header('content-disposition', `attachment; filename="shifts-export-${data.exportedAt.slice(0, 10)}.json"`).send(data)
  })
}
