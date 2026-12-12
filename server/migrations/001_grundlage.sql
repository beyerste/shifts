-- Firmen, Konten, Anmeldung, Einladungen, Teams

CREATE TABLE organizations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  timezone            text NOT NULL DEFAULT 'Europe/Berlin',
  locale              text NOT NULL DEFAULT 'de' CHECK (locale IN ('de', 'en')),
  holiday_country     text NOT NULL DEFAULT 'DE',
  holiday_subdivision text,
  color_primary       text CHECK (color_primary ~ '^#[0-9a-f]{6}$'),
  color_accent        text CHECK (color_accent ~ '^#[0-9a-f]{6}$'),
  blocked_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Logos liegen in der Datenbank (klein, ändern sich selten, gehen mit in die Sicherung).
CREATE TABLE organization_logos (
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  variant         text NOT NULL CHECK (variant IN ('light', 'dark')),
  content_type    text NOT NULL,
  data            bytea NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, variant)
);

-- Eine Person gehört zu genau einer Firma; nur System-Admins haben keine.
CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations (id) ON DELETE CASCADE,
  email           text NOT NULL,
  password_hash   text,
  display_name    text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 60),
  locale          text CHECK (locale IN ('de', 'en')),
  is_system_admin boolean NOT NULL DEFAULT false,
  is_org_admin    boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (organization_id IS NOT NULL OR is_system_admin),
  CHECK (organization_id IS NOT NULL OR NOT is_org_admin)
);
-- E-Mail-Adressen werden klein geschrieben gespeichert, jede gibt es nur einmal.
CREATE UNIQUE INDEX users_email_key ON users (email);
CREATE INDEX users_organization_idx ON users (organization_id);

-- Anmeldung über Microsoft: "subject" ist die feste Kennung bei Microsoft (zusammen mit dem Mandanten).
CREATE TABLE user_identities (
  provider   text NOT NULL CHECK (provider IN ('microsoft')),
  tenant_id  text NOT NULL,
  subject    text NOT NULL,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, tenant_id, subject)
);
CREATE INDEX user_identities_user_idx ON user_identities (user_id);

-- Eine Zeile pro angemeldetem Gerät. Gespeichert wird nur der SHA-256 des Refresh-Tokens (wie bei Pfadra).
CREATE TABLE sessions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  refresh_hash          bytea NOT NULL UNIQUE,
  previous_refresh_hash bytea,
  client                text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  last_used_at          timestamptz NOT NULL DEFAULT now(),
  rotated_at            timestamptz,
  expires_at            timestamptz NOT NULL,
  revoked_at            timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_previous_idx ON sessions (previous_refresh_hash) WHERE previous_refresh_hash IS NOT NULL;

-- Link zum Setzen bzw. Zurücksetzen des Passworts (auch für neue System-Admins von der Kommandozeile).
CREATE TABLE password_resets (
  token_hash bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email      text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id);

CREATE TABLE teams (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name                text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  color               text NOT NULL DEFAULT '#3b6ea5' CHECK (color ~ '^#[0-9a-f]{6}$'),
  -- leer = Region der Firma
  holiday_subdivision text,
  holiday_mode        text NOT NULL DEFAULT 'holiday_shifts'
                      CHECK (holiday_mode IN ('holiday_shifts', 'off', 'regular', 'per_shift')),
  -- Arbeitstage für die Urlaubszählung, Bit 0 = Montag … Bit 6 = Sonntag (Standard Mo–Fr)
  workdays            smallint NOT NULL DEFAULT 31 CHECK (workdays BETWEEN 1 AND 127),
  sick_report_policy  text NOT NULL DEFAULT 'members'
                      CHECK (sick_report_policy IN ('self_and_admins', 'members', 'admins')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX teams_organization_idx ON teams (organization_id);

-- Admin-Rolle und Einteilung sind getrennt: Ein Team-Admin muss keine Schichten haben.
CREATE TABLE team_members (
  team_id      uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  is_admin     boolean NOT NULL DEFAULT false,
  is_scheduled boolean NOT NULL DEFAULT true,
  joined_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user_idx ON team_members (user_id);

-- Einladung per E-Mail. Nur der Hash des Tokens wird gespeichert.
CREATE TABLE invitations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  email           text NOT NULL,
  org_admin       boolean NOT NULL DEFAULT false,
  team_id         uuid REFERENCES teams (id) ON DELETE CASCADE,
  team_admin      boolean NOT NULL DEFAULT false,
  team_scheduled  boolean NOT NULL DEFAULT true,
  token_hash      bytea NOT NULL UNIQUE,
  invited_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  accepted_at     timestamptz
);
CREATE INDEX invitations_organization_idx ON invitations (organization_id);

-- Anmeldung mit Microsoft über den Browser: Zustand zwischen Start, Rückkehr von Microsoft und Abschluss.
CREATE TABLE oauth_states (
  state           text PRIMARY KEY,
  nonce           text NOT NULL,
  code_verifier   text NOT NULL,
  mode            text NOT NULL CHECK (mode IN ('login', 'invite', 'link')),
  user_id         uuid REFERENCES users (id) ON DELETE CASCADE,
  invitation_hash bytea,
  client          text,
  -- nach der Rückkehr: einmaliger Code, den die Webseite gegen eine Sitzung tauscht
  result_hash     bytea UNIQUE,
  result_user_id  uuid REFERENCES users (id) ON DELETE CASCADE,
  expires_at      timestamptz NOT NULL
);

-- Wer hat wann was geändert (Datenschutz: Nachvollziehbarkeit von Admin-Änderungen)
CREATE TABLE audit_log (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid REFERENCES organizations (id) ON DELETE CASCADE,
  actor_id        uuid REFERENCES users (id) ON DELETE SET NULL,
  action          text NOT NULL,
  entity          text NOT NULL,
  entity_id       text,
  data            jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_organization_idx ON audit_log (organization_id, created_at DESC);
