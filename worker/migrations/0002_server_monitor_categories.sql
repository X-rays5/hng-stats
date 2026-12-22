ALTER TABLE server_samples ADD COLUMN label TEXT;
ALTER TABLE server_samples ADD COLUMN ip TEXT;
ALTER TABLE server_samples ADD COLUMN country TEXT;
ALTER TABLE server_samples ADD COLUMN country_code TEXT;
ALTER TABLE server_samples ADD COLUMN http_status INTEGER;
ALTER TABLE server_samples ADD COLUMN details_json TEXT;
