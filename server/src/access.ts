import type { Db } from './db.ts'
import { problems } from './problem.ts'

/** Wer die Anfrage stellt, mit aktuellem Stand aus der Datenbank */
export type Actor = {
  userId: string
  sessionId: string
  organizationId: string | null
  systemAdmin: boolean
  orgAdmin: boolean
}

export type TeamRow = {
  id: string
  organization_id: string
  name: string
  color: string
  holiday_subdivision: string | null
  holiday_mode: 'holiday_shifts' | 'off' | 'regular' | 'per_shift'
  workdays: number
  week_start: number
  office_hours: { weekday: number; startTime: string; endTime: string }[]
  sick_report_policy: 'self_and_admins' | 'members' | 'admins'
  created_at: Date
}

export type TeamAccess = { team: TeamRow; admin: boolean; member: boolean }

export async function loadActor(db: Db, userId: string, sessionId: string): Promise<Actor | undefined> {
  const { rows } = await db.query<{ organization_id: string | null; is_system_admin: boolean; is_org_admin: boolean; blocked: boolean }>(
    `SELECT u.organization_id, u.is_system_admin, u.is_org_admin, o.blocked_at IS NOT NULL AS blocked
     FROM users u LEFT JOIN organizations o ON o.id = u.organization_id WHERE u.id = $1`,
    [userId],
  )
  const row = rows[0]
  if (!row) return undefined
  if (row.blocked) throw problems.organizationBlocked()
  return { userId, sessionId, organizationId: row.organization_id, systemAdmin: row.is_system_admin, orgAdmin: row.is_org_admin }
}

export function requireSystemAdmin(actor: Actor): void {
  if (!actor.systemAdmin) throw problems.forbidden()
}

/** Firmen-Admin dieser Firma */
export function requireOrgAdmin(actor: Actor, organizationId: string): void {
  if (actor.organizationId !== organizationId) throw problems.notFound()
  if (!actor.orgAdmin) throw problems.forbidden()
}

/** Mitglied der Firma (oder System-Admin für die Grunddaten) */
export function requireOrgMember(actor: Actor, organizationId: string): void {
  if (actor.organizationId !== organizationId) throw problems.notFound()
}

/**
 * Zugriff auf ein Team: Sehen dürfen Mitglieder und Firmen-Admins, ändern Team-Admins und Firmen-Admins.
 * Teams anderer Firmen gibt es aus Sicht der Anfrage nicht (404).
 */
export async function teamAccess(db: Db, actor: Actor, teamId: string, need: 'view' | 'admin' = 'view'): Promise<TeamAccess> {
  const { rows } = await db.query<TeamRow & { is_admin: boolean | null }>(
    `SELECT t.*, m.is_admin FROM teams t LEFT JOIN team_members m ON m.team_id = t.id AND m.user_id = $2 WHERE t.id = $1`,
    [teamId, actor.userId],
  )
  const row = rows[0]
  if (!row || row.organization_id !== actor.organizationId) throw problems.notFound()
  const member = row.is_admin !== null
  const admin = actor.orgAdmin || row.is_admin === true
  if (!member && !actor.orgAdmin) throw problems.notFound()
  if (need === 'admin' && !admin) throw problems.forbidden()
  const { is_admin: _ignored, ...team } = row
  return { team, admin, member }
}
