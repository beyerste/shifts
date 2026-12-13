-- Reihenfolge der Aufgaben, vom Team-Admin per Drag & Drop festgelegt
ALTER TABLE tasks ADD COLUMN sort integer NOT NULL DEFAULT 0;
