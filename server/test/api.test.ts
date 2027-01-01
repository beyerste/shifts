// Ende-zu-Ende-Tests der API gegen eine echte PostgreSQL-Datenbank.
// Laufen nur mit SHIFTS_TEST_DATABASE_URL, z. B.:
//   SHIFTS_TEST_DATABASE_URL=postgres://shifts:shifts@localhost/shifts_test npm test
// Die Datenbank wird dabei geleert; ihr Name muss deshalb "test" enthalten.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import pg from 'pg'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { migrate } from '../src/db.ts'
import type { Mail } from '../src/mail.ts'
import { hashPassword } from '../src/auth/passwords.ts'
import type { MicrosoftIdentity } from '../src/auth/microsoft.ts'
import { processEmailQueue, scheduleUnstaffed, scheduleUpcoming } from '../src/notify/notify.ts'
import { applyRetention } from '../src/privacy/routes.ts'
import { createUpdates } from '../src/updates/updates.ts'

const url = process.env.SHIFTS_TEST_DATABASE_URL
const PASSWORD = 'Schichtplan-123'
// 1×1 PNG
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex')

describe('API', { skip: url ? false : 'SHIFTS_TEST_DATABASE_URL nicht gesetzt' }, () => {
  let db: pg.Pool
  let app: FastifyInstance
  const mails: Mail[] = []
  const msIdentities = new Map<string, MicrosoftIdentity>()
  let ip = 0
  const updateDir = mkdtempSync(join(tmpdir(), 'shifts-update-'))
  const unitFile = join(updateDir, 'shifts-update.path')

  before(async () => {
    assert.match(new URL(url!).pathname, /test/, 'Testdatenbank muss "test" im Namen haben')
    db = new pg.Pool({ connectionString: url })
    mkdirSync(join(updateDir, '.git'))
    writeFileSync(join(updateDir, '.git', 'HEAD'), 'a'.repeat(40))
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
    await migrate(db)
    const config = loadConfig({ SHIFTS_JWT_SECRET: 't'.repeat(64), SHIFTS_PUBLIC_URL: 'https://shifts.test' })
    app = buildApp({
      config,
      db,
      mailer: async (mail) => void mails.push(mail),
      updates: createUpdates({
        ...config.updates,
        dataDir: updateDir,
        root: updateDir,
        logFile: join(updateDir, 'update.log'),
        unitFile,
        fetchJson: async (url) => {
          if (url.endsWith('/releases/latest')) return { tag_name: 'v1.0.0' }
          if (url.includes('...v1.0.0?')) return { status: 'behind', total_commits: 0, commits: [] }
          const message = 'Kalender pro Firma und Team (#68)'
          return { status: 'ahead', total_commits: 1, commits: [{ sha: 'b'.repeat(40), parents: [{ sha: 'a'.repeat(40) }], commit: { message, committer: { date: '2026-12-14T10:00:00Z' } } }] }
        },
      }),
      microsoft: {
        authorizeUrl: ({ state }) => `https://login.test/authorize?state=${state}`,
        exchange: async (code) => msIdentities.get(code),
      },
    })
  })
  after(async () => {
    await app.close()
    await db.end()
    rmSync(updateDir, { recursive: true })
  })
  beforeEach(async () => {
    await db.query('TRUNCATE organizations, users CASCADE')
    mails.length = 0
    ip += 1
  })

  const request = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, payload?: unknown, token?: string, headers: Record<string, string> = {}) =>
    app.inject({
      method,
      url: path,
      ...(payload === undefined ? {} : { payload: payload as string }),
      remoteAddress: `10.0.${Math.floor(ip / 250)}.${ip % 250}`,
      headers: { 'x-shifts-client': 'test/1.0', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    })
  const json = (res: LightMyRequestResponse) => res.json() as Record<string, any>
  const ok = (res: LightMyRequestResponse, status = 200) => {
    assert.equal(res.statusCode, status, res.body)
    return res.body ? json(res) : {}
  }
  const waitForMail = async (count = 1) => {
    for (let i = 0; i < 100 && mails.length < count; i++) await new Promise((r) => setTimeout(r, 10))
    return mails[count - 1]!
  }
  const linkToken = (mail: Mail, path: string) => new RegExp(`https://shifts\\.test/${path}/([\\w-]+)`).exec(mail.text)![1]!

  const systemAdmin = async () => {
    await db.query(`INSERT INTO users (email, display_name, is_system_admin, password_hash) VALUES ('sys@example.de', 'System', true, $1)`, [await hashPassword(PASSWORD)])
    return ok(await request('POST', '/v1/auth/login', { email: 'sys@example.de', password: PASSWORD })).accessToken as string
  }

  /** Firma mit Firmen-Admin Olga anlegen (über Einladung) */
  const company = async (name = 'Muster GmbH', adminEmail = 'olga@muster.de') => {
    const sys = await systemAdmin().catch(async () => ok(await request('POST', '/v1/auth/login', { email: 'sys@example.de', password: PASSWORD })).accessToken as string)
    const org = ok(await request('POST', '/v1/organizations', { name, holidaySubdivision: 'DE-NW' }, sys), 201)
    const before = mails.length
    ok(await request('POST', `/v1/organizations/${org.id}/invitations`, { email: adminEmail, orgAdmin: true }, sys), 201)
    const token = linkToken(await waitForMail(before + 1), 'einladung')
    const session = ok(await request('POST', `/v1/invitations/token/${token}/accept`, { displayName: 'Olga', password: PASSWORD }))
    return { org, sys, admin: session.accessToken as string, adminId: session.user.id as string }
  }

  /** Person per Einladung ins Team holen */
  const joinTeam = async (orgId: string, teamId: string, inviter: string, email: string, name: string, extra: object = {}) => {
    const before = mails.length
    ok(await request('POST', `/v1/organizations/${orgId}/invitations`, { email, teamId, ...extra }, inviter), 201)
    const token = linkToken(await waitForMail(before + 1), 'einladung')
    const session = ok(await request('POST', `/v1/invitations/token/${token}/accept`, { displayName: name, password: PASSWORD, locale: 'de' }))
    return { token: session.accessToken as string, id: session.user.id as string }
  }

  test('System-Admin legt Firma an und lädt den ersten Firmen-Admin ein', async () => {
    const { org, sys, admin } = await company()
    assert.match(mails[0]!.subject, /Einladung zu Muster GmbH/)
    const me = ok(await request('GET', '/v1/me', undefined, admin))
    assert.equal(me.user.orgAdmin, true)
    assert.equal(me.organization.id, org.id)
    assert.equal(me.organization.holidaySubdivision, 'DE-NW')
    // System-Admins sehen die Firmen, aber nicht deren Teams
    assert.equal(ok(await request('GET', '/v1/organizations', undefined, sys)).length, 1)
    assert.equal((await request('GET', `/v1/organizations/${org.id}/teams`, undefined, sys)).statusCode, 404)
    // Firmen-Admins dürfen keine Firmen anlegen
    assert.equal((await request('POST', '/v1/organizations', { name: 'X' }, admin)).statusCode, 403)
  })

  test('Einladungslink gilt nur einmal und verrät die Firma', async () => {
    const sys = await systemAdmin()
    const org = ok(await request('POST', '/v1/organizations', { name: 'Muster GmbH' }, sys), 201)
    ok(await request('POST', `/v1/organizations/${org.id}/invitations`, { email: 'olga@muster.de', orgAdmin: true }, sys), 201)
    const token = linkToken(await waitForMail(), 'einladung')
    const info = ok(await request('GET', `/v1/invitations/token/${token}`))
    assert.equal(info.organization.name, 'Muster GmbH')
    assert.equal(info.email, 'olga@muster.de')
    assert.equal((await request('POST', `/v1/invitations/token/${token}/accept`, { displayName: 'Olga', password: 'kurz' })).statusCode, 400)
    ok(await request('POST', `/v1/invitations/token/${token}/accept`, { displayName: 'Olga', password: PASSWORD }))
    assert.equal((await request('POST', `/v1/invitations/token/${token}/accept`, { displayName: 'Olga', password: PASSWORD })).statusCode, 401)
  })

  test('Offene Einladungen zeigen den Link aus der E-Mail, neuer Link ersetzt den alten', async () => {
    const sys = await systemAdmin()
    const org = ok(await request('POST', '/v1/organizations', { name: 'Muster GmbH' }, sys), 201)
    const created = ok(await request('POST', `/v1/organizations/${org.id}/invitations`, { email: 'olga@muster.de', orgAdmin: true }, sys), 201)
    const token = linkToken(await waitForMail(), 'einladung')
    assert.equal(created.invitation.link, `https://shifts.test/einladung/${token}`)
    const open = ok(await request('GET', `/v1/organizations/${org.id}/invitations`, undefined, sys))[0]
    assert.equal(open.link, `https://shifts.test/einladung/${token}`)
    // Ältere Einladung ohne gespeicherten Link: neuen erzeugen, der alte gilt nicht mehr
    await db.query('UPDATE invitations SET token = NULL')
    assert.equal(ok(await request('GET', `/v1/organizations/${org.id}/invitations`, undefined, sys))[0].link, null)
    const renewed = ok(await request('POST', `/v1/invitations/${open.id}/link`, {}, sys))
    const newToken = /einladung\/([\w-]+)/.exec(renewed.link)![1]!
    assert.notEqual(newToken, token)
    assert.equal((await request('GET', `/v1/invitations/token/${token}`)).statusCode, 401)
    ok(await request('GET', `/v1/invitations/token/${newToken}`))
    ok(await request('POST', `/v1/invitations/token/${newToken}/accept`, { displayName: 'Olga', password: PASSWORD }))
    assert.equal((await db.query('SELECT token FROM invitations')).rows[0].token, null)
  })

  test('Branding: Farben mit Kontrastprüfung, Logo hochladen und öffentlich abrufen', async () => {
    const { org, admin } = await company()
    const low = await request('PATCH', `/v1/organizations/${org.id}`, { colorPrimary: '#ffee00' }, admin)
    assert.equal(low.statusCode, 400)
    assert.equal(json(low).code, 'low_contrast')
    assert.match(json(low).suggestion, /^#[0-9a-f]{6}$/)
    const updated = ok(await request('PATCH', `/v1/organizations/${org.id}`, { colorPrimary: json(low).suggestion, colorAccent: '#1a5e3a', locale: 'en' }, admin))
    assert.equal(updated.colorPrimary, json(low).suggestion)
    assert.equal(updated.locale, 'en')

    assert.equal((await request('PUT', `/v1/organizations/${org.id}/logo/light`, '<svg/>', admin, { 'content-type': 'image/png' })).statusCode, 400)
    ok(await request('PUT', `/v1/organizations/${org.id}/logo/light`, PNG, admin, { 'content-type': 'image/png' }), 204)
    const logo = await request('GET', `/v1/organizations/${org.id}/logo/light`)
    assert.equal(logo.statusCode, 200)
    assert.equal(logo.headers['content-type'], 'image/png')
    assert.deepEqual(ok(await request('GET', `/v1/organizations/${org.id}`, undefined, admin)).logos, ['light'])
  })

  test('Kalender pro Firma und Team: Rechte und Anzeige im Plan', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const other = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Lager' }, admin), 201)
    const tina = await joinTeam(org.id, team.id, admin, 'tina@muster.de', 'Tina', { teamAdmin: true })
    const max = await joinTeam(org.id, team.id, tina.token, 'max@muster.de', 'Max')
    const cal = `/v1/organizations/${org.id}/calendar`
    // Firmeneinträge nur Firmen-Admins, Teameinträge Team-Admins, Mitglieder nichts
    assert.equal((await request('POST', cal, { from: '2027-01-05', title: 'Betriebsversammlung' }, tina.token)).statusCode, 403)
    assert.equal((await request('POST', cal, { teamId: team.id, from: '2027-01-05', title: 'X' }, max.token)).statusCode, 403)
    assert.equal((await request('POST', cal, { teamId: other.id, from: '2027-01-05', title: 'X' }, tina.token)).statusCode, 404)
    assert.equal((await request('POST', cal, { teamId: team.id, from: '2027-01-06', to: '2027-01-05', title: 'X' }, tina.token)).statusCode, 400)
    const firm = ok(await request('POST', cal, { from: '2027-01-05', title: 'Betriebsversammlung', note: '10 Uhr Kantine' }, admin), 201)
    assert.equal(firm.to, '2027-01-05')
    const own = ok(await request('POST', cal, { teamId: team.id, from: '2027-01-06', to: '2027-01-08', title: 'Audit' }, tina.token), 201)
    ok(await request('POST', cal, { teamId: other.id, from: '2027-01-06', title: 'Inventur' }, admin), 201)
    // Der Plan des Teams zeigt Firmen- und Teameinträge, nicht die anderer Teams
    const plan = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-10`, undefined, max.token))
    assert.deepEqual(plan.calendar.map((c: any) => [c.title, c.teamId]), [['Betriebsversammlung', null], ['Audit', team.id]])
    assert.equal(plan.calendar[0].note, '10 Uhr Kantine')
    const mine = ok(await request('GET', '/v1/me/plan?from=2027-01-07&to=2027-01-07', undefined, max.token))
    assert.deepEqual(mine.calendar.map((c: any) => c.title), ['Audit'])
    // Verwaltung: Liste je Ebene, ändern und löschen
    assert.deepEqual(ok(await request('GET', `${cal}?teamId=${team.id}&from=2027-01-01&to=2027-12-31`, undefined, tina.token)).map((c: any) => c.title), ['Audit'])
    assert.deepEqual(ok(await request('GET', `${cal}?from=2027-01-01&to=2027-12-31`, undefined, max.token)).map((c: any) => c.title), ['Betriebsversammlung'])
    assert.equal((await request('PATCH', `/v1/calendar/${firm.id}`, { title: 'X' }, tina.token)).statusCode, 403)
    const changed = ok(await request('PATCH', `/v1/calendar/${own.id}`, { title: 'Audit (extern)', note: '' }, tina.token))
    assert.deepEqual([changed.title, changed.from, changed.to, changed.note], ['Audit (extern)', '2027-01-06', '2027-01-08', null])
    // Zeiten: ohne Anfangszeit ganztägig, Ende nach Anfang, ganztägig löscht die Zeiten
    assert.deepEqual([firm.startTime, firm.endTime], [null, null])
    assert.equal((await request('POST', cal, { teamId: team.id, from: '2027-01-06', title: 'X', endTime: '10:00' }, tina.token)).statusCode, 400)
    assert.equal((await request('POST', cal, { teamId: team.id, from: '2027-01-06', title: 'X', startTime: '10:00', endTime: '09:00' }, tina.token)).statusCode, 400)
    const timed = ok(await request('POST', cal, { teamId: team.id, from: '2027-01-06', title: 'Schulung', startTime: '09:00', endTime: '11:30' }, tina.token), 201)
    assert.deepEqual([timed.startTime, timed.endTime], ['09:00', '11:30'])
    assert.deepEqual([ok(await request('PATCH', `/v1/calendar/${timed.id}`, { endTime: '12:00' }, tina.token)).endTime], ['12:00'])
    const allDay = ok(await request('PATCH', `/v1/calendar/${timed.id}`, { startTime: null }, tina.token))
    assert.deepEqual([allDay.startTime, allDay.endTime], [null, null])
    ok(await request('DELETE', `/v1/calendar/${own.id}`, undefined, tina.token), 204)
    assert.equal((await request('DELETE', `/v1/calendar/${own.id}`, undefined, tina.token)).statusCode, 404)
  })

  test('iCal-Abo: privater Link mit den eigenen Schichten', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const max = await joinTeam(org.id, team.id, admin, 'max@muster.de', 'Max')
    const since = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
    ok(await request('POST', `/v1/teams/${team.id}/shifts`, { name: 'Früh, Pforte', startTime: '06:00', endTime: '14:00', weekdays: 127, validFrom: since, assignment: 'fixed', userId: max.id }, admin), 201)
    assert.deepEqual(ok(await request('GET', '/v1/me/ical', undefined, max.token)), { url: null })
    const { url } = ok(await request('POST', '/v1/me/ical', {}, max.token))
    assert.match(url, /^https:\/\/shifts\.test\/v1\/ical\/[\w-]+\.ics$/)
    assert.deepEqual(ok(await request('GET', '/v1/me/ical', undefined, max.token)), { url })
    const path = new URL(url).pathname
    const res = await request('GET', path)
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'] as string, /^text\/calendar/)
    const body = res.body
    assert.match(body, /^BEGIN:VCALENDAR\r\n/)
    assert.match(body, /SUMMARY:Früh\\, Pforte \(Leitstelle\)\r\n/)
    assert.match(body, /DTSTART:\d{8}T\d{6}Z/)
    // 3 Tage zurück bis 365 Tage voraus, jeden Tag außer an Feiertagen
    assert.ok((body.match(/BEGIN:VEVENT/g) ?? []).length > 340)
    // Erneuern macht den alten Link ungültig, Ausschalten auch den neuen
    const renewed = ok(await request('POST', '/v1/me/ical', {}, max.token)).url
    assert.notEqual(renewed, url)
    assert.equal((await request('GET', path)).statusCode, 404)
    ok(await request('DELETE', '/v1/me/ical', undefined, max.token), 204)
    assert.equal((await request('GET', new URL(renewed).pathname)).statusCode, 404)
  })

  test('Teams, Rollen und Trennung der Firmen', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const tina = await joinTeam(org.id, team.id, admin, 'tina@muster.de', 'Tina', { teamAdmin: true, scheduled: false })
    const max = await joinTeam(org.id, team.id, tina.token, 'max@muster.de', 'Max')

    const meMax = ok(await request('GET', '/v1/me', undefined, max.token))
    assert.deepEqual(meMax.teams.map((t: any) => [t.name, t.admin, t.scheduled]), [['Leitstelle', false, true]])
    const meTina = ok(await request('GET', '/v1/me', undefined, tina.token))
    assert.deepEqual(meTina.teams.map((t: any) => [t.name, t.admin, t.scheduled]), [['Leitstelle', true, false]])

    // Mitglieder sehen keine E-Mail-Adressen, Admins schon
    assert.equal(ok(await request('GET', `/v1/teams/${team.id}/members`, undefined, max.token))[0].email, undefined)
    assert.ok(ok(await request('GET', `/v1/teams/${team.id}/members`, undefined, tina.token))[0].email)
    // Mitglieder dürfen nichts ändern und niemanden einladen
    assert.equal((await request('PATCH', `/v1/teams/${team.id}`, { name: 'X' }, max.token)).statusCode, 403)
    assert.equal((await request('POST', `/v1/organizations/${org.id}/invitations`, { email: 'x@muster.de', teamId: team.id }, max.token)).statusCode, 403)
    // Team-Admin ändert Einstellungen
    const patched = ok(await request('PATCH', `/v1/teams/${team.id}`, { holidayMode: 'per_shift', workdays: 63, weekStart: 6, sickReportPolicy: 'admins' }, tina.token))
    assert.deepEqual([patched.holidayMode, patched.workdays, patched.weekStart, patched.sickReportPolicy], ['per_shift', 63, 6, 'admins'])
    assert.deepEqual(patched.officeHours, [])
    const office = [{ weekday: 4, startTime: '08:00', endTime: '14:00' }, { weekday: 0, startTime: '08:00', endTime: '17:00' }]
    assert.deepEqual(ok(await request('PATCH', `/v1/teams/${team.id}`, { officeHours: office }, tina.token)).officeHours, [office[1], office[0]])
    assert.equal((await request('PATCH', `/v1/teams/${team.id}`, { officeHours: [{ weekday: 1, startTime: '17:00', endTime: '08:00' }] }, tina.token)).statusCode, 400)
    assert.equal((await request('PATCH', `/v1/teams/${team.id}`, { officeHours: [office[0], office[0]] }, tina.token)).statusCode, 400)
    assert.deepEqual(ok(await request('PATCH', `/v1/teams/${team.id}`, { officeHours: [] }, tina.token)).officeHours, [])

    // Zweite Firma sieht nichts von der ersten
    const other = await company('Andere AG', 'paul@andere.de')
    assert.equal((await request('GET', `/v1/teams/${team.id}`, undefined, other.admin)).statusCode, 404)
    assert.equal((await request('GET', `/v1/organizations/${org.id}/users`, undefined, other.admin)).statusCode, 404)
    // Adresse aus einer anderen Firma lässt sich nicht einladen
    const conflict = await request('POST', `/v1/organizations/${org.id}/invitations`, { email: 'paul@andere.de', teamId: team.id }, admin)
    assert.equal(json(conflict).code, 'email_in_other_organization')

    // Schon in der Firma: direkt ins zweite Team, ohne neue Einladung
    const team2 = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Werkstatt' }, admin), 201)
    const added = ok(await request('POST', `/v1/organizations/${org.id}/invitations`, { email: 'max@muster.de', teamId: team2.id }, admin))
    assert.equal(added.status, 'added')
    assert.equal(ok(await request('GET', '/v1/me', undefined, max.token)).teams.length, 2)
  })

  test('Der letzte Firmen-Admin bleibt', async () => {
    const { org, admin, adminId } = await company()
    const res = await request('PATCH', `/v1/organizations/${org.id}/users/${adminId}`, { orgAdmin: false }, admin)
    assert.equal(json(res).code, 'last_org_admin')
  })

  test('Schichten, Rotation und Plan', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben')
    const clara = await joinTeam(org.id, team.id, admin, 'clara@muster.de', 'Clara')

    const group = ok(await request('POST', `/v1/teams/${team.id}/rotation-groups`, { name: 'Früh', unit: 'day', startDate: '2027-01-04', userIds: [anna.id, ben.id, clara.id] }, admin), 201)
    const frueh = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Frühdienst', startTime: '06:00', endTime: '14:00', weekdays: 31, breaks: [{ minutes: 30 }], validFrom: '2027-01-04',
      assignment: 'rotation', rotationGroupId: group.id, critical: true,
    }, admin), 201)
    ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Feiertagsbereitschaft', kind: 'holiday', startTime: '09:00', endTime: '13:00', validFrom: '2027-01-01', assignment: 'shift', sourceShiftId: frueh.id,
    }, admin), 201)

    // „Wird nicht gearbeitet“: keine übernehmende Schicht nötig, auch wenn noch „andere Schicht“ gewählt ist
    const off = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Heiligabend frei', kind: 'holiday', startTime: '09:00', endTime: '13:00', validFrom: '2027-01-01', holidayWorks: false,
      holidayScope: 'selected', holidayKeys: ['christmas'], assignment: 'shift', sourceShiftId: null, critical: true,
    }, admin), 201)
    assert.equal(off.assignment, 'none')
    assert.equal(off.critical, false)
    assert.equal((await request('DELETE', `/v1/shifts/${off.id}`, undefined, admin)).statusCode, 204)

    const plan = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-08`, undefined, ben.token))
    const name = (id: string) => plan.people.find((p: any) => p.id === id)?.displayName
    assert.deepEqual(plan.entries.map((e: any) => name(e.userId)), ['Anna', 'Ben', 'Clara', 'Anna', 'Ben'])
    assert.equal(plan.entries[0].workMinutes, 450)

    // Ostermontag: Feiertagsbereitschaft für die Person, die Frühdienst gehabt hätte (A)
    const easter = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-03-29&to=2027-03-29`, undefined, admin))
    assert.equal(easter.holidays[0].key, 'easter_monday')
    assert.deepEqual(easter.entries.map((e: any) => [e.kind, e.userId]), [['holiday', anna.id]])

    // Eigene Schichten
    const mine = ok(await request('GET', '/v1/me/plan?from=2027-01-04&to=2027-01-15', undefined, anna.token))
    assert.deepEqual(mine.entries.map((e: any) => e.date), ['2027-01-04', '2027-01-07', '2027-01-12', '2027-01-15'])
    assert.equal(mine.entries[0].shiftName, 'Frühdienst')

    // Manuelle Änderung durch Admin
    ok(await request('PUT', `/v1/teams/${team.id}/plan/overrides`, { shiftId: frueh.id, date: '2027-01-04', userId: clara.id }, admin))
    const changed = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-04`, undefined, admin))
    assert.equal(changed.entries[0].userId, clara.id)
    assert.equal(changed.entries[0].reason, 'manual')
    assert.equal((await request('PUT', `/v1/teams/${team.id}/plan/overrides`, { shiftId: frueh.id, date: '2027-01-04', userId: clara.id }, anna.token)).statusCode, 403)

    // Neue Person ab Stichtag: weiter nach der zuletzt eingeteilten Person
    const dirk = await joinTeam(org.id, team.id, admin, 'dirk@muster.de', 'Dirk')
    ok(await request('PUT', `/v1/rotation-groups/${group.id}/members`, { validFrom: '2027-01-11', userIds: [anna.id, ben.id, clara.id, dirk.id] }, admin))
    const after = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-11&to=2027-01-13`, undefined, admin))
    assert.deepEqual(after.entries.map((e: any) => e.userId), [clara.id, dirk.id, anna.id])

    // Reihenfolge der Schichten: Spätdienst vor Frühdienst
    const spaet = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Spätdienst', startTime: '14:00', endTime: '22:00', weekdays: 31, validFrom: '2027-01-04', assignment: 'rotation', rotationGroupId: group.id,
    }, admin), 201)
    const spaetPlan = async () => ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-12&to=2027-01-12`, undefined, admin)).entries.find((e: any) => e.shiftId === spaet.id).userId
    assert.equal(await spaetPlan(), ben.id)
    const ordered = ok(await request('PUT', `/v1/teams/${team.id}/shifts/order`, { shiftIds: [spaet.id, frueh.id] }, admin))
    assert.deepEqual(ordered.filter((s: any) => s.kind === 'regular').map((s: any) => s.name), ['Spätdienst', 'Frühdienst'])
    assert.equal(await spaetPlan(), anna.id)
    assert.equal((await request('PUT', `/v1/teams/${team.id}/shifts/order`, { shiftIds: [spaet.id] }, ben.token)).statusCode, 403)
    // Schicht teilen: „Post“ macht, wer Spätdienst hat
    const shared = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Post', startTime: '09:00', endTime: '09:30', weekdays: 31, validFrom: '2027-01-04', assignment: 'shift', sourceShiftId: spaet.id,
    }, admin), 201)
    const day12 = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-12&to=2027-01-12`, undefined, admin)).entries
    assert.equal(day12.find((e: any) => e.shiftId === shared.id).userId, anna.id)
    // Ablaufdatum: nach dem letzten Tag findet die Schicht nicht mehr statt; wieder entfernen geht auch
    const ending = ok(await request('PATCH', `/v1/shifts/${shared.id}`, { validTo: '2027-01-12' }, admin))
    assert.equal(ending.validTo, '2027-01-12')
    const after13 = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-12&to=2027-01-13`, undefined, admin)).entries.filter((e: any) => e.shiftId === shared.id)
    assert.deepEqual(after13.map((e: any) => e.date), ['2027-01-12'])
    assert.equal((await request('PATCH', `/v1/shifts/${shared.id}`, { validTo: '2027-01-01' }, admin)).statusCode, 400)
    assert.equal(ok(await request('PATCH', `/v1/shifts/${shared.id}`, { validTo: null }, admin)).validTo, null)
    assert.equal((await request('DELETE', `/v1/shifts/${shared.id}`, undefined, admin)).statusCode, 204)
    assert.equal((await request('DELETE', `/v1/shifts/${spaet.id}`, undefined, admin)).statusCode, 204)

    // Richtung umkehren: gilt für den ganzen Plan der Gruppe
    const backward = ok(await request('PATCH', `/v1/rotation-groups/${group.id}`, { direction: 'backward' }, admin))
    assert.equal(backward.direction, 'backward')
    const reversed = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-05&to=2027-01-08`, undefined, admin))
    assert.deepEqual(reversed.entries.map((e: any) => e.userId), [clara.id, ben.id, anna.id, clara.id])
    assert.equal((await request('PATCH', `/v1/rotation-groups/${group.id}`, { direction: 'sideways' }, admin)).statusCode, 400)
    ok(await request('PATCH', `/v1/rotation-groups/${group.id}`, { direction: 'forward' }, admin))

    // Wöchentliche Bereitschaft mit Wechsel am Mittwoch
    const weekly = ok(await request('POST', `/v1/teams/${team.id}/rotation-groups`, { name: 'Bereitschaft', unit: 'week', changeWeekday: 2, startDate: '2027-01-04', userIds: [anna.id, ben.id] }, admin), 201)
    assert.equal(weekly.changeWeekday, 2)
    ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Bereitschaft', startTime: '16:00', endTime: '08:00', weekdays: 127, validFrom: '2027-01-04', assignment: 'rotation', rotationGroupId: weekly.id,
    }, admin), 201)
    const week = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-05&to=2027-01-06`, undefined, admin))
    // Farbe pro Person im Team: automatisch aus der Palette, vom Admin änderbar
    const auto = ok(await request('GET', `/v1/teams/${team.id}/members`, undefined, admin)).find((m: any) => m.userId === anna.id).color
    assert.match(auto, /^#[0-9a-f]{6}$/)
    ok(await request('PATCH', `/v1/teams/${team.id}/members/${anna.id}`, { color: '#AA3377' }, admin), 204)
    const colored = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-05&to=2027-01-05`, undefined, ben.token))
    assert.equal(colored.people.find((p: any) => p.id === anna.id).color, '#aa3377')
    assert.equal((await request('PATCH', `/v1/teams/${team.id}/members/${anna.id}`, { color: 'rot' }, admin)).statusCode, 400)
    // Abweichende Zeiten pro Wochentag
    const fri = ok(await request('PATCH', `/v1/shifts/${frueh.id}`, { dayTimes: [{ weekday: 4, startTime: '06:00', endTime: '12:00' }] }, admin))
    assert.deepEqual(fri.dayTimes, [{ weekday: 4, startTime: '06:00', endTime: '12:00' }])
    const friPlan = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-07&to=2027-01-08`, undefined, admin))
    const friEntries = friPlan.entries.filter((e: any) => e.shiftId === frueh.id)
    assert.deepEqual(friEntries.map((e: any) => e.end), ['2027-01-07T14:00:00+01:00', '2027-01-08T12:00:00+01:00'])
    const twice = { dayTimes: [{ weekday: 4, startTime: '06:00', endTime: '12:00' }, { weekday: 4, startTime: '07:00', endTime: '12:00' }] }
    assert.equal((await request('PATCH', `/v1/shifts/${frueh.id}`, twice, admin)).statusCode, 400)
    ok(await request('PATCH', `/v1/shifts/${frueh.id}`, { dayTimes: [] }, admin))
    // Schichten im Plan in der festgelegten Reihenfolge; später angelegte Schichten stehen am Ende
    assert.deepEqual(week.shifts.map((x: any) => x.startTime), ['06:00', '09:00', '16:00'])
    const standby = week.entries.filter((e: any) => e.shiftId !== frueh.id)
    assert.deepEqual(standby.map((e: any) => e.userId), [anna.id, ben.id])
    assert.equal((await request('POST', `/v1/teams/${team.id}/rotation-groups`, { name: 'X', unit: 'week', changeWeekday: 7, startDate: '2027-01-04', userIds: [anna.id] }, admin)).statusCode, 400)

    // Zu langer Zeitraum
    assert.equal((await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-01&to=2028-12-31`, undefined, admin)).statusCode, 400)
  })

  test('Platzhalter: einplanen, umbenennen, durch echte Person ersetzen', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Pforte' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ph = ok(await request('POST', `/v1/teams/${team.id}/placeholders`, { displayName: 'Neue Stelle' }, admin), 201)
    const ph2 = ok(await request('POST', `/v1/teams/${team.id}/placeholders`, { displayName: 'Aushilfe' }, admin), 201)
    // Mitglieder dürfen keine Platzhalter anlegen
    assert.equal((await request('POST', `/v1/teams/${team.id}/placeholders`, { displayName: 'X' }, anna.token)).statusCode, 403)
    // Platzhalter lassen sich krank melden (Standard: jedes Mitglied darf)
    assert.equal(ok(await request('POST', '/v1/absences/sick', { userId: ph.userId, from: '2027-03-01', to: '2027-03-02' }, anna.token), 201).userId, ph.userId)

    const group = ok(await request('POST', `/v1/teams/${team.id}/rotation-groups`, { name: 'Pforte', unit: 'day', startDate: '2027-01-04', userIds: [anna.id, ph.userId] }, admin), 201)
    const shift = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Pforte', startTime: '08:00', endTime: '16:00', weekdays: 127, validFrom: '2027-01-04', assignment: 'rotation', rotationGroupId: group.id,
    }, admin), 201)
    ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Nacht', startTime: '22:00', endTime: '06:00', weekdays: 127, validFrom: '2027-01-04', assignment: 'fixed', userId: ph2.userId,
    }, admin), 201)
    ok(await request('PATCH', `/v1/teams/${team.id}/members/${ph.userId}`, { displayName: 'Stelle Pforte' }, admin), 204)
    // Echte Personen benennt das Team nicht um
    assert.equal((await request('PATCH', `/v1/teams/${team.id}/members/${anna.id}`, { displayName: 'Hanna' }, admin)).statusCode, 403)
    const members = ok(await request('GET', `/v1/teams/${team.id}/members`, undefined, admin))
    assert.deepEqual(members.map((m: any) => [m.displayName, m.placeholder]), [['Anna', false], ['Aushilfe', true], ['Stelle Pforte', true]])
    const plan = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-05`, undefined, admin))
    const pforte = plan.entries.filter((e: any) => e.shiftId === shift.id)
    assert.deepEqual(pforte.map((e: any) => e.userId), [anna.id, ph.userId])
    // Platzhalter können sich nicht anmelden und nicht Firmen-Admin werden
    assert.equal((await request('PATCH', `/v1/organizations/${org.id}/users/${ph.userId}`, { orgAdmin: true }, admin)).statusCode, 400)
    // Noch eingeplant: nicht einfach löschen
    assert.equal((await request('DELETE', `/v1/teams/${team.id}/members/${ph.userId}`, undefined, admin)).statusCode, 409)

    // Ersetzen durch eine Einladung: Ben übernimmt beim Annehmen die Rotation
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben', { replacesUserId: ph.userId })
    const after = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-05`, undefined, admin))
    assert.deepEqual(after.entries.filter((e: any) => e.shiftId === shift.id).map((e: any) => e.userId), [anna.id, ben.id])
    const groups = ok(await request('GET', `/v1/teams/${team.id}/rotation-groups`, undefined, admin))
    assert.deepEqual(groups[0].segments[0].userIds, [anna.id, ben.id])

    // Ersetzen durch ein vorhandenes Mitglied: Anna übernimmt die Nacht
    ok(await request('POST', `/v1/teams/${team.id}/placeholders/${ph2.userId}/replace`, { userId: anna.id }, admin), 204)
    const shifts = ok(await request('GET', `/v1/teams/${team.id}/shifts`, undefined, admin))
    assert.equal(shifts.find((x: any) => x.name === 'Nacht').userId, anna.id)
    const left = ok(await request('GET', `/v1/teams/${team.id}/members`, undefined, admin))
    assert.deepEqual(left.map((m: any) => m.displayName), ['Anna', 'Ben'])

    // Unbenutzter Platzhalter lässt sich löschen
    const ph3 = ok(await request('POST', `/v1/teams/${team.id}/placeholders`, { displayName: 'Test' }, admin), 201)
    assert.equal((await request('DELETE', `/v1/teams/${team.id}/members/${ph3.userId}`, undefined, admin)).statusCode, 204)
    const users = ok(await request('GET', `/v1/organizations/${org.id}/users`, undefined, admin))
    assert.equal(users.some((u: any) => u.placeholder), false)
  })

  test('Schicht ab Stichtag ändern: Vergangenheit bleibt', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Pforte' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const shift = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Pforte', startTime: '08:00', endTime: '16:00', weekdays: 127, validFrom: '2027-01-01', assignment: 'fixed', userId: anna.id,
    }, admin), 201)
    const next = ok(await request('PATCH', `/v1/shifts/${shift.id}`, { startTime: '07:00', effectiveFrom: '2027-02-01' }, admin))
    assert.notEqual(next.id, shift.id)
    const plan = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-31&to=2027-02-01`, undefined, admin))
    assert.deepEqual(plan.entries.map((e: any) => e.start), ['2027-01-31T08:00:00+01:00', '2027-02-01T07:00:00+01:00'])
    // Person muss im Team sein
    const outsider = await request('POST', `/v1/teams/${team.id}/shifts`, { name: 'X', startTime: '08:00', endTime: '16:00', validFrom: '2027-01-01', assignment: 'fixed', userId: '00000000-0000-4000-8000-000000000000' }, admin)
    assert.equal(outsider.statusCode, 400)
  })

  test('Benachrichtigungen: Planänderung, E-Mail-Warteschlange, Einstellungen, Erinnerung', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Pforte' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben')
    const shift = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Pforte', startTime: '08:00', endTime: '16:00', weekdays: 127, validFrom: '2027-01-01', assignment: 'fixed', userId: anna.id,
    }, admin), 201)
    mails.length = 0
    // Admin gibt den 5.1. an Ben: Ben bekommt ihn, Anna verliert ihn
    ok(await request('PUT', `/v1/teams/${team.id}/plan/overrides`, { shiftId: shift.id, date: '2027-01-05', userId: ben.id }, admin))
    const benList = ok(await request('GET', '/v1/me/notifications', undefined, ben.token))
    assert.equal(benList.unread, 1)
    assert.equal(benList.items[0].event, 'plan_changed')
    assert.match(benList.items[0].title, /Neu für dich: Pforte am Di\., 5\. Jan\./)
    assert.equal(benList.items[0].link, `/teams/${team.id}`)
    const annaList = ok(await request('GET', '/v1/me/notifications', undefined, anna.token))
    assert.match(annaList.items[0].title, /Änderung: Pforte/)
    // Wer ändert, bekommt selbst nichts
    assert.equal(ok(await request('GET', '/v1/me/notifications', undefined, admin)).unread, 0)

    // Warteschlange verschickt die E-Mails genau einmal
    assert.equal(await processEmailQueue(db, app.deps.mailer, 'https://shifts.test'), 2)
    assert.equal(await processEmailQueue(db, app.deps.mailer, 'https://shifts.test'), 0)
    assert.deepEqual(mails.map((m) => m.to).sort(), ['anna@muster.de', 'ben@muster.de'])
    assert.match(mails.find((m) => m.to === 'ben@muster.de')!.text, new RegExp(`https://shifts\\.test/teams/${team.id}`))

    // Ben will Planänderungen nicht per E-Mail; Admin-Anlässe sieht er gar nicht
    const settings = ok(await request('GET', '/v1/me/notification-settings', undefined, ben.token))
    assert.equal(settings.channels.plan_changed, 'email')
    assert.equal(settings.upcomingLeadMinutes, null)
    assert.equal(settings.events.includes('sick_report'), false)
    assert.equal(ok(await request('GET', '/v1/me/notification-settings', undefined, admin)).events.includes('sick_report'), true)
    ok(await request('PUT', '/v1/me/notification-settings', { channels: { plan_changed: 'off' }, upcomingLeadMinutes: 60 }, ben.token))
    assert.equal((await request('PUT', '/v1/me/notification-settings', { upcomingLeadMinutes: 7 }, ben.token)).statusCode, 400)
    assert.equal((await request('PUT', '/v1/me/notification-settings', { channels: { gibtsnicht: 'email' } }, ben.token)).statusCode, 400)
    mails.length = 0
    ok(await request('DELETE', `/v1/teams/${team.id}/plan/overrides?shiftId=${shift.id}&date=2027-01-05`, undefined, admin), 204)
    await processEmailQueue(db, app.deps.mailer, 'https://shifts.test')
    assert.deepEqual(mails.map((m) => m.to), ['anna@muster.de'])
    assert.equal(ok(await request('GET', '/v1/me/notifications', undefined, ben.token)).unread, 2)

    // Gelesen markieren
    ok(await request('POST', '/v1/me/notifications/read', {}, ben.token), 204)
    assert.equal(ok(await request('GET', '/v1/me/notifications', undefined, ben.token)).unread, 0)

    // Erinnerung 60 Minuten vorher, nur einmal; Anna hat keine Erinnerung eingestellt
    ok(await request('PUT', `/v1/teams/${team.id}/plan/overrides`, { shiftId: shift.id, date: '2027-01-06', userId: ben.id }, admin))
    assert.equal(await scheduleUpcoming(db, new Date('2027-01-06T06:30:00+01:00')), 0)
    assert.equal(await scheduleUpcoming(db, new Date('2027-01-06T07:15:00+01:00')), 1)
    assert.equal(await scheduleUpcoming(db, new Date('2027-01-06T07:30:00+01:00')), 0)
    const reminder = ok(await request('GET', '/v1/me/notifications', undefined, ben.token)).items[0]
    assert.equal(reminder.event, 'upcoming_shift')
    assert.match(reminder.text, /beginnt am Mi\., 6\. Jan\. um 08:00/)
  })

  test('Urlaub mit Freigabe, Krankmeldung und Vertretung', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben')
    const cem = await joinTeam(org.id, team.id, admin, 'cem@muster.de', 'Cem')
    // Olga (Firmen-Admin) ist Team-Admin, aber nicht eingeplant
    ok(await request('POST', `/v1/teams/${team.id}/members`, { userId: (await request('GET', '/v1/me', undefined, admin)).json().user.id, admin: true, scheduled: false }, admin), 204)
    const frueh = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Frühdienst', startTime: '06:00', endTime: '14:00', weekdays: 31, critical: true, validFrom: '2027-01-04', assignment: 'fixed', userId: anna.id,
    }, admin), 201)
    const spaet = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Spätdienst', startTime: '14:00', endTime: '22:00', weekdays: 31, validFrom: '2027-01-04', assignment: 'fixed', userId: ben.id,
    }, admin), 201)
    const planOf = async (token: string, from = '2027-01-04', to = from) => ok(await request('GET', `/v1/teams/${team.id}/plan?from=${from}&to=${to}`, undefined, token))
    const slot = (plan: any, shiftId: string, date: string) => plan.entries.find((e: any) => e.shiftId === shiftId && e.date === date)

    // Vorschau und Antrag: 5 Urlaubstage, 5 wichtige Schichten würden unbesetzt
    const preview = ok(await request('GET', '/v1/me/absences/preview?from=2027-01-04&to=2027-01-10', undefined, anna.token))
    assert.equal(preview[0].days, 5)
    assert.equal(preview[0].criticalShifts.length, 5)
    const vacation = ok(await request('POST', '/v1/me/absences', { kind: 'vacation', from: '2027-01-04', to: '2027-01-10', note: 'Skiurlaub' }, anna.token), 201)
    assert.equal(vacation.status, 'requested')
    assert.equal(vacation.approvals[0].status, 'pending')
    const adminInbox = ok(await request('GET', '/v1/me/notifications', undefined, admin)).items
    assert.match(adminInbox[0].text, /Anna beantragt Urlaub .* 5 wichtige Schicht/)
    // Noch nicht freigegeben: Anna ist eingeplant; doppelter Antrag geht nicht
    assert.equal(slot(await planOf(admin), frueh.id, '2027-01-04').userId, anna.id)
    assert.equal((await request('POST', '/v1/me/absences', { kind: 'vacation', from: '2027-01-08', to: '2027-01-12' }, anna.token)).statusCode, 409)
    // Nur Admins entscheiden
    assert.equal((await request('POST', `/v1/absences/${vacation.id}/decision`, { teamId: team.id, approve: true }, ben.token)).statusCode, 403)
    const pending = ok(await request('GET', `/v1/teams/${team.id}/absences`, undefined, admin))
    assert.equal(pending[0].impact.criticalShifts.length, 5)
    const approved = ok(await request('POST', `/v1/absences/${vacation.id}/decision`, { teamId: team.id, approve: true }, admin))
    assert.equal(approved.status, 'approved')
    assert.match(ok(await request('GET', '/v1/me/notifications', undefined, anna.token)).items[0].title, /Urlaub freigegeben/)

    // Im Plan: wichtige Schicht unbesetzt; die Art der Abwesenheit sehen nur Admins und Anna selbst
    const adminPlan = await planOf(admin)
    assert.equal(slot(adminPlan, frueh.id, '2027-01-04').status, 'unstaffed')
    assert.equal(slot(adminPlan, frueh.id, '2027-01-04').absence.kind, 'vacation')
    assert.equal(slot(await planOf(ben.token), frueh.id, '2027-01-04').absence.kind, undefined)
    // Alle eingeplanten Mitglieder stehen im Plan, auch ohne Schicht (Cem); Olga ist nicht eingeplant
    const benPlan = await planOf(ben.token)
    assert.deepEqual(benPlan.members, [anna.id, ben.id, cem.id])
    assert.ok(benPlan.people.some((p: any) => p.id === cem.id))
    assert.deepEqual(benPlan.absences, [{ userId: anna.id, from: '2027-01-04', to: '2027-01-10' }])
    assert.equal((await planOf(admin)).absences[0].kind, 'vacation')
    assert.equal(slot(await planOf(anna.token), frueh.id, '2027-01-04').absence.kind, 'vacation')

    // Vertretung: Vorschlag Cem (Ben hat Spätdienst, Olga ist nicht eingeplant)
    const candidates = ok(await request('GET', `/v1/teams/${team.id}/plan/cover-candidates?date=2027-01-04`, undefined, admin))
    assert.deepEqual(candidates.map((c: any) => c.displayName), ['Cem'])
    const covered = ok(await request('PUT', `/v1/teams/${team.id}/plan/covers`, { shiftId: frueh.id, date: '2027-01-04', userId: cem.id }, admin))
    assert.equal(slot(covered, frueh.id, '2027-01-04').userId, cem.id)
    assert.equal(slot(covered, frueh.id, '2027-01-04').reason, 'cover')
    assert.match(ok(await request('GET', '/v1/me/notifications', undefined, cem.token)).items[0].title, /Neu für dich: Frühdienst/)
    assert.equal((await request('PUT', `/v1/teams/${team.id}/plan/covers`, { shiftId: spaet.id, date: '2027-01-04', userId: cem.id }, admin)).statusCode, 409)
    assert.equal((await request('PUT', `/v1/teams/${team.id}/plan/covers`, { shiftId: frueh.id, date: '2027-01-05', userId: anna.id }, admin)).statusCode, 409)

    // Admins erfahren von den übrigen unbesetzten Tagen, jeweils nur einmal
    assert.equal(await scheduleUnstaffed(db, new Date('2027-01-04T05:00:00+01:00')), 4)
    assert.equal(await scheduleUnstaffed(db, new Date('2027-01-04T05:10:00+01:00')), 0)

    // Ben meldet Cem krank (Standard: jedes Mitglied darf); Admins bekommen sofort eine Nachricht
    const sick = ok(await request('POST', '/v1/absences/sick', { userId: cem.id, from: '2027-01-11', to: '2027-01-12' }, ben.token), 201)
    assert.equal(sick.status, 'approved')
    assert.match(ok(await request('GET', '/v1/me/notifications', undefined, admin)).items[0].title, /Krankmeldung: Cem/)
    assert.equal(slot(await planOf(admin, '2027-01-11'), frueh.id, '2027-01-11').userId, anna.id)
    // Verlängern; Rücknahme nur durch Admins
    ok(await request('PATCH', `/v1/absences/${sick.id}`, { to: '2027-01-13' }, ben.token))
    assert.equal((await request('POST', `/v1/absences/${sick.id}/cancel`, undefined, ben.token)).statusCode, 403)
    assert.equal(ok(await request('POST', `/v1/absences/${sick.id}/cancel`, {}, admin)).status, 'cancelled')

    // Team erlaubt Krankmeldungen nur noch durch Admins
    ok(await request('PATCH', `/v1/teams/${team.id}`, { sickReportPolicy: 'admins' }, admin))
    assert.equal((await request('POST', '/v1/absences/sick', { userId: anna.id, from: '2027-02-01', to: '2027-02-01' }, ben.token)).statusCode, 403)
    assert.equal((await request('POST', '/v1/absences/sick', { from: '2027-02-01', to: '2027-02-01' }, ben.token)).statusCode, 403)
    const bySelfAdmin = ok(await request('POST', '/v1/absences/sick', { userId: ben.id, from: '2027-02-01', to: '2027-02-02' }, admin), 201)
    // Auch wer als Admin selbst einträgt, bekommt die Nachricht (Beleg in der Glocke)
    assert.match(ok(await request('GET', '/v1/me/notifications', undefined, admin)).items[0].title, /Krankmeldung: Ben/)
    // Ben meldet sich gesund: Krankmeldung, die in der Zukunft beginnt, entfällt
    assert.equal(ok(await request('POST', `/v1/absences/${bySelfAdmin.id}/end`, {}, ben.token)).status, 'cancelled')

    // Eigene Liste; andere Firma sieht nichts
    const mine = ok(await request('GET', '/v1/me/absences', undefined, anna.token))
    assert.equal(mine[0].note, 'Skiurlaub')
    const other = await company('Andere GmbH', 'otto@andere.de')
    assert.equal((await request('POST', `/v1/absences/${vacation.id}/cancel`, {}, other.admin)).statusCode, 404)
    assert.equal((await request('POST', '/v1/absences/sick', { userId: anna.id, from: '2027-02-01', to: '2027-02-01' }, other.admin)).statusCode, 404)
    // Anna zieht ihren Urlaub zurück
    assert.equal(ok(await request('POST', `/v1/absences/${vacation.id}/cancel`, {}, anna.token)).status, 'cancelled')
    assert.equal(slot(await planOf(admin, '2027-01-05'), frueh.id, '2027-01-05').userId, anna.id)
  })

  test('Schichttausch: Tausch, Übernahme, Abwesenheit, Verlauf', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben')
    const cem = await joinTeam(org.id, team.id, admin, 'cem@muster.de', 'Cem')
    const frueh = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Frühdienst', startTime: '06:00', endTime: '14:00', weekdays: 31, validFrom: '2027-01-04', assignment: 'fixed', userId: anna.id,
    }, admin), 201)
    const spaet = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Spätdienst', startTime: '14:00', endTime: '22:00', weekdays: 31, validFrom: '2027-01-04', assignment: 'fixed', userId: ben.id,
    }, admin), 201)
    const who = async (shiftId: string, date: string) =>
      ok(await request('GET', `/v1/teams/${team.id}/plan?from=${date}&to=${date}`, undefined, admin)).entries.find((e: any) => e.shiftId === shiftId)

    // A tauscht Mo 4.1. (Früh) mit B gegen Di 5.1. (Spät)
    const swap = ok(await request('POST', `/v1/teams/${team.id}/swaps`, {
      toUserId: ben.id, give: [{ shiftId: frueh.id, date: '2027-01-04' }], take: [{ shiftId: spaet.id, date: '2027-01-05' }], message: 'Arzttermin',
    }, anna.token), 201)
    assert.equal(swap.status, 'open')
    assert.match(ok(await request('GET', '/v1/me/notifications', undefined, ben.token)).items[0].title, /Tauschanfrage von Anna/)
    // Derselbe Einsatz nicht zweimal offen; fremde Einsätze kann man nicht abgeben
    assert.equal((await request('POST', `/v1/teams/${team.id}/swaps`, { toUserId: cem.id, give: [{ shiftId: frueh.id, date: '2027-01-04' }] }, anna.token)).statusCode, 409)
    assert.equal((await request('POST', `/v1/teams/${team.id}/swaps`, { toUserId: cem.id, give: [{ shiftId: spaet.id, date: '2027-01-08' }] }, anna.token)).statusCode, 409)
    // Nur Ben darf annehmen
    assert.equal((await request('POST', `/v1/swaps/${swap.id}/accept`, {}, cem.token)).statusCode, 403)
    assert.equal(ok(await request('POST', `/v1/swaps/${swap.id}/accept`, {}, ben.token)).status, 'accepted')
    assert.equal((await who(frueh.id, '2027-01-04')).userId, ben.id)
    assert.equal((await who(frueh.id, '2027-01-04')).reason, 'swap')
    assert.equal((await who(spaet.id, '2027-01-05')).userId, anna.id)
    assert.match(ok(await request('GET', '/v1/me/notifications', undefined, anna.token)).items[0].title, /Ben hat den Tausch angenommen/)
    assert.equal((await request('POST', `/v1/swaps/${swap.id}/accept`, {}, ben.token)).statusCode, 409)

    // Übernahme ohne Gegenleistung: Cem lehnt ab
    const give = ok(await request('POST', `/v1/teams/${team.id}/swaps`, { toUserId: cem.id, give: [{ shiftId: frueh.id, date: '2027-01-06' }] }, anna.token), 201)
    assert.equal(ok(await request('POST', `/v1/swaps/${give.id}/decline`, {}, cem.token)).status, 'declined')
    assert.equal((await who(frueh.id, '2027-01-06')).userId, anna.id)
    // Zurückziehen nur durch Anna
    const again = ok(await request('POST', `/v1/teams/${team.id}/swaps`, { toUserId: cem.id, give: [{ shiftId: frueh.id, date: '2027-01-06' }] }, anna.token), 201)
    assert.equal((await request('POST', `/v1/swaps/${again.id}/withdraw`, {}, cem.token)).statusCode, 403)
    assert.equal(ok(await request('POST', `/v1/swaps/${again.id}/withdraw`, {}, anna.token)).status, 'withdrawn')

    // B ist am 7.1. im Urlaub: Tausch wird gar nicht angeboten
    const vac = ok(await request('POST', '/v1/me/absences', { kind: 'vacation', from: '2027-01-07', to: '2027-01-07' }, ben.token), 201)
    ok(await request('POST', `/v1/absences/${vac.id}/decision`, { teamId: team.id, approve: true }, admin))
    assert.equal((await request('POST', `/v1/teams/${team.id}/swaps`, { toUserId: ben.id, give: [{ shiftId: frueh.id, date: '2027-01-07' }] }, anna.token)).statusCode, 409)
    const candidates = ok(await request('GET', `/v1/teams/${team.id}/swap-candidates?date=2027-01-07`, undefined, anna.token))
    assert.deepEqual(candidates.map((c: any) => c.displayName), ['Cem'])

    // B ist nach dem Tausch am 4.1. eingeteilt und meldet sich krank: Einsatz fällt aus
    ok(await request('POST', '/v1/absences/sick', { from: '2027-01-04', to: '2027-01-04' }, ben.token), 201)
    const sickDay = await who(frueh.id, '2027-01-04')
    assert.equal(sickDay.status, 'dropped')
    assert.equal(sickDay.plannedUserId, ben.id)

    // Verlauf: Admin sieht alles, Cem nur seine Anfragen
    assert.equal(ok(await request('GET', `/v1/teams/${team.id}/swaps`, undefined, admin)).length, 3)
    assert.equal(ok(await request('GET', `/v1/teams/${team.id}/swaps`, undefined, cem.token)).length, 2)
    const mine = ok(await request('GET', '/v1/me/swaps', undefined, ben.token))
    assert.equal(mine[0].items.length, 2)
    assert.equal(mine[0].message, 'Arzttermin')
  })

  test('Aufgaben: Rotation, Neuverteilung bei Krankheit, Abhaken', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben')
    const cem = await joinTeam(org.id, team.id, admin, 'cem@muster.de', 'Cem')
    const group = ok(await request('POST', `/v1/teams/${team.id}/rotation-groups`, { name: 'Post', unit: 'day', startDate: '2027-01-04', userIds: [anna.id, ben.id, cem.id] }, admin), 201)
    const frueh = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Frühdienst', startTime: '06:00', endTime: '14:00', weekdays: 31, validFrom: '2026-01-05', assignment: 'fixed', userId: ben.id,
    }, admin), 201)

    // Nur Admins legen Aufgaben an; Rotationsgruppe und Schicht müssen zum Team gehören
    const post = { name: 'Post holen', weekdays: 31, validFrom: '2027-01-04', target: 'rotation', rotationGroupId: group.id }
    assert.equal((await request('POST', `/v1/teams/${team.id}/tasks`, post, anna.token)).statusCode, 403)
    assert.equal((await request('POST', `/v1/teams/${team.id}/tasks`, { ...post, rotationGroupId: undefined }, admin)).statusCode, 400)
    const task = ok(await request('POST', `/v1/teams/${team.id}/tasks`, post, admin), 201)
    assert.equal(task.requiresConfirmation, false)

    // Prüfwerte aus den Planregeln: B krank Di–Do
    const names = async (from = '2027-01-04', to = '2027-01-08') => {
      const plan = ok(await request('GET', `/v1/teams/${team.id}/plan?from=${from}&to=${to}`, undefined, anna.token))
      return plan.tasks.filter((t: any) => t.taskId === task.id).map((t: any) => plan.people.find((p: any) => p.id === t.userId)?.displayName ?? null)
    }
    assert.deepEqual(await names(), ['Anna', 'Ben', 'Cem', 'Anna', 'Ben'])
    const sick = ok(await request('POST', '/v1/absences/sick', { userId: ben.id, from: '2027-01-05', to: '2027-01-07' }, cem.token), 201)
    assert.deepEqual(await names(), ['Anna', 'Cem', 'Cem', 'Anna', 'Ben'])
    ok(await request('PATCH', `/v1/absences/${sick.id}`, { to: '2027-01-08' }, cem.token))
    assert.deepEqual(await names(), ['Anna', 'Cem', 'Cem', 'Anna', 'Cem'])
    ok(await request('PATCH', `/v1/absences/${sick.id}`, { to: '2027-01-05' }, cem.token))
    assert.deepEqual(await names(), ['Anna', 'Cem', 'Cem', 'Anna', 'Ben'])
    // Eigene Aufgaben in „Meine Schichten“
    const mine = ok(await request('GET', '/v1/me/plan?from=2027-01-04&to=2027-01-08', undefined, cem.token))
    assert.deepEqual(mine.tasks.map((t: any) => [t.date, t.name, t.reassigned ?? false]), [['2027-01-05', 'Post holen', true], ['2027-01-06', 'Post holen', false]])

    // Aufgabe an der Schicht, mit Bestätigung, seit Anfang 2026: abhaken bis heute, nicht in der Zukunft
    const check = ok(await request('POST', `/v1/teams/${team.id}/tasks`, {
      name: 'Kasse prüfen', weekdays: 127, validFrom: '2026-01-05', onHoliday: 'run', target: 'shift', shiftId: frueh.id, requiresConfirmation: true,
    }, admin), 201)
    // Reihenfolge: neue Aufgaben ans Ende, per Drag & Drop änderbar, überall gleich
    const dayOrder = async () => ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-04`, undefined, admin)).tasks.map((t: any) => t.name)
    assert.deepEqual(await dayOrder(), ['Post holen', 'Kasse prüfen'])
    const reordered = ok(await request('PUT', `/v1/teams/${team.id}/tasks/order`, { taskIds: [check.id, task.id] }, admin))
    assert.deepEqual(reordered.map((t: any) => t.name), ['Kasse prüfen', 'Post holen'])
    assert.deepEqual(await dayOrder(), ['Kasse prüfen', 'Post holen'])
    assert.equal((await request('PUT', `/v1/teams/${team.id}/tasks/order`, { taskIds: [task.id] }, anna.token)).statusCode, 403)
    assert.equal((await request('PUT', `/v1/teams/${team.id}/tasks/order`, { taskIds: ['00000000-0000-4000-8000-000000000000'] }, admin)).statusCode, 400)
    const due = ok(await request('GET', `/v1/teams/${team.id}/tasks/unconfirmed?days=60`, undefined, admin)).filter((t: any) => t.taskId === check.id)
    assert.ok(due.length > 30)
    assert.equal(due[0].userId, ben.id)
    const day = due[0].date
    assert.equal((await request('PUT', `/v1/tasks/${check.id}/completions/${day}`, undefined, anna.token)).statusCode, 403)
    assert.equal((await request('PUT', `/v1/tasks/${check.id}/completions/${day}`, undefined, ben.token)).statusCode, 204)
    assert.equal((await request('PUT', `/v1/tasks/${check.id}/completions/2027-06-01`, undefined, ben.token)).statusCode, 400)
    const after = ok(await request('GET', `/v1/teams/${team.id}/tasks/unconfirmed?days=60`, undefined, admin)).filter((t: any) => t.taskId === check.id)
    assert.equal(after.length, due.length - 1)
    assert.equal((await request('GET', `/v1/teams/${team.id}/tasks/unconfirmed`, undefined, ben.token)).statusCode, 403)
    // Rückgängig durch Admin
    assert.equal((await request('DELETE', `/v1/tasks/${check.id}/completions/${day}`, undefined, admin)).statusCode, 204)

    // Ändern, beenden, löschen; Schicht ab Stichtag geändert: Aufgabe hängt an der neuen Fassung
    assert.equal(ok(await request('PATCH', `/v1/tasks/${task.id}`, { requiresConfirmation: true }, admin)).requiresConfirmation, true)
    // Optionale Zeiten: beide oder keine, im Plan mit dabei
    assert.equal((await request('PATCH', `/v1/tasks/${check.id}`, { startTime: '09:00' }, admin)).statusCode, 400)
    assert.equal((await request('PATCH', `/v1/tasks/${check.id}`, { startTime: '9 Uhr', endTime: '10:00' }, admin)).statusCode, 400)
    const timed = ok(await request('PATCH', `/v1/tasks/${check.id}`, { startTime: '09:00', endTime: '09:30' }, admin))
    assert.deepEqual([timed.startTime, timed.endTime], ['09:00', '09:30'])
    const planned = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-04`, undefined, admin)).tasks
    assert.deepEqual(planned.map((t: any) => [t.name, t.startTime, t.endTime]), [['Kasse prüfen', '09:00', '09:30'], ['Post holen', null, null]])
    const cleared = ok(await request('PATCH', `/v1/tasks/${check.id}`, { startTime: null, endTime: null }, admin))
    // Manuell einer anderen Person geben, wieder offen setzen, zurücksetzen
    const dayTask = async () => ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-04`, undefined, admin)).tasks.find((t: any) => t.taskId === check.id)
    const auto = (await dayTask()).userId
    const other = [anna.id, ben.id, cem.id].find((id) => id !== auto)!
    assert.equal(ok(await request('PUT', `/v1/tasks/${check.id}/assignments/2027-01-04`, { userId: other }, admin)).userId, other)
    assert.deepEqual([(await dayTask()).userId, (await dayTask()).manual], [other, true])
    assert.equal(ok(await request('PUT', `/v1/tasks/${check.id}/assignments/2027-01-04`, { userId: null }, admin)).status, 'open')
    assert.equal((await request('PUT', `/v1/tasks/${check.id}/assignments/2027-01-04`, { userId: other }, anna.token)).statusCode, 403)
    assert.equal((await request('DELETE', `/v1/tasks/${check.id}/assignments/2027-01-04`, undefined, admin)).statusCode, 204)
    assert.equal((await dayTask()).userId, auto)
    // Ablaufdatum: danach nicht mehr fällig
    assert.equal(ok(await request('PATCH', `/v1/tasks/${check.id}`, { validTo: '2027-01-04' }, admin)).validTo, '2027-01-04')
    const ended = ok(await request('GET', `/v1/teams/${team.id}/plan?from=2027-01-04&to=2027-01-05`, undefined, admin)).tasks.filter((t: any) => t.taskId === check.id)
    assert.deepEqual(ended.map((t: any) => t.date), ['2027-01-04'])
    assert.equal(ok(await request('PATCH', `/v1/tasks/${check.id}`, { validTo: null }, admin)).validTo, null)
    assert.deepEqual([cleared.startTime, cleared.endTime], [null, null])
    const changed = ok(await request('PATCH', `/v1/shifts/${frueh.id}`, { startTime: '07:00', effectiveFrom: '2027-02-01' }, admin))
    assert.equal(ok(await request('GET', `/v1/teams/${team.id}/tasks`, undefined, anna.token)).find((t: any) => t.id === check.id).shiftId, changed.id)
    assert.equal((await request('DELETE', `/v1/tasks/${task.id}?from=2027-01-06`, undefined, admin)).statusCode, 204)
    assert.deepEqual(await names(), ['Anna', 'Cem'])
    assert.equal((await request('DELETE', `/v1/tasks/${task.id}`, undefined, admin)).statusCode, 204)
    assert.equal(ok(await request('GET', `/v1/teams/${team.id}/tasks`, undefined, anna.token)).length, 1)
  })

  test('Auswertung nach Schichten und Personen mit Export', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben')
    const frueh = ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Frühdienst', startTime: '06:00', endTime: '14:00', weekdays: 31, validFrom: '2027-01-04', assignment: 'fixed', userId: anna.id, breaks: [{ minutes: 30 }],
    }, admin), 201)
    ok(await request('POST', `/v1/teams/${team.id}/shifts`, {
      name: 'Spätdienst', startTime: '14:00', endTime: '22:00', weekdays: 31, validFrom: '2027-01-04', assignment: 'fixed', userId: ben.id,
    }, admin), 201)
    ok(await request('PUT', `/v1/teams/${team.id}/plan/overrides`, { shiftId: frueh.id, date: '2027-01-08', userId: ben.id }, admin))
    ok(await request('POST', '/v1/absences/sick', { userId: ben.id, from: '2027-01-07', to: '2027-01-07' }, admin), 201)

    const base = `/v1/teams/${team.id}/report?from=2027-01-04&to=2027-01-10`
    // Nur Admins
    assert.equal((await request('GET', base, undefined, anna.token)).statusCode, 403)
    assert.equal((await request('GET', `/v1/teams/${team.id}/report?from=2027-01-04&to=2028-03-01`, undefined, admin)).statusCode, 400)
    const report = ok(await request('GET', base, undefined, admin))
    assert.deepEqual(report.shifts.map((s: any) => [s.name, s.days, s.staffed, s.dropped, s.workMinutes, s.changes.manual]), [
      ['Frühdienst', 5, 5, 0, 5 * 450, 1],
      ['Spätdienst', 5, 4, 1, 4 * 480, 0],
    ])
    assert.deepEqual(report.people.map((p: any) => [p.displayName, p.shifts, p.missed, p.sickDays]), [['Anna', 4, 0, 0], ['Ben', 5, 1, 1]])
    const onlyBen = ok(await request('GET', `${base}&userId=${ben.id}`, undefined, admin))
    assert.deepEqual(onlyBen.people.map((p: any) => p.displayName), ['Ben'])
    assert.equal(onlyBen.entries.length, 6)

    const exp = (q: string) => request('GET', `/v1/teams/${team.id}/report/export?from=2027-01-04&to=2027-01-10&${q}`, undefined, admin)
    assert.equal((await exp('format=csv')).statusCode, 400)
    const csv = await exp('format=csv&view=people&locale=de')
    assert.equal(csv.statusCode, 200)
    assert.match(csv.headers['content-disposition'] as string, /attachment; filename="auswertung-leitstelle-nach-personen-2027-01-04-2027-01-10\.csv"/)
    assert.match(csv.body, /\r\nBen;5;39,50;0;0;0;0;1;0;1;0;0;1;4\r\n/)
    const xlsx = await exp('format=xlsx&locale=en')
    assert.equal(xlsx.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    assert.equal(xlsx.rawPayload.readUInt32LE(0), 0x04034b50)
    const pdf = await exp(`format=pdf&view=shifts&shiftId=${frueh.id}`)
    assert.equal(pdf.headers['content-type'], 'application/pdf')
    assert.match(pdf.headers['content-disposition'] as string, /fruehdienst/)
    assert.equal(pdf.rawPayload.subarray(0, 8).toString(), '%PDF-1.4')
    const data = JSON.parse((await exp('format=json')).body)
    assert.equal(data.team.name, 'Leitstelle')
    assert.equal(data.totals.entries, 10)
  })

  test('Datenschutz: Datenexport, Löschfrist für Abwesenheiten, Protokoll, Person entfernen', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const anna = await joinTeam(org.id, team.id, admin, 'anna@muster.de', 'Anna')
    const ben = await joinTeam(org.id, team.id, admin, 'ben@muster.de', 'Ben')
    ok(await request('POST', `/v1/teams/${team.id}/members`, { userId: (await request('GET', '/v1/me', undefined, admin)).json().user.id, admin: true, scheduled: false }, admin), 204)
    ok(await request('POST', '/v1/absences/sick', { userId: anna.id, from: '2026-01-05', to: '2026-01-07' }, ben.token), 201)
    ok(await request('POST', '/v1/me/absences', { kind: 'vacation', from: '2027-08-02', to: '2027-08-06', note: 'Sommer' }, anna.token), 201)

    // Export: alles zur eigenen Person, nichts von anderen
    const response = await request('GET', '/v1/me/export', undefined, anna.token)
    assert.match(String(response.headers['content-disposition']), /attachment; filename="shifts-export-/)
    const data = ok(response)
    assert.equal(data.account.displayName, 'Anna')
    assert.equal(data.organization.name, org.name)
    assert.deepEqual(data.teams.map((t: any) => t.team), ['Leitstelle'])
    assert.deepEqual(data.absences.map((a: any) => [a.kind, a.from]), [['sick', '2026-01-05'], ['vacation', '2027-08-02']])
    assert.equal(data.absences[1].note, 'Sommer')
    assert.ok(Array.isArray(data.notifications) && Array.isArray(data.swaps) && Array.isArray(data.sessions))
    assert.equal(JSON.stringify(data).includes('ben@muster.de'), false)
    assert.equal((await request('GET', '/v1/me/export')).statusCode, 401)

    // Löschfrist: Standard 24 Monate; nur Firmen-Admins dürfen sie ändern
    assert.equal(ok(await request('GET', `/v1/organizations/${org.id}`, undefined, admin)).absenceRetentionMonths, 24)
    assert.equal((await request('PATCH', `/v1/organizations/${org.id}`, { absenceRetentionMonths: 6 }, anna.token)).statusCode, 403)
    assert.equal((await request('PATCH', `/v1/organizations/${org.id}`, { absenceRetentionMonths: 0 }, admin)).statusCode, 400)
    assert.equal(ok(await request('PATCH', `/v1/organizations/${org.id}`, { absenceRetentionMonths: 6 }, admin)).absenceRetentionMonths, 6)
    // Mitte 2026: Krankmeldung vom Januar ist jünger als 6 Monate, im August älter
    assert.equal((await applyRetention(db, new Date('2026-07-06T12:00:00Z'))).absences, 0)
    assert.equal((await applyRetention(db, new Date('2026-07-08T12:00:00Z'))).absences, 1)
    assert.deepEqual(ok(await request('GET', '/v1/me/absences', undefined, anna.token)).map((a: any) => a.kind), ['vacation'])
    // Alte Benachrichtigungen verschwinden nach 180 Tagen
    assert.equal((await applyRetention(db, new Date(Date.now() + 179 * 86400_000))).notifications, 0)
    assert.ok((await applyRetention(db, new Date(Date.now() + 181 * 86400_000))).notifications >= 1)
    // Ohne Frist bleibt alles
    ok(await request('PATCH', `/v1/organizations/${org.id}`, { absenceRetentionMonths: null }, admin))
    assert.equal((await applyRetention(db, new Date('2035-01-01T00:00:00Z'))).absences, 0)

    // Protokoll: die Änderung der Frist ist nachvollziehbar
    const log = ok(await request('GET', `/v1/organizations/${org.id}/audit`, undefined, admin))
    assert.ok(log.some((e: any) => e.entity === 'organization' && e.data?.absenceRetentionMonths === 6))

    // Person entfernen: Abwesenheiten und Mitgliedschaften sind weg
    assert.equal((await request('DELETE', `/v1/organizations/${org.id}/users/${anna.id}`, undefined, admin)).statusCode, 204)
    assert.equal(Number((await db.query('SELECT count(*) FROM absences WHERE user_id = $1', [anna.id])).rows[0].count), 0)
    assert.equal(Number((await db.query('SELECT count(*) FROM team_members WHERE user_id = $1', [anna.id])).rows[0].count), 0)
  })

  test('Update: nur für System-Admins, Quelle wählen, genau einmal starten', async () => {
    const { org, sys, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    const mia = await joinTeam(org.id, team.id, admin, 'mia@muster.de', 'Mia')
    writeFileSync(unitFile, '')
    const calls = [
      ['GET', '/v1/system/update'],
      ['GET', '/v1/system/update/run'],
      ['POST', '/v1/system/update/check', {}],
      ['PUT', '/v1/system/update/source', { source: 'version' }],
      ['POST', '/v1/system/update/start', {}],
    ] as const
    for (const [method, path, payload] of calls) {
      for (const token of [admin, mia.token]) assert.equal((await request(method, path, payload, token)).statusCode, 403, path)
      assert.equal((await request(method, path, payload)).statusCode, 401, path)
    }
    const requested = join(updateDir, 'update-anfordern')
    assert.equal(existsSync(requested), false)
    assert.equal(existsSync(join(updateDir, 'update-quelle')), false)

    const before = ok(await request('GET', '/v1/system/update', undefined, sys))
    assert.deepEqual([before.source, before.available, before.result, before.run.status], ['main', false, null, 'none'])
    const checked = ok(await request('POST', '/v1/system/update/check', {}, sys))
    assert.equal(checked.available, true)
    assert.equal(checked.result.changes[0].url, 'https://github.com/beyerste/shifts/pull/68')
    assert.equal((await request('PUT', '/v1/system/update/source', { source: 'quatsch' }, sys)).statusCode, 400)
    const version = ok(await request('PUT', '/v1/system/update/source', { source: 'version' }, sys))
    assert.deepEqual([version.source, version.available, version.result.newer, version.result.release], ['version', false, true, 'v1.0.0'])

    assert.equal(ok(await request('POST', '/v1/system/update/start', { branch: 'böse' }, sys), 202).status, 'waiting')
    assert.equal(readFileSync(requested, 'utf8'), '', 'nichts aus der Anfrage landet in der Datei')
    assert.equal(ok(await request('POST', '/v1/system/update/start', {}, sys), 409).code, 'update_running')
    rmSync(requested)
    rmSync(unitFile)
    assert.equal(ok(await request('POST', '/v1/system/update/start', {}, sys), 409).code, 'update_not_installed')
    assert.equal(existsSync(requested), false)
    const log = (await db.query(`SELECT action, entity FROM audit_log WHERE entity LIKE 'update%' ORDER BY created_at`)).rows
    assert.deepEqual(log, [{ action: 'update', entity: 'update_source' }, { action: 'start', entity: 'update' }])
  })

  test('Eigene freie Tage und Feiertage des Teams', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Büro' }, admin), 201)
    ok(await request('POST', `/v1/organizations/${org.id}/custom-holidays`, { kind: 'extra', date: '2027-12-24', yearly: true, name: 'Heiligabend' }, admin), 201)
    ok(await request('POST', `/v1/organizations/${org.id}/custom-holidays`, { kind: 'suppress', holidayKey: 'corpus_christi', teamId: team.id }, admin), 201)
    const list = ok(await request('GET', `/v1/teams/${team.id}/holidays?year=2028`, undefined, admin))
    assert.equal(list.subdivision, 'DE-NW')
    assert.ok(list.holidays.some((h: any) => h.date === '2028-12-24' && h.name === 'Heiligabend'))
    assert.ok(!list.holidays.some((h: any) => h.key === 'corpus_christi'))
    ok(await request('PATCH', `/v1/teams/${team.id}`, { holidaySubdivision: 'DE-BE' }, admin))
    const berlin = ok(await request('GET', `/v1/teams/${team.id}/holidays?year=2027`, undefined, admin))
    assert.ok(berlin.holidays.some((h: any) => h.key === 'womens_day'))
  })

  test('Anmelden, Token erneuern, Passwort vergessen', async () => {
    const { admin } = await company()
    assert.equal((await request('POST', '/v1/auth/login', { email: 'olga@muster.de', password: 'falsch-falsch' })).statusCode, 401)
    const session = ok(await request('POST', '/v1/auth/login', { email: 'OLGA@muster.de', password: PASSWORD }))
    const refreshed = ok(await request('POST', '/v1/auth/refresh', { refreshToken: session.refreshToken }))
    assert.notEqual(refreshed.refreshToken, session.refreshToken)

    mails.length = 0
    ok(await request('POST', '/v1/auth/password/forgot', { email: 'olga@muster.de' }), 204)
    const token = linkToken(await waitForMail(), 'passwort')
    const reset = ok(await request('POST', '/v1/auth/password/reset', { token, password: 'Neues-Passwort-1' }))
    assert.ok(reset.accessToken)
    // Alle anderen Geräte sind abgemeldet
    assert.equal((await request('GET', '/v1/me', undefined, admin)).statusCode, 401)
  })

  test('Gesperrte Firma: keine Anmeldung', async () => {
    const { org, sys } = await company()
    ok(await request('PATCH', `/v1/organizations/${org.id}`, { blocked: true }, sys))
    const res = await request('POST', '/v1/auth/login', { email: 'olga@muster.de', password: PASSWORD })
    assert.equal(json(res).code, 'organization_blocked')
  })

  test('Microsoft: Einladung annehmen, danach anmelden; fremdes Konto nicht verbunden', async () => {
    const { org, admin } = await company()
    const team = ok(await request('POST', `/v1/organizations/${org.id}/teams`, { name: 'Leitstelle' }, admin), 201)
    mails.length = 0
    ok(await request('POST', `/v1/organizations/${org.id}/invitations`, { email: 'mia@muster.de', teamId: team.id }, admin), 201)
    const invitation = linkToken(await waitForMail(), 'einladung')
    assert.deepEqual(ok(await request('GET', '/v1/auth/providers')), { microsoft: true })

    const flow = async (mode: string, code: string, extra: object = {}, token?: string) => {
      const start = ok(await request('POST', '/v1/auth/microsoft/start', { mode, ...extra }, token))
      const state = new URL(start.url).searchParams.get('state')!
      const cb = await request('GET', `/v1/auth/microsoft/callback?code=${code}&state=${state}`)
      assert.equal(cb.statusCode, 302)
      return new URLSearchParams(new URL(cb.headers.location as string).hash.slice(1))
    }
    msIdentities.set('mia', { tenantId: 'tenant-1', subject: 'sub-mia', name: 'Mia Muster', email: 'mia@muster.de' })
    const back = await flow('invite', 'mia', { invitationToken: invitation })
    const session = ok(await request('POST', '/v1/auth/microsoft/complete', { result: back.get('ergebnis') }))
    assert.equal(session.user.displayName, 'Mia Muster')
    assert.deepEqual(session.user.providers, ['microsoft'])

    const login = await flow('login', 'mia')
    assert.ok(ok(await request('POST', '/v1/auth/microsoft/complete', { result: login.get('ergebnis') })).accessToken)

    // Gleiche E-Mail-Adresse, aber anderes Microsoft-Konto: kein Zugang (nie über die Adresse verbinden)
    msIdentities.set('fake', { tenantId: 'tenant-2', subject: 'sub-x', email: 'olga@muster.de' })
    assert.equal((await flow('login', 'fake')).get('fehler'), 'identity_not_linked')

    // Verbinden aus dem angemeldeten Konto
    const link = await flow('link', 'fake', {}, admin)
    ok(await request('POST', '/v1/auth/microsoft/complete', { result: link.get('ergebnis') }), 204)
    assert.deepEqual(ok(await request('GET', '/v1/me', undefined, admin)).user.providers.sort(), ['email', 'microsoft'])
  })
})
