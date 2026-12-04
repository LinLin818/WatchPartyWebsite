CREATE TABLE IF NOT EXISTS rooms (
  id            VARCHAR(10) PRIMARY KEY,
  current_video VARCHAR(20),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS queue_items (
  id        SERIAL PRIMARY KEY,
  room_id   VARCHAR(10) NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  video_id  VARCHAR(20) NOT NULL,
  title     TEXT,
  added_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS queue_items_room_idx ON queue_items (room_id, id);

CREATE TABLE IF NOT EXISTS messages (
  id        SERIAL PRIMARY KEY,
  room_id   VARCHAR(10) NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  username  TEXT NOT NULL,
  body      TEXT NOT NULL,
  sent_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_room_idx ON messages (room_id, id);