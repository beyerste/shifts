import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.ts'
import { audit } from '../audit.ts'
import { teamAccess, type Actor, type TeamRow } from '../access.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { today } from '../plan/dates.ts'
import { createPlanner, type Entry } from '../plan/engine.ts'
import { loadTeamRules, teamRegion } from '../plan/load.ts'
import { notify } from '../notify/notify.ts'

type Item = { shiftId: string; date: string; direction: 'give' | 'take' }
type SwapRow = {
  id: string
  team_id: string
  team_name: string
  from_user_id: string
  from_name: string
  to_user_id: string
  to_name: string
  status: 'open' | 'accepted' | 'declined' | 'withdrawn' | 'expired'
  message: string | null
  created_at: Date
  answered_at: Date | null
}

const SELECT = `SELECT r.id, r.team_id, t.name AS team_name, r.from_user_id, f.display_name AS from_name, r.to_user_id, x.display_name AS to_name,
    r.status, r.message, r.created_at, r.answered_at
  FROM swap_requests r JOIN teams t ON t.id = r.team_id JOIN users f ON f.id = r.from_user_id JOIN users x ON x.id = r.to_user_id`

/** Höchstens so viele Einsätze in einer Anfrage (z. B. eine Woche Früh- und Spätdienst) */
const MAX_ITEMS = 14

async function loadItems(db: Db, ids: string[]) {
  const map = new Map<string, (Item & { shiftName: string; start?: string; end?: string })[]>()
  if (!ids.length) return map
  const { rows } = await db.query<{ swap_request_id: string; shift_id: string; date: string; direction: Item['direction']; name: string }>(
    `SELECT i.swap_request_id, i.shift_id, i.date::text, i.direction, s.name FROM swap_items i JOIN shifts s ON s.id = i.shift_id
     WHERE i.swap_request_id = ANY ($1::uuid[]) ORDER BY i.date, s.start_time`,
    [ids],
  )
  for (const r of rows) map.set(r.swap_request_id, [...(map.get(r.swap_request_id) ?? []), { shiftId: r.shift_id, date: r.date, direction: r.direction, shiftName: r.name }])
  return map
}

function toSwap(r: SwapRow, items: (Item & { shiftName: string })[] = []) {
  return {
    id: r.id,
    teamId: r.team_id,
    teamName: r.team_name,
    from: { userId: r.from_user_id, displayName: r.from_name },
    to: { userId: r.to_user_id, displayName: r.to_name },
    status: r.status,
    message: r.message,
    createdAt: r.created_at.toISOString(),
    answeredAt: r.answered_at?.toISOString() ?? null,
    items,
  }
}

/** Offene Anfragen, deren erster Einsatz vorbei ist, verfallen */
async function expire(db: Db) {
  await db.query(
    `UPDATE swap_requests r SET status = 'expired', answered_at = now()
     FROM teams t JOIN organizations o ON o.id = t.organization_id
     WHERE r.team_id = t.id AND r.status = 'open'
       AND (SELECT min(i.date) FROM swap_items i WHERE i.swap_request_id = r.id) < (now() AT TIME ZONE o.timezone)::date`,
  )
}

async function list(db: Db, where: string, params: unknown[]) {
  await expire(db)
  const { rows } = await db.query<SwapRow>(`${SELECT} WHERE ${where} ORDER BY (r.status = 'open') DESC, r.created_at DESC LIMIT 100`, params)
  const items = await loadItems(db, rows.map((r) => r.id))
  return rows.map((r) => toSwap(r, items.get(r.id)))
}

/**
 * Prüft gegen den aktuellen Plan: Abgegebene Einsätze gehören der anfragenden Person, übernommene der
 * anderen; beide sind an den Tagen der Einsätze, die sie bekommen, anwesend; nichts liegt in der Vergangenheit.
 */
async function check(db: Db, team: TeamRow, fromUser: string, toUser: string, items: Item[]): Promise<Entry[]> {
  const dates = items.map((i) => i.date).sort()
  const { timezone } = await teamRegion(db, team)
  if (dates[0]! < today(timezone)) throw problems.invalidInput('Vergangene Einsätze lassen sich nicht tauschen.')
  const rules = await loadTeamRules(db, team, dates[0]!, dates.at(-1)!)
  const plan = createPlanner(rules).plan(dates[0]!, dates.at(-1)!)
  const absent = (userId: string, date: string) => rules.absences?.some((a) => a.userId === userId && a.from <= date && a.to >= date)
  return items.map((item) => {
    const entry = plan.entries.find((e) => e.shiftId === item.shiftId && e.date === item.date)
    const owner = item.direction === 'give' ? fromUser : toUser
    const receiver = item.direction === 'give' ? toUser : fromUser
    if (!entry || entry.userId !== owner) throw problems.conflict('Der Einsatz gehört nicht (mehr) der Person, die ihn abgeben soll.')
    if (absent(receiver, item.date)) throw problems.conflict('Die Person, die den Einsatz bekommen soll, ist an diesem Tag abwesend.')
    return entry
  })
}

