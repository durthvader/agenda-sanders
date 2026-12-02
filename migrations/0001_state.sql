CREATE TABLE agenda_metadata (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  write_token TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO agenda_metadata (id) VALUES (1);

CREATE TABLE agenda_records (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body)),
  PRIMARY KEY (collection, id)
);
