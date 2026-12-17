ALTER TABLE prefects ADD COLUMN class TEXT;
UPDATE prefects SET class = (
  SELECT name FROM sections WHERE sections.id = prefects.section_id
) WHERE section_id IS NOT NULL;
UPDATE prefects SET section_id = NULL;