function parseItems(input: v.Obj): Item[] {
  const read = (key: 'give' | 'take') => {
    const value = input[key] ?? []
    if (!Array.isArray(value)) throw problems.invalidInput(`Feld "${key}" muss eine Liste sein.`)
    return value.map((x) => {
      const o = v.body(x)
      return { shiftId: v.uuid(o, 'shiftId')!, date: v.date(o, 'date')!, direction: key }
    })
  }
  const items = [...read('give'), ...read('take')]
  if (!items.some((i) => i.direction === 'give')) throw problems.invalidInput('Mindestens ein Einsatz muss abgegeben werden.')
  if (items.length > MAX_ITEMS) throw problems.invalidInput(`Höchstens ${MAX_ITEMS} Einsätze auf einmal.`)
  if (new Set(items.map((i) => `${i.shiftId}|${i.date}`)).size !== items.length) throw problems.invalidInput('Jeder Einsatz darf nur einmal vorkommen.')
  return items
}

const summary = (items: (Item & { shiftName: string })[]) => {
  const give = items.filter((i) => i.direction === 'give')
  return { shift: give[0]?.shiftName, date: give[0]?.date, count: items.length }
}

async function loadOne(db: Db, actor: Actor, id: string) {
  await expire(db)
  const row = (await db.query<SwapRow & { organization_id: string }>(`${SELECT.replace('SELECT r.id', 'SELECT t.organization_id, r.id')} WHERE r.id = $1`, [id])).rows[0]
  if (!row || row.organization_id !== actor.organizationId) throw problems.notFound()
  const items = (await loadItems(db, [id])).get(id) ?? []
  return { row, items }
}

