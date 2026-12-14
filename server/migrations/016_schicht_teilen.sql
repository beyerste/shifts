-- „Dieselbe Person wie eine andere Schicht“ gibt es jetzt auch bei normalen Schichten (Schicht teilen)
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'shifts'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%kind = ''holiday''%'
  LOOP
    EXECUTE format('ALTER TABLE shifts DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
