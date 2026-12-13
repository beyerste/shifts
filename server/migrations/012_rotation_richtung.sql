-- Rotationsrichtung: vorwärts (A, B, C …) oder rückwärts (A, C, B …) durch die Reihenfolge
ALTER TABLE rotation_groups ADD COLUMN direction text NOT NULL DEFAULT 'forward' CHECK (direction IN ('forward', 'backward'));
