CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  folder TEXT NOT NULL DEFAULT '/',
  provider TEXT NOT NULL CHECK (provider IN ('r2', 'b2')),
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  tags TEXT NOT NULL DEFAULT '[]',
  is_public INTEGER NOT NULL DEFAULT 1,
  downloads INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_files_folder_status ON files (folder, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_files_provider_status ON files (provider, status);
CREATE INDEX IF NOT EXISTS idx_files_name ON files (name);

CREATE TABLE IF NOT EXISTS folders (
  path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent TEXT NOT NULL DEFAULT '/',
  created_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO folders (path, name, parent, created_at)
VALUES ('/', 'Root', '/', 0);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT 'read,write,delete',
  last_used_at INTEGER,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys (key_hash);

-- Zalo "My Documents" style quick notes, links, prompts, code & file messages
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'link', 'prompt', 'code')),
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  file_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_pinned_created ON notes (pinned DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_kind ON notes (kind);
