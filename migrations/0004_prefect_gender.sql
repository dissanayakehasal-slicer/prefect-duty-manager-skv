ALTER TABLE prefects ADD COLUMN gender TEXT CHECK (gender IN ('M','F'));

INSERT INTO settings (key, value) VALUES ('school_name', 'Sujatha Vidyalaya')
ON CONFLICT(key) DO UPDATE SET value=excluded.value
WHERE trim(settings.value)='' OR lower(settings.value)='school';
