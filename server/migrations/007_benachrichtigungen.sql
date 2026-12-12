-- Benachrichtigungen: jede Nachricht steht in der Liste der Person (in der App), die E-Mail läuft über eine
-- Warteschlange in der Datenbank. Mehrere API-Server holen sich Arbeit mit FOR UPDATE SKIP LOCKED.
CREATE TABLE notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event          text NOT NULL,
  data           jsonb NOT NULL DEFAULT '{}',
  -- verhindert doppelte Nachrichten, z. B. zwei Erinnerungen an denselben Einsatz
  dedupe_key     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  read_at        timestamptz,
  email_status   text NOT NULL DEFAULT 'none' CHECK (email_status IN ('none', 'pending', 'sent', 'failed')),
  email_attempts integer NOT NULL DEFAULT 0,
  email_next_at  timestamptz NOT NULL DEFAULT now(),
  email_error    text,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_email_idx ON notifications (email_next_at) WHERE email_status = 'pending';

-- Einstellungen pro Person. Ohne Zeile gelten die Standardwerte (alle Anlässe per E-Mail, keine Erinnerung).
CREATE TABLE notification_prefs (
  user_id               uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  -- Anlass → 'email' | 'off'
  channels              jsonb NOT NULL DEFAULT '{}',
  -- Erinnerung an kommende Schichten: so viele Minuten vorher, NULL = aus
  upcoming_lead_minutes integer CHECK (upcoming_lead_minutes BETWEEN 15 AND 2880),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
