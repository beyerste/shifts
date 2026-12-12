-- Platzhalter: fiktive Teammitglieder ohne Anmeldung (z. B. für eine offene Stelle oder zum Ausprobieren).
-- Sie haben keine E-Mail und kein Passwort und lassen sich später durch eine echte Person ersetzen.
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN is_placeholder boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_placeholder_check CHECK (
  CASE WHEN is_placeholder
    THEN email IS NULL AND password_hash IS NULL AND organization_id IS NOT NULL AND NOT is_org_admin AND NOT is_system_admin
    ELSE email IS NOT NULL
  END
);

-- Einladung, die beim Annehmen einen Platzhalter ersetzt
ALTER TABLE invitations ADD COLUMN replaces_user_id uuid REFERENCES users (id) ON DELETE SET NULL;
