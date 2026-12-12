-- Wöchentliche Rotationen: an welchem Wochentag gewechselt wird (0 = Montag … 6 = Sonntag)
ALTER TABLE rotation_groups ADD COLUMN change_weekday smallint NOT NULL DEFAULT 0 CHECK (change_weekday BETWEEN 0 AND 6);
