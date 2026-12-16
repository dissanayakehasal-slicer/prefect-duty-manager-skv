-- Fictional demo records only. Do not use this sample data as live student data.
INSERT INTO sections (id,name,head,co_head) VALUES
  ('demo-science','Science','Sample Section Head','Sample Co-head'),
  ('demo-arts','Arts','Sample Section Head','Sample Co-head')
ON CONFLICT(id) DO NOTHING;

INSERT INTO prefects (id,full_name,grade,gender,class,section_id,position,active) VALUES
  ('demo-prefect-1','Sample Prefect One',13,'M','A','demo-science','head',1),
  ('demo-prefect-2','Sample Prefect Two',13,'F','B','demo-arts','games_captain',1),
  ('demo-prefect-3','Sample Prefect Three',12,'F','A','demo-science',NULL,1),
  ('demo-prefect-4','Sample Prefect Four',11,'M','B','demo-arts',NULL,1)
ON CONFLICT(id) DO NOTHING;

INSERT INTO venues (id,name,section_id,grade,min_prefects,max_prefects,active) VALUES
  ('demo-venue-1','Sample Main Gate',NULL,NULL,1,2,1),
  ('demo-venue-2','Sample Science Block','demo-science',9,1,2,1),
  ('demo-venue-3','Sample Arts Block','demo-arts',8,1,2,1)
ON CONFLICT(id) DO NOTHING;
