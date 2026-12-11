-- Resume bounded orphan scans without keeping a growing in-memory object list.
CREATE TABLE materials_maintenance (id TEXT PRIMARY KEY, cursor TEXT);
