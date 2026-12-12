-- Schichten, Rotationen, eigene Feiertage, manuelle Planänderungen (Regeln: docs/planregeln.md)

-- Eigene freie Tage (extra) oder ausgeblendete gesetzliche Feiertage (suppress), für die Firma oder ein Team.
CREATE TABLE custom_holidays (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  team_id         uuid REFERENCES teams (id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('extra', 'suppress')),
  -- extra: Datum und Name; jährlich = jedes Jahr am selben Tag (z. B. Heiligabend)
  date            date,
  yearly          boolean NOT NULL DEFAULT false,
  name            text CHECK (char_length(name) BETWEEN 1 AND 100),
  -- suppress: Schlüssel des gesetzlichen Feiertags, z. B. corpus_christi
  holiday_key     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'extra' AND date IS NOT NULL AND name IS NOT NULL) OR (kind = 'suppress' AND holiday_key IS NOT NULL))
);
CREATE INDEX custom_holidays_organization_idx ON custom_holidays (organization_id);

CREATE TABLE rotation_groups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id       uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  -- day = Einsatztage der Schicht, week = Kalenderwochen, holiday = Feiertage (für Feiertagsschichten)
  period_unit   text NOT NULL CHECK (period_unit IN ('day', 'week', 'holiday')),
  period_length smallint NOT NULL DEFAULT 1 CHECK (period_length BETWEEN 1 AND 52),
  start_date    date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rotation_groups_team_idx ON rotation_groups (team_id);

-- Reihenfolge der Personen ab einem Stichtag. Der erste Abschnitt beginnt am Startdatum der Gruppe.
CREATE TABLE rotation_segments (
  group_id   uuid NOT NULL REFERENCES rotation_groups (id) ON DELETE CASCADE,
  valid_from date NOT NULL,
  user_ids   uuid[] NOT NULL CHECK (cardinality(user_ids) >= 1),
  PRIMARY KEY (group_id, valid_from)
);

CREATE TABLE shifts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id           uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  color             text NOT NULL DEFAULT '#3b6ea5' CHECK (color ~ '^#[0-9a-f]{6}$'),
  kind              text NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'holiday')),
  start_time        time NOT NULL,
  end_time          time NOT NULL,
  -- Bit 0 = Montag … Bit 6 = Sonntag (nur normale Schichten)
  weekdays          smallint NOT NULL DEFAULT 31 CHECK (weekdays BETWEEN 0 AND 127),
  -- [{"minutes": 30}] oder [{"minutes": 30, "start": "12:00"}]
  breaks            jsonb NOT NULL DEFAULT '[]',
  valid_from        date NOT NULL,
  valid_to          date,
  is_critical       boolean NOT NULL DEFAULT false,
  -- nur im Feiertagsmodus „pro Schicht“
  on_holiday        text NOT NULL DEFAULT 'skip' CHECK (on_holiday IN ('skip', 'run')),
  -- nur Feiertagsschichten
  holiday_scope     text NOT NULL DEFAULT 'all' CHECK (holiday_scope IN ('all', 'selected')),
  holiday_keys      text[] NOT NULL DEFAULT '{}',
  holiday_works     boolean NOT NULL DEFAULT true,
  assignment        text NOT NULL CHECK (assignment IN ('fixed', 'rotation', 'shift', 'none')),
  user_id           uuid REFERENCES users (id) ON DELETE SET NULL,
  rotation_group_id uuid REFERENCES rotation_groups (id) ON DELETE SET NULL,
  source_shift_id   uuid REFERENCES shifts (id) ON DELETE SET NULL,
  rotation_offset   smallint NOT NULL DEFAULT 0,
  sort              integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CHECK (assignment <> 'shift' OR kind = 'holiday')
);
CREATE INDEX shifts_team_idx ON shifts (team_id);

-- Abweichungen vom berechneten Plan. Etappe 2: manuelle Änderung durch Team-Admins.
-- Später kommen Tausch (swap) und Vertretung (cover) dazu.
CREATE TABLE plan_overrides (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id    uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  shift_id   uuid NOT NULL REFERENCES shifts (id) ON DELETE CASCADE,
  date       date NOT NULL,
  reason     text NOT NULL CHECK (reason IN ('manual', 'swap', 'cover')),
  -- NULL = an diesem Tag niemand (Schicht entfällt bzw. ist unbesetzt)
  user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shift_id, date, reason)
);
CREATE INDEX plan_overrides_team_idx ON plan_overrides (team_id, date);
