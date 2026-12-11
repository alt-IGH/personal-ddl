import { SCHEMA_VERSION, keyOf, validateRecord } from './model.js';
export function exportBackup(records) {
  return { app: 'DDL', schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), records: structuredClone(records) };
}
export function parseBackup(text) {
  if (text.length > 20_000_000) throw new Error('备份文件不能超过 20 MB');
  let backup;
  try { backup = JSON.parse(text); } catch { throw new Error('文件不是有效 JSON'); }
  if (backup.app !== 'DDL' || backup.schemaVersion !== SCHEMA_VERSION || !Array.isArray(backup.records) || backup.records.length > 20000) throw new Error('不支持的备份格式或版本');
  const keys = new Set();
  for (const record of backup.records) {
    if (typeof record.deleted !== 'boolean') throw new Error('备份记录缺少删除状态');
    validateRecord(record.kind, record.id, record.data, record.deleted);
    if (keys.has(keyOf(record))) throw new Error('备份含重复记录');
    keys.add(keyOf(record));
  }
  return backup;
}
export function importPlan(backup, existing, includeSettings = false) {
  // Existing IDs, including tombstones, are never overwritten. Conflicting IDs
  // are copied and category/series links are remapped consistently.
  const map = new Map(existing.map(r => [keyOf(r), r])), ids = new Map();
  const records = backup.records.filter(r => !r.deleted && (includeSettings || r.kind !== 'settings'));
  for (const r of records) {
    if (r.kind === 'settings') continue;
    const old = map.get(keyOf(r));
    if (!old || old.deleted || JSON.stringify(old.data) !== JSON.stringify(r.data)) ids.set(keyOf(r), old ? crypto.randomUUID() : r.id);
  }
  const copiedSeries = new Map();
  for (const r of records) if (r.kind === 'task' && ids.has(keyOf(r)) && ids.get(keyOf(r)) !== r.id) {
    if (!copiedSeries.has(r.data.seriesId)) copiedSeries.set(r.data.seriesId, crypto.randomUUID());
  }
  for (const r of records) if (r.kind === 'task' && ids.has(keyOf(r)) && copiedSeries.has(r.data.seriesId)) {
    const series = copiedSeries.get(r.data.seriesId);
    ids.set(keyOf(r), r.data.occurrence === 0 ? series : `${series}:${r.data.occurrence}`);
  }
  return records.flatMap(r => {
    if (r.kind === 'settings') {
      const old = map.get(keyOf(r));
      return [{ kind: r.kind, id: r.id, baseVersion: old?.version || 0, data: r.data, deleted: false }];
    }
    const id = ids.get(keyOf(r));
    if (!id) return [];
    const data = structuredClone(r.data);
    if (r.kind === 'task') {
      data.category = ids.get(`category/${data.category}`) || data.category;
      data.seriesId = copiedSeries.get(data.seriesId) || ids.get(`task/${data.seriesId}`) || data.seriesId;
    }
    return [{ kind: r.kind, id, baseVersion: 0, data, deleted: false }];
  });
}
