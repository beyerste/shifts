-- Einladungslink auch nach dem Versand anzeigen: Token der offenen Einladung aufheben
-- (wird beim Annehmen gelöscht).
ALTER TABLE invitations ADD COLUMN token text;
