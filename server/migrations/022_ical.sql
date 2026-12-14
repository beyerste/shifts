-- Privater iCal-Link pro Person (Kalender-Abo); NULL = ausgeschaltet. Klartext, damit der Link jederzeit angezeigt werden kann.
ALTER TABLE users ADD COLUMN ical_token text UNIQUE;
