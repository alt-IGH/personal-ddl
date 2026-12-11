import { DEFAULT_CATEGORIES, keyOf, validateRecord, chunkChanges } from './model.js';
export const emptyState = () => ({ records: structuredClone(DEFAULT_CATEGORIES), outbox: [], cursor: null, conflict: null, lastSync: null });
export function visibleRecords(state) {
  const records = new Map(state.records.map(r => [keyOf(r), structuredClone(r)]));
  for (const op of state.outbox) for (const change of op.changes) records.set(keyOf(change), {
    ...structuredClone(change), version: change.baseVersion + 1
  });
  return [...records.values()];
}
export function mergeRecords(state, incoming) {
  const map = new Map(state.records.map(r => [keyOf(r), r]));
  for (const record of incoming) {
    const previous = map.get(keyOf(record));
    if (!previous || record.version >= previous.version) map.set(keyOf(record), record);
  }
  state.records = [...map.values()];
}
export class Store extends EventTarget {
  constructor(storage, options = {}) {
    // Calling a native browser fetch as this.fetcher() otherwise gives it Store
    // as its receiver and throws "Illegal invocation" before any HTTP request.
    super(); this.storage = storage; this.state = emptyState(); this.fetcher = options.fetcher || globalThis.fetch.bind(globalThis);
    this.lock = options.lock || (globalThis.navigator?.locks ? fn => navigator.locks.request('ddl-state', fn) : fn => fn());
    this.status = '正在读取'; this.running = false; this.retryDelay = 5000; this.retryTimer = null;
    this.channel = options.channel === false || typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ddl-data');
    this.channel?.addEventListener('message', () => this.reload());
  }
  async init() { this.state = await this.storage.read() || emptyState(); this.emit(); return this; }
  emit() { this.dispatchEvent(new Event('change')); }
  async reload() { this.state = await this.storage.read() || this.state; this.emit(); }
  get records() {
    // State writes replace the snapshot. Reuse its read-only view so each
    // countdown tick and category lookup does not clone every task/long note.
    if (this._visibleState !== this.state) {
      this._visibleState = this.state; this._visibleRecords = visibleRecords(this.state);
    }
    return this._visibleRecords;
  }
  get active() { return this.records.filter(r => !r.deleted); }
  async edit(fn) {
    return this.lock(async () => {
      this.state = await this.storage.read() || this.state;
      const next = structuredClone(this.state);
      const result = await fn(next);
      await this.storage.write(next); this.state = next;
      this.channel?.postMessage('changed'); this.emit(); return result;
    });
  }
  async enqueue(changes) {
    if (!changes.length || changes.length > 50 || new TextEncoder().encode(JSON.stringify(changes)).byteLength > 950000) throw new Error('单组修改过大，请分批处理');
    for (const change of changes) validateRecord(change.kind, change.id, change.data, change.deleted);
    await this.edit(state => {
      const visible = new Map(visibleRecords(state).map(r => [keyOf(r), r]));
      for (const change of changes) {
        const current = visible.get(keyOf(change));
        if ((current?.version || 0) !== change.baseVersion || current?.deleted) throw new Error('这条记录刚刚发生变化，请重新打开后编辑');
      }
      state.outbox.push({ id: crypto.randomUUID(), changes: structuredClone(changes) });
    });
    this.syncSoon();
  }
  async put(kind, id, data, deleted = false) {
    const current = this.records.find(r => r.kind === kind && r.id === id);
    return this.enqueue([{ kind, id, data, deleted, baseVersion: current?.version || 0 }]);
  }
  syncSoon() { clearTimeout(this.retryTimer); this.retryTimer = setTimeout(() => this.sync(), 500); }
  async request(url, options = {}) {
    const result = await this.fetcher(url, { ...options, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(12000), redirect: 'manual' });
    if (result.type === 'opaqueredirect' || result.status >= 300 && result.status < 400) throw Object.assign(new Error('请重新登录 Cloudflare Access'), { status:401 });
    if (!result.ok) {
      const error = new Error((await result.json().catch(() => null))?.error || `同步失败 (${result.status})`);
      error.status = result.status; throw error;
    }
    if (!result.headers.get('Content-Type')?.includes('application/json')) throw Object.assign(new Error('请重新登录 Cloudflare Access'), { status: 401 });
    return result.json();
  }
  async pull() {
    let more;
    do {
      const cursor = this.state.cursor;
      const result = await this.request(`/api/sync${cursor === null ? '' : `?cursor=${cursor}`}`);
      await this.edit(state => {
        if (result.full) state.records = result.records;
        else mergeRecords(state, result.records);
        state.cursor = result.cursor;
      });
      more = result.more;
    } while (more);
  }
  async sync() {
    if (this.running) return;
    this.running = true; clearTimeout(this.retryTimer);
    const action = async () => {
      try {
        await this.reload(); this.status = '正在同步'; this.emit();
        await this.pull();
        let wrote = false;
        while (this.state.outbox.length && !this.state.conflict) {
          const op = this.state.outbox[0];
          const result = await this.request('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(op) });
          wrote = true;
          await this.edit(state => {
            mergeRecords(state, result.records);
            if (result.accepted) state.outbox = state.outbox.filter(p => p.id !== op.id);
            else state.conflict = { opId: op.id, message: result.error || '另一台设备已修改或删除这些记录。你的修改仍保存在本地。' };
          });
          if (!result.accepted) break;
        }
        if (wrote) await this.pull();
        await this.edit(state => { state.lastSync = Date.now(); });
        this.status = this.state.conflict ? '有同步冲突' : this.state.outbox.length ? '等待同步' : '已同步';
        this.retryDelay = 5000;
        this.lastError = null;
        this.dispatchEvent(new Event('synced'));
      } catch (error) {
        this.status = error.status === 401 || error.status === 403 ? '登录已失效，点击重试' : error.status === 400 || error.status === 413 ? `同步被拒绝：${error.message}` : '离线 · 修改已暂存';
        this.lastError = error.message;
        if (![400, 401, 403, 413].includes(error.status)) {
          this.retryTimer = setTimeout(() => this.sync(), this.retryDelay);
          this.retryDelay = Math.min(this.retryDelay * 2, 300000);
        }
      } finally { this.emit(); }
    };
    try {
      if (globalThis.navigator?.locks) await navigator.locks.request('ddl-network', action);
      else await action();
    } finally { this.running = false; }
  }
  async resolveConflict(keepLocal) {
    await this.edit(state => {
      const first = state.outbox.find(op => op.id === state.conflict?.opId);
      if (!first) { state.conflict = null; return; }
      const keys = new Set(first.changes.map(keyOf)), affected = new Set();
      let changed = true;
      while (changed) {
        changed = false;
        for (const op of state.outbox) if (!affected.has(op.id) && op.changes.some(c => keys.has(keyOf(c)))) {
          affected.add(op.id); op.changes.forEach(c => keys.add(keyOf(c))); changed = true;
        }
      }
      const local = visibleRecords(state).filter(r => keys.has(keyOf(r)));
      state.outbox = state.outbox.filter(op => !affected.has(op.id)); state.conflict = null;
      if (!keepLocal) return;
      const server = new Map(state.records.map(r => [keyOf(r), r]));
      const remapped = new Map();
      for (const record of local) if (server.get(keyOf(record))?.deleted && !record.deleted) remapped.set(keyOf(record), crypto.randomUUID());
      const copiedSeries = new Map();
      for (const record of local) if (record.kind === 'task' && remapped.has(keyOf(record))) copiedSeries.set(record.data.seriesId, crypto.randomUUID());
      for (const record of local) if (record.kind === 'task' && !record.deleted && copiedSeries.has(record.data.seriesId)) {
        const series = copiedSeries.get(record.data.seriesId);
        remapped.set(keyOf(record), record.data.occurrence === 0 ? series : `${series}:${record.data.occurrence}`);
      }
      const changes = local.flatMap(record => {
        const remote = server.get(keyOf(record));
        if (remote?.deleted && record.deleted) return [];
        const data = structuredClone(record.data), newId = remapped.get(keyOf(record));
        if (record.kind === 'task') {
          if (newId) data.seriesId = copiedSeries.get(data.seriesId) || newId;
          data.category = remapped.get(`category/${data.category}`) || data.category;
        }
        return [{ kind: record.kind, id: newId || record.id, data, deleted: Boolean(record.deleted), baseVersion: newId ? 0 : remote?.version || 0 }];
      });
      for (const batch of chunkChanges(changes)) state.outbox.push({ id: crypto.randomUUID(), changes: batch });
    });
    this.syncSoon();
  }
  close() { clearTimeout(this.retryTimer); this.channel?.close(); }
}
