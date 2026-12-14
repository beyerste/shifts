-- Bürozeiten des Teams: Liste der offenen Wochentage mit Zeiten [{weekday, startTime, endTime}]; leer = nicht festgelegt
ALTER TABLE teams ADD COLUMN office_hours jsonb NOT NULL DEFAULT '[]';
