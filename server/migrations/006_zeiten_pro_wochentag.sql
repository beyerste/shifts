-- Abweichende Arbeitszeiten pro Wochentag: Liste aus {weekday (0 = Montag … 6 = Sonntag), startTime, endTime}.
-- Tage ohne Eintrag nutzen start_time/end_time der Schicht.
ALTER TABLE shifts ADD COLUMN day_times jsonb NOT NULL DEFAULT '[]';
