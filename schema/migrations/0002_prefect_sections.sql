BEGIN;
DO $$
DECLARE
  section_id_type TEXT;
  prefect_id_type TEXT;
BEGIN
  SELECT format_type(atttypid, atttypmod) INTO section_id_type
  FROM pg_attribute
  WHERE attrelid = 'sections'::regclass AND attname = 'id' AND NOT attisdropped;
  SELECT format_type(atttypid, atttypmod) INTO prefect_id_type
  FROM pg_attribute
  WHERE attrelid = 'prefects'::regclass AND attname = 'id' AND NOT attisdropped;

  EXECUTE format('ALTER TABLE prefects ADD COLUMN IF NOT EXISTS section_id %s REFERENCES sections(id)', section_id_type);
  EXECUTE format('ALTER TABLE sections ADD COLUMN IF NOT EXISTS head_prefect_id %s REFERENCES prefects(id)', prefect_id_type);
  EXECUTE format('ALTER TABLE sections ADD COLUMN IF NOT EXISTS co_head_prefect_id %s REFERENCES prefects(id)', prefect_id_type);

  IF EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='sections' AND column_name='head') THEN
    EXECUTE $sql$
      UPDATE sections SET head_prefect_id = (
        SELECT p.id FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.head))
          AND p.active=1 AND p.position IS NULL
        LIMIT 1
      )
      WHERE head IS NOT NULL AND (
        SELECT COUNT(*) FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.head))
          AND p.active=1 AND p.position IS NULL
      ) = 1
    $sql$;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='sections' AND column_name='co_head') THEN
    EXECUTE $sql$
      UPDATE sections SET co_head_prefect_id = (
        SELECT p.id FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.co_head))
          AND p.active=1 AND p.position IS NULL
        LIMIT 1
      )
      WHERE co_head IS NOT NULL AND (
        SELECT COUNT(*) FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.co_head))
          AND p.active=1 AND p.position IS NULL
      ) = 1
    $sql$;
  END IF;
END $$;

UPDATE prefects SET section_id = (
  SELECT s.id FROM sections s
  WHERE s.head_prefect_id = prefects.id OR s.co_head_prefect_id = prefects.id
  LIMIT 1
)
WHERE section_id IS NULL AND (
  SELECT COUNT(*) FROM sections s
  WHERE s.head_prefect_id = prefects.id OR s.co_head_prefect_id = prefects.id
) = 1;
COMMIT;
