-- Manuelle Zuweisung einer Aufgabe an einem Tag durch Team-Admins (user_id NULL = bewusst offen)
CREATE TABLE task_assignments (
  task_id    uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  date       date NOT NULL,
  user_id    uuid REFERENCES users (id) ON DELETE SET NULL,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, date)
);
