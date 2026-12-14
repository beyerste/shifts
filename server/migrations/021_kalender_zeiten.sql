-- Kalender: optionale Anfangs- und Endzeit; ohne Anfangszeit gilt der Eintrag ganztägig
ALTER TABLE calendar_entries ADD COLUMN start_time time, ADD COLUMN end_time time;
ALTER TABLE calendar_entries ADD CHECK (end_time IS NULL OR start_time IS NOT NULL);
