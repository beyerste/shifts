-- Aufgaben: hängen an einer Schicht, an einer Rotationsgruppe (Personen) oder an einer Reihenfolge von Schichten.
-- Wer sie an einem Tag hat, berechnet die API wie den Plan; gespeichert werden nur Regeln und Erledigungen.
CREATE TABLE tasks (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id               uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  name                  text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description           text CHECK (char_length(description) <= 1000),
  weekdays              smallint NOT NULL DEFAULT 31 CHECK (weekdays BETWEEN 1 AND 127),
  valid_from            date NOT NULL,
  valid_to              date,
  on_holiday            text NOT NULL DEFAULT 'skip' CHECK (on_holiday IN ('skip', 'run')),
  requires_confirmation boolean NOT NULL DEFAULT false,
  target                text NOT NULL CHECK (target IN ('shift', 'rotation', 'shift_rotation')),
  shift_id              uuid REFERENCES shifts (id) ON DELETE SET NULL,
  rotation_group_id     uuid REFERENCES rotation_groups (id) ON DELETE SET NULL,
  shift_ids             uuid[] NOT NULL DEFAULT '{}',
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX tasks_team_idx ON tasks (team_id);

-- Erledigt-Haken für Aufgaben mit Bestätigung
CREATE TABLE task_completions (
  task_id    uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  date       date NOT NULL,
  user_id    uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, date)
);
