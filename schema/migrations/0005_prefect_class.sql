BEGIN;
ALTER TABLE prefects ADD COLUMN IF NOT EXISTS class TEXT;
UPDATE prefects p
SET class = s.name
FROM sections s
WHERE s.id = p.section_id AND p.class IS NULL;
ALTER TABLE prefects DROP COLUMN IF EXISTS section_id;
COMMIT;
