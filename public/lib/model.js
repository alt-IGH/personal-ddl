import { validZone, nextDeadline, zonedParts } from './time.js';
import { validateDisplay } from './settings.js';
export const SCHEMA_VERSION = 1;
export const DEFAULT_CATEGORIES = [
  ['exam', '考试', '#515cc6'], ['homework', '作业', '#aa681f'], ['personal', '个人', '#35816a'], ['other', '其他', '#757575']
].map(([id, name, color]) => ({ kind: 'category', id, data: { name, color }, version: 1, deleted: false }));
export const keyOf = r => `${r.kind}/${r.id}`;
export function chunkChanges(changes) {
  const batches = []; let batch = [], bytes = 2;
  for (const change of changes) {
    const size = new TextEncoder().encode(JSON.stringify(change)).byteLength + 1;
    if (size > 850000) throw new Error('单条记录过大');
    if (batch.length && (batch.length >= 50 || bytes + size > 850000)) { batches.push(batch); batch = []; bytes = 2; }
    batch.push(change); bytes += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}
export function validateRecord(kind, id, data, deleted = false) {
  if (!['task', 'category', 'settings'].includes(kind) || typeof id !== 'string' || !/^[a-zA-Z0-9:_-]{1,150}$/.test(id)) throw new Error('数据标识无效');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('记录必须为对象');
  if (deleted) return;
  const str = (v, n) => typeof v === 'string' && v.length <= n;
  const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
  if (kind === 'category') {
    if (!str(data.name, 60) || !data.name.trim() || !/^#[0-9a-f]{6}$/i.test(data.color)) throw new Error('分类名称或颜色无效');
  } else if (kind === 'task') {
    if (!str(data.title, 300) || !data.title.trim() || !str(data.notes, 20000) || !(data.category === null || str(data.category, 150))) throw new Error('任务内容无效');
    if (!(data.deadline === null || integer(data.deadline, 0, 253370764740000))) throw new Error('截止时间无效');
    if (!(data.estimateMinutes === null || integer(data.estimateMinutes, 1, 52560000))) throw new Error('预计耗时无效');
    if (typeof data.completed !== 'boolean' || typeof data.pinned !== 'boolean' || !Number.isFinite(data.order)) throw new Error('任务状态无效');
    for (const field of ['createdAt', 'modifiedAt']) if (!integer(data[field], 0, 253402300799999)) throw new Error('记录时间无效');
    if (!Array.isArray(data.completionHistory) || data.completionHistory.length > 10000 || data.completionHistory.some(t => !integer(t, 0, 253402300799999))) throw new Error('完成记录无效');
    if (!integer(data.occurrence, 0, 10000000) || !str(data.seriesId, 150)) throw new Error('重复序号无效');
    if (data.repeat !== null) {
      const r = data.repeat;
      if (!r || data.deadline === null || !['day', 'week', 'month', 'hour', 'minute'].includes(r.unit) || !integer(r.interval, 1, 10000) || !validZone(r.zone) || !integer(r.anchorDay, 1, 31)) throw new Error('重复规则无效');
    }
  } else {
    if (!['global', 'desktop', 'mobile'].includes(id)) throw new Error('设置分组无效');
    if (JSON.stringify(data).length > 30000) throw new Error('设置过大');
    if (id === 'global') {
      if (!validZone(data.timezone) || !['unified', 'separate'].includes(data.displayScope) || !str(data.siteName, 40) || !data.siteName.trim()) throw new Error('全局设置无效');
    }
    validateDisplay(id === 'global' ? data.display : data);
  }
}
export function sortTasks(tasks, sort = 'deadlineAsc', now = Date.now()) {
  return [...tasks].sort((a, b) => {
    const x = a.data, y = b.data;
    if (x.pinned !== y.pinned) return x.pinned ? -1 : 1;
    if (sort === 'manual') return x.order - y.order || a.id.localeCompare(b.id);
    if ((x.deadline === null) !== (y.deadline === null)) return x.deadline === null ? 1 : -1;
    const overdueX = x.deadline !== null && x.deadline < now, overdueY = y.deadline !== null && y.deadline < now;
    if (overdueX !== overdueY) return overdueX ? -1 : 1;
    if (sort === 'created') return y.createdAt - x.createdAt || a.id.localeCompare(b.id);
    const delta = (x.deadline ?? Infinity) - (y.deadline ?? Infinity);
    return (sort === 'deadlineDesc' ? -delta : delta) || x.createdAt - y.createdAt || a.id.localeCompare(b.id);
  });
}
export function completionChanges(record, allRecords, now = Date.now()) {
  const data = structuredClone(record.data);
  data.completed = !data.completed; data.modifiedAt = now;
  const changes = [{ kind: 'task', id: record.id, baseVersion: record.version, data, deleted: false }];
  if (!data.completed) return changes;
  data.completionHistory.push(now);
  if (data.repeat) {
    const id = `${data.seriesId}:${data.occurrence + 1}`;
    if (!allRecords.some(r => r.kind === 'task' && r.id === id)) {
      const deadline = nextDeadline(data, now);
      const repeat = { ...data.repeat, anchorDay: data.repeat.anchorDay || zonedParts(data.deadline, data.repeat.zone).day };
      changes.push({ kind: 'task', id, baseVersion: 0, deleted: false, data: {
        ...data, deadline, repeat, completed: false, pinned: false, occurrence: data.occurrence + 1,
        createdAt: now, modifiedAt: now, completionHistory: []
      } });
    }
  }
  return changes;
}
