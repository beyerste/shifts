import type { Db } from '../db.ts'
import type { Mailer } from '../mail.ts'
import type { Locale } from '../validate.ts'
import type { TeamRow } from '../access.ts'
import { addDays, today } from '../plan/dates.ts'
import { createPlanner } from '../plan/engine.ts'
import { loadTeamRules } from '../plan/load.ts'
import { EVENTS, renderNotification, type NotificationData, type NotificationEvent } from './texts.ts'

export type Channel = 'email' | 'off'
export type Prefs = { channels: Record<NotificationEvent, Channel>; upcomingLeadMinutes: number | null }

/** Standard: alles per E-Mail außer der Erinnerung an kommende Schichten (die ist aus, bis man einen Vorlauf wählt) */
export function withDefaults(row?: { channels: Partial<Record<string, Channel>>; upcoming_lead_minutes: number | null }): Prefs {
  const channels = Object.fromEntries(EVENTS.map((e) => [e, row?.channels[e] === 'off' ? 'off' : 'email'])) as Record<NotificationEvent, Channel>
  return { channels, upcomingLeadMinutes: row?.upcoming_lead_minutes ?? null }
}

export async function loadPrefs(db: Db, userId: string): Promise<Prefs> {
  const row = (await db.query<{ channels: Record<string, Channel>; upcoming_lead_minutes: number | null }>(
    'SELECT channels, upcoming_lead_minutes FROM notification_prefs WHERE user_id = $1',
    [userId],
  )).rows[0]
  return withDefaults(row)
}

/**
 * Nachricht an Personen anlegen. Platzhalter bekommen nichts; wer den Anlass auf „aus“ gestellt hat,
 * sieht die Nachricht nur in der App. Gleicher dedupeKey für dieselbe Person = nur einmal.
 */
