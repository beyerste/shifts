-- Kalender: Informationen an einzelnen Tagen, für die ganze Firma (team_id NULL) oder ein Team
CREATE TABLE calendar_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  team_id         uuid REFERENCES teams (id) ON DELETE CASCADE,
  date_from       date NOT NULL,
  date_to         date NOT NULL,
  title           text NOT NULL,
  note            text,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (date_to >= date_from)
);
CREATE INDEX calendar_entries_org_idx ON calendar_entries (organization_id, date_to);
CREATE INDEX calendar_entries_team_idx ON calendar_entries (team_id) WHERE team_id IS NOT NULL;
