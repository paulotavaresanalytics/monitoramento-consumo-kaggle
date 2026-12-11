-- Esquema do coletor (Cloudflare D1). Aplique com: npm run worker:db
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  kernel_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('interactive', 'batch')),
  accelerator TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  last_seen INTEGER NOT NULL,
  last_sample_at INTEGER,
  source TEXT NOT NULL DEFAULT 'live'
);
CREATE INDEX IF NOT EXISTS runs_started ON runs (started_at);
CREATE INDEX IF NOT EXISTS runs_open ON runs (ended_at);

-- Uma linha por leitura de CPU/RAM (sessão interativa ou repórter do notebook). Retenção curta.
CREATE TABLE IF NOT EXISTS samples (
  t INTEGER NOT NULL,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  dt REAL NOT NULL,
  cpu_core_s REAL NOT NULL,
  ram_byte_s REAL NOT NULL,
  cpu_pct REAL NOT NULL,
  ram_pct REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS samples_t ON samples (t);

-- Totais por dia local (para a semana da cota). Poucas linhas por dia.
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  cpu_core_s REAL NOT NULL DEFAULT 0,
  ram_byte_s REAL NOT NULL DEFAULT 0,
  measured_s REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, title)
);

-- Credenciais do Firebase por sessão (vencem em ~50 min e são apagadas quando a sessão acaba).
CREATE TABLE IF NOT EXISTS creds (
  run_id TEXT PRIMARY KEY,
  id_token TEXT NOT NULL,
  session_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Último estado (cota, sessões, uso ao vivo) como JSON, e cursores.
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
