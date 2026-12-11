-- This personal workspace is protected by the single ALLOWED_EMAIL Access policy.
-- owner additionally prevents materials being inherited when that email changes.
CREATE TABLE task_materials (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('file','link')),
  original_name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  object_key TEXT UNIQUE,
  url TEXT,
  created_at INTEGER NOT NULL,
  sort_order INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK(state IN ('pending','uploading','ready','deleting')),
  cleanup_after INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX materials_task ON task_materials(task_id, owner, state, sort_order);
CREATE INDEX materials_cleanup ON task_materials(state, cleanup_after);
CREATE TRIGGER task_materials_delete AFTER UPDATE OF deleted ON records
WHEN new.kind='task' AND new.deleted=1 BEGIN
  UPDATE task_materials SET state='deleting', version=version+1
  WHERE task_id=new.id;
END;
