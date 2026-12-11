export const decodeRow = row => ({ kind: row.kind, id: row.id, data: JSON.parse(row.data), version: row.version, deleted: Boolean(row.deleted), updatedAt: row.updated_at });
export async function getSnapshot(db) {
  const [records, cursor] = await db.batch([
    db.prepare('SELECT * FROM records'), db.prepare('SELECT COALESCE(MAX(seq),0) AS cursor FROM changes')
  ]);
  return { records: records.results.map(decodeRow), cursor: cursor.results[0].cursor, full: true };
}
export async function getChanges(db, cursor) {
  const { results } = await db.prepare('SELECT * FROM changes WHERE seq > ? ORDER BY seq LIMIT 500').bind(cursor).all();
  return { records: results.map(decodeRow), cursor: results.at(-1)?.seq ?? cursor, more: results.length === 500, full: false };
}
export async function applyOperation(db, operation) {
  const { id, changes } = operation, now = Date.now();
  const json = JSON.stringify(changes);
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json))), n => n.toString(16).padStart(2, '0')).join('');
  // The receipt and every row update share one D1 transaction. Preflight is stored
  // before writes, so a repeat completion either writes both tasks or neither.
  const queries = [db.prepare(`INSERT OR IGNORE INTO receipts(id,fingerprint,accepted,created_at)
    SELECT ?, ?, NOT EXISTS (
      SELECT 1 FROM json_each(?) j LEFT JOIN records r
      ON r.kind=json_extract(j.value,'$.kind') AND r.id=json_extract(j.value,'$.id')
      WHERE (json_extract(j.value,'$.baseVersion')=0 AND r.id IS NOT NULL)
         OR (json_extract(j.value,'$.baseVersion')>0 AND (r.id IS NULL OR r.version!=json_extract(j.value,'$.baseVersion') OR r.deleted=1))
    ), ?`).bind(id, fingerprint, json, now)];
  for (const change of changes) queries.push(db.prepare(`
    INSERT INTO records(kind,id,data,version,deleted,updated_at)
    SELECT ?,?,?,1,?,? WHERE EXISTS (SELECT 1 FROM receipts WHERE id=? AND accepted=1 AND applied=0 AND fingerprint=?)
    ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data, version=records.version+1, deleted=excluded.deleted, updated_at=excluded.updated_at
  `).bind(change.kind, change.id, JSON.stringify(change.data), change.deleted ? 1 : 0, now, id, fingerprint));
  queries.push(db.prepare('UPDATE receipts SET applied=1 WHERE id=? AND fingerprint=?').bind(id, fingerprint));
  queries.push(db.prepare('SELECT accepted,fingerprint FROM receipts WHERE id=?').bind(id));
  queries.push(db.prepare(`SELECT r.* FROM records r JOIN json_each(?) j ON r.kind=json_extract(j.value,'$.kind') AND r.id=json_extract(j.value,'$.id')`).bind(json));
  const results = await db.batch(queries);
  const receipt = results.at(-2).results[0];
  if (receipt.fingerprint !== fingerprint) return { accepted: false, error: '操作标识已被使用', records: results.at(-1).results.map(decodeRow) };
  return { accepted: Boolean(receipt.accepted), records: results.at(-1).results.map(decodeRow) };
}
