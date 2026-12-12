-- Farbe einer Person im Team (für den Plan). NULL = automatisch aus einer festen Palette.
ALTER TABLE team_members ADD COLUMN color text CHECK (color ~ '^#[0-9a-f]{6}$');
