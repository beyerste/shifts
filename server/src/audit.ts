import type { Db } from './db.ts'

/** Protokoll aller Admin-Änderungen (Datenschutz, Nachvollziehbarkeit) */
export async function audit(
  db: Db,
  entry: { organizationId: string | null; actorId: string; action: string; entity: string; entityId?: string | null; data?: unknown },
): Promise<void> {
  await db.query(
    'INSERT INTO audit_log (organization_id, actor_id, action, entity, entity_id, data) VALUES ($1, $2, $3, $4, $5, $6)',
    [entry.organizationId, entry.actorId, entry.action, entry.entity, entry.entityId ?? null, entry.data === undefined ? null : JSON.stringify(entry.data)],
  )
}
