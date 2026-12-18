import type { FastifyInstance } from 'fastify'
import { teamAccess, type TeamRow } from '../access.ts'
import { mailLocale } from '../accounts.ts'
import type { Db } from '../db.ts'
import { problems } from '../problem.ts'
import * as v from '../validate.ts'
import { dayNumber } from '../plan/dates.ts'
import { createPlanner } from '../plan/engine.ts'
import { loadTeamRules, teamRegion } from '../plan/load.ts'
import { memberColor } from '../teams/colors.ts'
import { teamTasks } from '../tasks/routes.ts'
import { buildReport, type Report } from './report.ts'
import { toCsv } from './csv.ts'
import { toXlsx } from './xlsx.ts'
import { toPdf } from './pdf.ts'
import { formatDate, labels, reportTables, VIEWS, type View } from './tables.ts'

/** Höchstens etwas mehr als ein Jahr auf einmal (wie beim Plan) */
const MAX_DAYS = 400
export const FORMATS = ['csv', 'xlsx', 'pdf', 'json'] as const

type Query = { from?: string; to?: string; shiftId?: string; userId?: string; format?: string; view?: string; locale?: string }

/** Auswertung eines Teams aus dem berechneten Plan, mit Abwesenheiten und Aufgaben */
export async function teamReport(db: Db, team: TeamRow, from: string, to: string, filter: { shiftId?: string; userId?: string } = {}): Promise<Report> {
  const rules = await loadTeamRules(db, team, from, to)
  const planner = createPlanner(rules)
  const plan = planner.plan(from, to)
  const members = (
    await db.query<{ user_id: string }>('SELECT user_id FROM team_members WHERE team_id = $1 AND is_scheduled', [team.id])
  ).rows.map((r) => r.user_id)
  const tasks = await teamTasks(db, team, from, to)
  const ids = new Set<string>(members)
  for (const e of plan.entries) for (const id of [e.userId, e.plannedUserId]) if (id) ids.add(id)
  for (const t of tasks) if (t.userId) ids.add(t.userId)
  const people = (
    await db.query<{ id: string; display_name: string; color: string | null; is_placeholder: boolean }>(
      `SELECT u.id, u.display_name, m.color, u.is_placeholder FROM users u LEFT JOIN team_members m ON m.user_id = u.id AND m.team_id = $2
       WHERE u.id = ANY ($1::uuid[])`,
      [[...ids], team.id],
    )
  ).rows.map((r) => ({ id: r.id, displayName: r.display_name, color: memberColor(r.id, r.color), placeholder: r.is_placeholder }))
  const shifts = [...rules.shifts]
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name, 'de'))
    .map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind, critical: s.critical }))
  return buildReport({
    from,
    to,
    entries: plan.entries,
    holidays: plan.holidays,
    shifts,
    people,
    members,
    absences: rules.absences ?? [],
    tasks: tasks.map((t) => ({ date: t.date, userId: t.userId, done: t.done })),
    workdays: team.workdays,
    holidayOn: planner.holidayOn,
    ...filter,
  })
}

/** Dateiname ohne Sonderzeichen: auswertung-frueh-2026-12-01-2026-12-31.csv */
function fileName(parts: string[], ext: string): string {
  const slug = parts
    .join('-')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return `${slug}.${ext}`
}