export async function notify(
  db: Db,
  input: { userIds: Iterable<string>; event: NotificationEvent; data: NotificationData; dedupeKey?: string; exceptUserId?: string },
): Promise<number> {
  const ids = [...new Set(input.userIds)].filter((id) => id !== input.exceptUserId)
  if (!ids.length) return 0
  const { rowCount } = await db.query(
    `INSERT INTO notifications (user_id, event, data, dedupe_key, email_status)
     SELECT u.id, $2, $3, $4,
       CASE WHEN u.email IS NOT NULL AND coalesce(p.channels ->> $2, 'email') = 'email' THEN 'pending' ELSE 'none' END
     FROM users u LEFT JOIN notification_prefs p ON p.user_id = u.id
     WHERE u.id = ANY ($1::uuid[]) AND NOT u.is_placeholder
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    [ids, input.event, JSON.stringify(input.data), input.dedupeKey ?? null],
  )
  return rowCount ?? 0
}

/** Team-Admins eines Teams (für Krankmeldung, Urlaubsantrag, unbesetzte Schicht) */
export async function teamAdmins(db: Db, teamId: string): Promise<string[]> {
  const { rows } = await db.query<{ user_id: string }>('SELECT user_id FROM team_members WHERE team_id = $1 AND is_admin', [teamId])
  return rows.map((r) => r.user_id)
}

type Row = { id: string; event: string; data: NotificationData; email: string; locale: Locale; email_attempts: number }

/** Wartende E-Mails verschicken; mehrere Server teilen sich die Arbeit, ohne doppelt zu senden */
export async function processEmailQueue(db: Db, mailer: Mailer, publicUrl: string, limit = 20): Promise<number> {
  const client = await db.connect()
  let sent = 0
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<Row>(
      `SELECT n.id, n.event, n.data, u.email, coalesce(u.locale, o.locale, 'de') AS locale, n.email_attempts
       FROM notifications n JOIN users u ON u.id = n.user_id LEFT JOIN organizations o ON o.id = u.organization_id
       WHERE n.email_status = 'pending' AND n.email_next_at <= now()
       ORDER BY n.email_next_at LIMIT $1 FOR UPDATE OF n SKIP LOCKED`,
      [limit],
    )
    for (const row of rows) {
      const { title, text } = renderNotification(row.event, row.data, row.locale)
      const link = `${publicUrl}${row.data.link ?? '/'}`
      const footer = row.locale === 'en' ? `\n\n${link}\n\nYou can change which emails you get under "Account".` : `\n\n${link}\n\nWelche E-Mails du bekommst, stellst du unter „Konto“ ein.`
      try {
        await mailer({ to: row.email, subject: title, text: `${text}${footer}` })
        await client.query(`UPDATE notifications SET email_status = 'sent', email_error = NULL WHERE id = $1`, [row.id])
        sent++
      } catch (error) {
        // Später noch einmal versuchen (1, 2, 4, 8 Minuten), danach aufgeben
        const attempts = row.email_attempts + 1
        await client.query(
          `UPDATE notifications SET email_attempts = $2, email_error = $3,
             email_status = CASE WHEN $2 >= 5 THEN 'failed' ELSE 'pending' END,
             email_next_at = now() + make_interval(mins => power(2, $2 - 1)::int) WHERE id = $1`,
          [row.id, attempts, String((error as Error).message ?? error).slice(0, 500)],
        )
      }
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return sent
}

/** Erinnerungen an kommende Schichten für alle, die einen Vorlauf eingestellt haben */
export async function scheduleUpcoming(db: Db, now: Date = new Date()): Promise<number> {
  const { rows } = await db.query<TeamRow & { tz: string; user_ids: string[]; leads: number[] }>(
    `SELECT t.*, o.timezone AS tz, array_agg(p.user_id) AS user_ids, array_agg(p.upcoming_lead_minutes) AS leads
     FROM notification_prefs p
     JOIN team_members m ON m.user_id = p.user_id
     JOIN teams t ON t.id = m.team_id JOIN organizations o ON o.id = t.organization_id
     WHERE p.upcoming_lead_minutes IS NOT NULL AND o.blocked_at IS NULL
     GROUP BY t.id, o.timezone`,
  )
  let created = 0
  for (const team of rows) {
    const lead = new Map(team.user_ids.map((id, i) => [id, team.leads[i]!]))
    const from = today(team.tz, now)
    const to = addDays(from, 2)
    const rules = await loadTeamRules(db, team, from, to)
    const plan = createPlanner(rules).plan(from, to)
    const shifts = new Map(rules.shifts.map((s) => [s.id, s]))
    for (const e of plan.entries) {
      const minutes = e.userId ? lead.get(e.userId) : undefined
      if (!e.userId || minutes === undefined) continue
      const start = Date.parse(e.start)
      if (start <= now.getTime() || start - minutes * 60_000 > now.getTime()) continue
      created += await notify(db, {
        userIds: [e.userId],
        event: 'upcoming_shift',
        data: { team: team.name, teamId: team.id, shift: shifts.get(e.shiftId)?.name, date: e.date, time: `${e.start.slice(11, 16)}–${e.end.slice(11, 16)}`, link: '/' },
        dedupeKey: `upcoming:${e.shiftId}:${e.date}`,
      })
    }
  }
  return created
}

/** Admins erfahren von wichtigen Schichten der nächsten 7 Tage, die niemand hat (pro Einsatz einmal) */
export async function scheduleUnstaffed(db: Db, now: Date = new Date()): Promise<number> {
  const { rows } = await db.query<TeamRow & { tz: string }>(
    `SELECT t.*, o.timezone AS tz FROM teams t JOIN organizations o ON o.id = t.organization_id
     WHERE o.blocked_at IS NULL AND EXISTS (SELECT 1 FROM shifts s WHERE s.team_id = t.id AND s.is_critical)
       AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.is_admin)`,
  )
  let created = 0
  for (const team of rows) {
    const from = today(team.tz, now)
    const to = addDays(from, 6)
    const rules = await loadTeamRules(db, team, from, to)
    const shifts = new Map(rules.shifts.map((s) => [s.id, s]))
    const admins = await teamAdmins(db, team.id)
    for (const e of createPlanner(rules).plan(from, to).entries) {
      if (!e.critical || e.status === 'assigned' || Date.parse(e.end) <= now.getTime()) continue
      created += await notify(db, {
        userIds: admins,
        event: 'unstaffed_critical',
        data: { team: team.name, teamId: team.id, shift: shifts.get(e.shiftId)?.name, date: e.date, link: `/teams/${team.id}` },
        dedupeKey: `unstaffed:${e.shiftId}:${e.date}`,
      })
    }
  }
  return created
}

/** Läuft im API-Server: alle 30 Sekunden Erinnerungen anlegen und E-Mails verschicken */
export function startNotificationWorker(db: Db, mailer: Mailer, publicUrl: string, log: (msg: string) => void, intervalMs = 30_000): () => void {
  let running = false
  let lastUnstaffed = 0
  const tick = async () => {
    if (running) return
    running = true
    try {
      await scheduleUpcoming(db)
      // Unbesetzte wichtige Schichten nur alle 10 Minuten prüfen
      if (Date.now() - lastUnstaffed > 600_000) {
        lastUnstaffed = Date.now()
        await scheduleUnstaffed(db)
      }
      while ((await processEmailQueue(db, mailer, publicUrl)) > 0);
    } catch (error) {
      log(`Benachrichtigungen: ${(error as Error).message}`)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), intervalMs)
  void tick()
  return () => clearInterval(timer)
}
