-- Datenschutz: Frist in Monaten, nach der beendete Abwesenheiten (Urlaub, Krankheit) gelöscht werden.
-- NULL = nie löschen. Standard: 24 Monate.
ALTER TABLE organizations ADD COLUMN absence_retention_months smallint DEFAULT 24 CHECK (absence_retention_months BETWEEN 1 AND 120);
