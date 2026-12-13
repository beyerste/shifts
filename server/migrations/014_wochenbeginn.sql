-- Mit welchem Wochentag die Wochenansicht beginnt (0 = Montag … 6 = Sonntag)
ALTER TABLE teams ADD COLUMN week_start smallint NOT NULL DEFAULT 0 CHECK (week_start BETWEEN 0 AND 6);