export async function swapRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  /** Eigene Anfragen (gestellt und erhalten) über alle Teams */
  app.get('/v1/me/swaps', async (request) => {
    const actor = await app.actor(request)
    return list(db, 'r.from_user_id = $1 OR r.to_user_id = $1', [actor.userId])
  })

  /** Verlauf im Team: Admins sehen alle, Mitglieder ihre eigenen */
  app.get<{ Params: { id: string } }>('/v1/teams/:id/swaps', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    return access.admin
      ? list(db, 'r.team_id = $1', [access.team.id])
      : list(db, 'r.team_id = $1 AND (r.from_user_id = $2 OR r.to_user_id = $2)', [access.team.id, actor.userId])
  })

  /** Wen man für einen Einsatz fragen kann: Mitglieder, die an dem Tag anwesend sind (ohne Platzhalter) */
  app.get<{ Params: { id: string }; Querystring: { date?: string } }>('/v1/teams/:id/swap-candidates', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    const date = v.dateParam(request.query.date, 'date')
    const rules = await loadTeamRules(db, access.team, date, date)
    const { rows } = await db.query<{ user_id: string; display_name: string }>(
      `SELECT m.user_id, u.display_name FROM team_members m JOIN users u ON u.id = m.user_id
       WHERE m.team_id = $1 AND m.is_scheduled AND NOT u.is_placeholder AND m.user_id <> $2 ORDER BY lower(u.display_name)`,
      [access.team.id, actor.userId],
    )
    return rows
      .filter((r) => !rules.absences?.some((a) => a.userId === r.user_id && a.from <= date && a.to >= date))
      .map((r) => ({ userId: r.user_id, displayName: r.display_name }))
  })

  /** Tausch oder Übernahme anfragen */
  app.post<{ Params: { id: string } }>('/v1/teams/:id/swaps', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id))
    if (!access.member) throw problems.forbidden()
    const input = v.body(request.body)
    const toUserId = v.uuid(input, 'toUserId')!
    if (toUserId === actor.userId) throw problems.invalidInput('Mit sich selbst tauschen geht nicht.')
    const target = (await db.query<{ is_placeholder: boolean }>(
      'SELECT u.is_placeholder FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND m.user_id = $2',
      [access.team.id, toUserId],
    )).rows[0]
    if (!target || target.is_placeholder) throw problems.invalidInput('Die Person ist nicht im Team.')
    const message = v.string(input, 'message', { optional: true, max: 500 })?.trim() || null
    const items = parseItems(input)
    await check(db, access.team, actor.userId, toUserId, items)
    // Ein Einsatz steckt höchstens in einer offenen Anfrage
    const busy = await db.query(
      `SELECT 1 FROM swap_items i JOIN swap_requests r ON r.id = i.swap_request_id
       WHERE r.status = 'open' AND (i.shift_id, i.date) IN (SELECT * FROM unnest($1::uuid[], $2::date[]))`,
      [items.map((i) => i.shiftId), items.map((i) => i.date)],
    )
    if (busy.rowCount) throw problems.conflict('Für einen dieser Einsätze gibt es schon eine offene Anfrage.')
    const { rows } = await db.query<{ id: string }>(
      'INSERT INTO swap_requests (team_id, from_user_id, to_user_id, message) VALUES ($1, $2, $3, $4) RETURNING id',
      [access.team.id, actor.userId, toUserId, message],
    )
    const id = rows[0]!.id
    await db.query(
      'INSERT INTO swap_items (swap_request_id, shift_id, date, direction) SELECT $1, * FROM unnest($2::uuid[], $3::date[], $4::text[])',
      [id, items.map((i) => i.shiftId), items.map((i) => i.date), items.map((i) => i.direction)],
    )
    const { row, items: saved } = await loadOne(db, actor, id)
    await notify(db, {
      userIds: [toUserId],
      event: 'swap_request',
      data: { team: access.team.name, teamId: access.team.id, person: row.from_name, ...summary(saved), link: '/' },
    })
    return reply.code(201).send(toSwap(row, saved))
  })

  /** Annehmen: Plan wird sofort angepasst */
  app.post<{ Params: { id: string } }>('/v1/swaps/:id/accept', async (request) => {
    const actor = await app.actor(request)
    const { row, items } = await loadOne(db, actor, v.idParam(request.params.id))
    if (row.to_user_id !== actor.userId) throw problems.forbidden()
    if (row.status !== 'open') throw problems.conflict('Diese Anfrage ist nicht mehr offen.')
    const team = (await db.query<TeamRow>('SELECT * FROM teams WHERE id = $1', [row.team_id])).rows[0]!
    await check(db, team, row.from_user_id, row.to_user_id, items)
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      const updated = await client.query(`UPDATE swap_requests SET status = 'accepted', answered_at = now() WHERE id = $1 AND status = 'open'`, [row.id])
      if (!updated.rowCount) throw problems.conflict('Diese Anfrage ist nicht mehr offen.')
      for (const item of items) {
        await client.query(
          `INSERT INTO plan_overrides (team_id, shift_id, date, reason, user_id, created_by) VALUES ($1, $2, $3, 'swap', $4, $5)
           ON CONFLICT (shift_id, date, reason) DO UPDATE SET user_id = EXCLUDED.user_id, created_by = EXCLUDED.created_by, created_at = now()`,
          [row.team_id, item.shiftId, item.date, item.direction === 'give' ? row.to_user_id : row.from_user_id, actor.userId],
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await audit(db, { organizationId: team.organization_id, actorId: actor.userId, action: 'accept', entity: 'swap', entityId: row.id })
    await notify(db, {
      userIds: [row.from_user_id],
      event: 'swap_answer',
      data: { team: row.team_name, teamId: row.team_id, person: row.to_name, ...summary(items), accepted: true, link: '/' },
    })
    return toSwap((await loadOne(db, actor, row.id)).row, items)
  })

  /** Ablehnen (angefragte Person) oder zurückziehen (anfragende Person) */
  for (const action of ['decline', 'withdraw'] as const) {
    app.post<{ Params: { id: string } }>(`/v1/swaps/:id/${action}`, async (request) => {
      const actor = await app.actor(request)
      const { row, items } = await loadOne(db, actor, v.idParam(request.params.id))
      if ((action === 'decline' ? row.to_user_id : row.from_user_id) !== actor.userId) throw problems.forbidden()
      if (row.status !== 'open') throw problems.conflict('Diese Anfrage ist nicht mehr offen.')
      await db.query(`UPDATE swap_requests SET status = $2, answered_at = now() WHERE id = $1 AND status = 'open'`, [row.id, action === 'decline' ? 'declined' : 'withdrawn'])
      if (action === 'decline') {
        await notify(db, {
          userIds: [row.from_user_id],
          event: 'swap_answer',
          data: { team: row.team_name, teamId: row.team_id, person: row.to_name, ...summary(items), accepted: false, link: '/' },
        })
      }
      return toSwap((await loadOne(db, actor, row.id)).row, items)
    })
  }
}