export async function reportRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.deps

  const parse = (query: Query) => {
    const from = v.dateParam(query.from, 'from')
    const to = v.dateParam(query.to, 'to')
    if (to < from) throw problems.invalidInput('"to" liegt vor "from".')
    if (dayNumber(to) - dayNumber(from) >= MAX_DAYS) throw problems.invalidInput(`Höchstens ${MAX_DAYS} Tage auf einmal.`)
    const filter: { shiftId?: string; userId?: string } = {}
    if (query.shiftId) filter.shiftId = v.idParam(query.shiftId)
    if (query.userId) filter.userId = v.idParam(query.userId)
    return { from, to, filter }
  }

  /** Auswertung nach Schichten, Personen und Einsätzen (nur Team-Admins und Firmen-Admins) */
  app.get<{ Params: { id: string }; Querystring: Query }>('/v1/teams/:id/report', async (request) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const { from, to, filter } = parse(request.query)
    return teamReport(db, access.team, from, to, filter)
  })

  /** Export als Datei: CSV (eine Ansicht), Excel (alle Ansichten als Blätter), PDF (gewählte oder alle Ansichten), JSON */
  app.get<{ Params: { id: string }; Querystring: Query }>('/v1/teams/:id/report/export', async (request, reply) => {
    const actor = await app.actor(request)
    const access = await teamAccess(db, actor, v.idParam(request.params.id), 'admin')
    const { from, to, filter } = parse(request.query)
    const format = v.oneOf(request.query, 'format', FORMATS) ?? 'xlsx'
    const view = v.oneOf(request.query, 'view', VIEWS) as View | undefined
    const locale = v.oneOf(request.query, 'locale', v.LOCALES) ?? (await mailLocale(db, actor.userId))
    if (format === 'csv' && !view) throw problems.invalidInput('Für CSV bitte eine Ansicht wählen ("view").')
    const team = access.team
    const report = await teamReport(db, team, from, to, filter)
    const l = labels(locale)

    const shiftName = filter.shiftId ? report.shifts.find((s) => s.shiftId === filter.shiftId)?.name : undefined
    const personName = filter.userId ? report.people.find((p) => p.userId === filter.userId)?.displayName : undefined
    const base = locale === 'de' ? 'auswertung' : 'report'
    const name = (ext: string) => fileName([base, team.name, ...(shiftName ? [shiftName] : []), ...(personName ? [personName] : []), ...(view ? [l[view]] : []), from, to], ext)
    const period = `${formatDate(from, locale)} – ${formatDate(to, locale)}`
    const title = `${locale === 'de' ? 'Auswertung' : 'Report'} ${team.name}`
    const attach = (type: string, file: string, data: string | Buffer) =>
      reply.header('Content-Type', type).header('Content-Disposition', `attachment; filename="${file}"`).header('Cache-Control', 'no-store').send(data)

    if (format === 'json') return attach('application/json; charset=utf-8', name('json'), JSON.stringify({ team: { id: team.id, name: team.name }, ...report }, null, 2))
    if (format === 'csv') return attach('text/csv; charset=utf-8', name('csv'), toCsv(reportTables(report, locale, [view!])[0]!, locale))
    if (format === 'xlsx') {
      return attach('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name('xlsx'), toXlsx(reportTables(report, locale, view ? [view] : VIEWS), `${title} ${period}`))
    }
    const filterLine = [shiftName ? `${l.shift}: ${shiftName}` : '', personName ? `${l.person}: ${personName}` : ''].filter(Boolean).join(' · ')
    const hours = (report.totals.workMinutes / 60).toFixed(2)
    const summary =
      locale === 'de'
        ? `${report.totals.entries} Einsätze, davon ${report.totals.staffed} besetzt · ${hours.replace('.', ',')} Stunden · ${report.totals.vacationDays} Urlaubstage · ${report.totals.sickDays} Krankheitstage`
        : `${report.totals.entries} assignments, ${report.totals.staffed} staffed · ${hours} hours · ${report.totals.vacationDays} vacation days · ${report.totals.sickDays} sick days`
    const created = new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: (await teamRegion(db, team)).timezone }).format(new Date())
    return attach(
      'application/pdf',
      name('pdf'),
      toPdf({
        title,
        subtitle: [period + (filterLine ? ` · ${filterLine}` : ''), summary],
        tables: reportTables(report, locale, view ? [view] : VIEWS),
        footer: `Shifts · ${locale === 'de' ? 'erstellt' : 'created'} ${created}`,
        locale,
      }),
    )
  })
}
