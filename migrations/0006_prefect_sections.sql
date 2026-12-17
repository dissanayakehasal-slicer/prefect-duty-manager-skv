ALTER TABLE prefects ADD COLUMN section_id TEXT REFERENCES sections(id);
ALTER TABLE sections ADD COLUMN head_prefect_id TEXT REFERENCES prefects(id);
ALTER TABLE sections ADD COLUMN co_head_prefect_id TEXT REFERENCES prefects(id);

UPDATE sections SET head_prefect_id = (
  SELECT p.id FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.head))
    AND p.active=1 AND p.position IS NULL
  LIMIT 1
)
WHERE head IS NOT NULL AND (
  SELECT COUNT(*) FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.head))
    AND p.active=1 AND p.position IS NULL
) = 1;

UPDATE sections SET co_head_prefect_id = (
  SELECT p.id FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.co_head))
    AND p.active=1 AND p.position IS NULL
  LIMIT 1
)
WHERE co_head IS NOT NULL AND (
  SELECT COUNT(*) FROM prefects p WHERE lower(trim(p.full_name)) = lower(trim(sections.co_head))
    AND p.active=1 AND p.position IS NULL
) = 1;

UPDATE prefects SET section_id = (
  SELECT s.id FROM sections s
  WHERE s.head_prefect_id = prefects.id OR s.co_head_prefect_id = prefects.id
  LIMIT 1
)
WHERE section_id IS NULL AND (
  SELECT COUNT(*) FROM sections s
  WHERE s.head_prefect_id = prefects.id OR s.co_head_prefect_id = prefects.id
) = 1;
