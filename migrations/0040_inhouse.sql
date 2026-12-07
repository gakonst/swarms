CREATE TABLE IF NOT EXISTS swarm_kv (
  swarm TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (swarm, key)
);

CREATE TABLE IF NOT EXISTS swarm_objects (
  swarm TEXT NOT NULL,
  key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  body TEXT NOT NULL,
  size INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (swarm, key)
);

CREATE TABLE IF NOT EXISTS swarm_repos (
  swarm TEXT NOT NULL,
  name TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  head TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (swarm, name)
);

CREATE TABLE IF NOT EXISTS swarm_commits (
  swarm TEXT NOT NULL,
  repo TEXT NOT NULL,
  sha TEXT NOT NULL,
  message TEXT NOT NULL,
  parents TEXT NOT NULL DEFAULT '[]',
  files TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (swarm, repo, sha)
);

CREATE TABLE IF NOT EXISTS swarm_sandboxes (
  id TEXT PRIMARY KEY,
  swarm TEXT NOT NULL,
  template TEXT NOT NULL,
  domain TEXT NOT NULL,
  access_token TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ended_at INTEGER,
  status TEXT NOT NULL DEFAULT 'running'
);

CREATE INDEX IF NOT EXISTS idx_swarm_sandboxes_swarm ON swarm_sandboxes (swarm, started_at DESC);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  member_budget INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS team_members (
  team TEXT NOT NULL,
  member TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  budget INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (team, member)
);

CREATE TABLE IF NOT EXISTS swarm_deposits (
  hash TEXT NOT NULL,
  log_idx INTEGER NOT NULL,
  swarm TEXT NOT NULL,
  sender TEXT NOT NULL,
  token TEXT NOT NULL,
  amount_micro TEXT NOT NULL,
  tag TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (hash, log_idx)
);

CREATE INDEX IF NOT EXISTS idx_swarm_deposits_swarm ON swarm_deposits (swarm, created_at DESC);

CREATE TABLE IF NOT EXISTS swarm_backings (
  id TEXT PRIMARY KEY,
  swarm TEXT NOT NULL,
  backer TEXT NOT NULL,
  key_addr TEXT NOT NULL,
  limit_micro TEXT NOT NULL,
  spent_micro TEXT NOT NULL DEFAULT '0',
  expires_at INTEGER,
  ended INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_swarm_backings_swarm ON swarm_backings (swarm);

CREATE TABLE IF NOT EXISTS swarm_hands (
  swarm TEXT NOT NULL,
  name TEXT NOT NULL,
  token TEXT NOT NULL,
  cap_usd REAL,
  connected INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (swarm, name)
);

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  swarm TEXT,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
