PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS records (
  kind TEXT NOT NULL CHECK (kind IN ('task','category','settings')),
  id TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  version INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind,id)
);
CREATE TABLE IF NOT EXISTS changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  deleted INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS record_insert AFTER INSERT ON records BEGIN
  INSERT INTO changes(kind,id,data,version,deleted,updated_at)
  VALUES(new.kind,new.id,new.data,new.version,new.deleted,new.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS record_update AFTER UPDATE ON records BEGIN
  INSERT INTO changes(kind,id,data,version,deleted,updated_at)
  VALUES(new.kind,new.id,new.data,new.version,new.deleted,new.updated_at);
END;
CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  accepted INTEGER NOT NULL,
  applied INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO records(kind,id,data,updated_at) VALUES
 ('category','exam','{"name":"考试","color":"#515cc6"}',0),
 ('category','homework','{"name":"作业","color":"#aa681f"}',0),
 ('category','personal','{"name":"个人","color":"#35816a"}',0),
 ('category','other','{"name":"其他","color":"#757575"}',0);
