CREATE TABLE IF NOT EXISTS rooms (
  id            VARCHAR(10) PRIMARY KEY,
  current_video VARCHAR(20),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
