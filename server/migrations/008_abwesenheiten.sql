-- Urlaub und Krankheit. Gespeichert wird nur von–bis, nie ein Grund (Gesundheitsdaten, Art. 9 DSGVO).
CREATE TABLE absences (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('vacation', 'sick')),
  start_date      date NOT NULL,
  end_date        date NOT NULL CHECK (end_date >= start_date),
  -- Urlaub: requested → approved | rejected; Krankheit ist sofort approved. cancelled = zurückgenommen
  status          text NOT NULL CHECK (status IN ('requested', 'approved', 'rejected', 'cancelled')),
  -- Bemerkung zum Urlaubsantrag (nie bei Krankheit)
  note            text CHECK (note IS NULL OR (char_length(note) <= 500 AND kind = 'vacation')),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX absences_user_idx ON absences (user_id, start_date);
CREATE INDEX absences_org_idx ON absences (organization_id, end_date);

-- Urlaub braucht die Freigabe in jedem Team der Person
CREATE TABLE absence_approvals (
  absence_id uuid NOT NULL REFERENCES absences (id) ON DELETE CASCADE,
  team_id    uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at timestamptz,
  PRIMARY KEY (absence_id, team_id)
);
CREATE INDEX absence_approvals_team_idx ON absence_approvals (team_id, status);
