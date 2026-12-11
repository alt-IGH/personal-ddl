import { HttpError } from './auth.js';
import { fileInfo, materialName, materialURL, extension, MAX_FILE_SIZE, MAX_MATERIALS } from '../public/lib/material-types.js';

const LEASE = 60 * 60 * 1000;
const activeTask = "EXISTS(SELECT 1 FROM records WHERE kind='task' AND id=task_materials.task_id AND deleted=0)";
const view = row => ({ id:row.id, taskId:row.task_id, kind:row.kind, originalName:row.original_name,
  displayName:row.display_name, mime:row.mime, size:row.size, url:row.url, createdAt:row.created_at, order:row.sort_order, version:row.version });
const first = async statement => (await statement.all()).results[0];
const countChanges = result => result.meta?.changes || 0;
function validId(id) { if (!/^[a-zA-Z0-9:_-]{1,150}$/.test(id)) throw new HttpError(400, '资料或任务标识无效'); return id; }
function validate(fn) { try { return fn(); } catch (error) { throw new HttpError(400, error.message); } }
async function taskExists(db, id) {
  if (!await first(db.prepare("SELECT id FROM records WHERE kind='task' AND id=? AND deleted=0").bind(validId(id)))) throw new HttpError(404, '任务不存在或尚未同步，请先同步任务');
}
async function find(db, id, owner, states = ['ready']) {
  const row = await first(db.prepare(`SELECT * FROM task_materials WHERE id=? AND owner=? AND state IN (${states.map(() => '?').join(',')}) AND ${activeTask}`).bind(validId(id), owner, ...states));
  if (!row) throw new HttpError(404, '资料不存在或无权访问');
  return row;
}
function bucket(env) { if (!env.MATERIALS) throw new HttpError(503, '尚未绑定私有 R2 文件存储，文件功能暂不可用'); return env.MATERIALS; }

// D1 retains deletion work until R2 confirms deletion. Safe to run concurrently.
// Pending uploads have a one-hour lease so task deletion cannot race a live PUT.
export async function cleanupMaterials(env, limit = 100) {
  const now = Date.now(), db = env.DB;
  await db.prepare("UPDATE task_materials SET state='deleting' WHERE state IN ('pending','uploading') AND cleanup_after<=?").bind(now).run();
  const { results } = await db.prepare("SELECT id,object_key FROM task_materials WHERE state='deleting' AND cleanup_after<=? LIMIT ?").bind(now, limit).all();
  let cleaned = 0;
  for (const row of results) {
    try {
      if (row.object_key) await bucket(env).delete(row.object_key);
      await db.prepare("DELETE FROM task_materials WHERE id=? AND state='deleting'").bind(row.id).run();
      cleaned++;
    } catch (error) { console.error('Material cleanup deferred', row.id, error.message); }
  }
  return { cleaned, remaining: (await first(db.prepare("SELECT COUNT(*) n FROM task_materials WHERE state='deleting'"))).n };
}

// Recover even a PUT that outlived its lease and crashed after writing R2 but
// before updating D1. Age grace protects fresh writes; unique keys are never reused.
export async function sweepOrphanObjects(env) {
  const store = bucket(env), db = env.DB;
  const checkpoint = await first(db.prepare("SELECT cursor FROM materials_maintenance WHERE id='orphans'"));
  const page = await store.list({ prefix:'task-materials/', limit:1000, ...(checkpoint?.cursor ? {cursor:checkpoint.cursor} : {}) });
  let removed = 0;
  for (const object of page.objects) {
    const uploaded = new Date(object.uploaded).getTime();
    if (!Number.isFinite(uploaded) || uploaded > Date.now()-86400000) continue;
    if (await first(db.prepare('SELECT id FROM task_materials WHERE object_key=?').bind(object.key))) continue;
    try { await store.delete(object.key); removed++; }
    catch (error) { console.error('Orphan cleanup deferred', object.key, error.message); }
  }
  await db.prepare("INSERT INTO materials_maintenance(id,cursor) VALUES('orphans',?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor").bind(page.truncated ? page.cursor : null).run();
  return { removed, more:Boolean(page.truncated) };
}

export async function handleMaterials(request, env, claims, readBody, json) {
  const url = new URL(request.url), db = env.DB, owner = claims.email.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean).slice(2);
  const [id, action] = parts;
  if (parts.length > 2) throw new HttpError(404, '接口不存在');
  if (id === 'cleanup' && !action && request.method === 'POST') return json(await cleanupMaterials(env));
  if (id === 'reorder' && !action && request.method === 'POST') {
    const body = await readBody(request);
    if (!body || typeof body.taskId !== 'string' || !Array.isArray(body.items) || !body.items.length || body.items.length > MAX_MATERIALS || new Set(body.items.map(v => v?.id)).size !== body.items.length || body.items.some(v => !v || typeof v.id !== 'string' || !Number.isSafeInteger(v.version) || v.version<1)) throw new HttpError(400, '排序列表无效');
    await taskExists(db, body.taskId);
    const token = crypto.randomUUID(), rows = JSON.stringify(body.items);
    // Preflight once before all rank writes, in the same D1 transaction.
    const queries = [db.prepare(`INSERT INTO receipts(id,fingerprint,accepted,created_at)
      SELECT ?,?, (SELECT COUNT(*) FROM task_materials WHERE task_id=? AND owner=? AND state='ready')=?
      AND EXISTS(SELECT 1 FROM records WHERE kind='task' AND id=? AND deleted=0)
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN task_materials m ON m.id=json_extract(j.value,'$.id')
        WHERE m.id IS NULL OR m.task_id!=? OR m.owner!=? OR m.state!='ready' OR m.version!=json_extract(j.value,'$.version')),?`)
      .bind(token, token, body.taskId, owner, body.items.length, body.taskId, rows, body.taskId, owner, Date.now())];
    body.items.forEach((v,i) => queries.push(db.prepare("UPDATE task_materials SET sort_order=?,version=version+1 WHERE id=? AND EXISTS(SELECT 1 FROM receipts WHERE id=? AND accepted=1)").bind(i,v.id,token)));
    queries.push(db.prepare('SELECT accepted FROM receipts WHERE id=?').bind(token),db.prepare('DELETE FROM receipts WHERE id=?').bind(token));
    const results = await db.batch(queries);
    if (!results.at(-2).results[0].accepted) throw new HttpError(409, '资料已在其他设备变化，请刷新后重新排序');
    return json({ reordered:true });
  }
  if (!id && request.method === 'GET') {
    const { results } = await db.prepare(`SELECT * FROM task_materials WHERE owner=? AND state='ready' AND ${activeTask} ORDER BY sort_order,id`).bind(owner).all();
    return json({ materials:results.map(view), storageConfigured:Boolean(env.MATERIALS), maxFileSize:MAX_FILE_SIZE, maxMaterials:MAX_MATERIALS });
  }
  if (!id && request.method === 'POST') {
    const body = await readBody(request);
    if (!body || !['file','link'].includes(body.kind) || typeof body.taskId !== 'string') throw new HttpError(400, '资料格式无效');
    await taskExists(db, body.taskId);
    const name = validate(() => materialName(body.displayName));
    let mime = '', size = 0, original = '', link = null, key = null;
    const materialId = crypto.randomUUID(), now = Date.now();
    if (body.kind === 'file') {
      bucket(env); original = body.originalName; size = body.size;
      mime = validate(() => fileInfo(original, size)).mime;
      key = `task-materials/${materialId}`;
    } else link = validate(() => materialURL(body.url));
    // Atomic task/quota checks cover concurrent task deletes and concurrent adds.
    const result = await db.prepare(`INSERT INTO task_materials(id,task_id,owner,kind,original_name,display_name,mime,size,object_key,url,created_at,sort_order,state,cleanup_after)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,COALESCE((SELECT MAX(sort_order)+1 FROM task_materials WHERE task_id=?),0),?,?
      WHERE EXISTS(SELECT 1 FROM records WHERE kind='task' AND id=? AND deleted=0)
      AND (SELECT COUNT(*) FROM task_materials WHERE task_id=? AND state!='deleting')<?`).bind(
      materialId, body.taskId, owner, body.kind, original, name, mime, size, key, link, now, body.taskId,
      body.kind === 'file' ? 'pending' : 'ready', body.kind === 'file' ? now+LEASE : 0, body.taskId, body.taskId, MAX_MATERIALS).run();
    if (!countChanges(result)) throw new HttpError(409, '任务已删除或资料已达 100 条上限');
    return json({ material:view(await find(db, materialId, owner, ['ready','pending'])) }, 201);
  }
  if (!id) throw new HttpError(405, '请求方法不支持');
  if (action === 'content' && ['GET','HEAD'].includes(request.method)) {
    const row = await find(db, id, owner);
    if (row.kind !== 'file') throw new HttpError(404, '此资料不是文件');
    const store = bucket(env);
    let range;
    const rangeHeader = request.headers.get('Range');
    if (rangeHeader && request.method !== 'HEAD') {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (!match || !match[1] && !match[2]) throw new HttpError(416, '文件范围无效');
      const start = match[1] ? Number(match[1]) : Math.max(0,row.size-Number(match[2]));
      const end = match[1] && match[2] ? Math.min(Number(match[2]),row.size-1) : row.size-1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start>=row.size || end<start) throw new HttpError(416, '文件范围无效');
      range = { offset:start,length:end-start+1 };
    }
    const object = request.method === 'HEAD' ? await store.head(row.object_key) : await store.get(row.object_key, range ? {range} : {});
    if (!object) throw new HttpError(404, '文件内容不存在，请联系管理员检查存储');
    const preview = ['pdf','png','jpg','jpeg','webp','txt','md'].includes(extension(row.original_name)) && url.searchParams.get('download') !== '1';
    const filename = row.display_name.toLowerCase().endsWith(`.${extension(row.original_name)}`) ? row.display_name : `${row.display_name}.${extension(row.original_name)}`;
    const headers = new Headers({
      'Content-Type':preview ? row.mime + (row.mime.startsWith('text/') ? '; charset=utf-8' : '') : 'application/octet-stream',
      'Content-Disposition':`${preview ? 'inline' : 'attachment'}; filename="download.${extension(row.original_name)}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'Content-Length':String(range?.length ?? object.size), 'Accept-Ranges':'bytes',
      'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'none'; sandbox; frame-ancestors 'none'"
    });
    if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset+range.length-1}/${object.size}`);
    return new Response(request.method === 'HEAD' ? null : object.body, { status:range ? 206 : 200, headers });
  }
  if (action === 'content' && request.method === 'PUT') {
    const row = await find(db, id, owner, ['pending']);
    const length = Number(request.headers.get('Content-Length'));
    if (!request.headers.has('Content-Length')) throw new HttpError(411, '上传必须提供文件长度');
    if (length !== row.size || length <= 0 || length > MAX_FILE_SIZE) throw new HttpError(413, '文件大小与声明不符或超过 25 MiB');
    if (!request.body) throw new HttpError(400, '缺少文件内容');
    const store = bucket(env);
    const locked = await db.prepare(`UPDATE task_materials SET state='uploading',cleanup_after=? WHERE id=? AND owner=? AND state='pending' AND cleanup_after>? AND ${activeTask}`).bind(Date.now()+LEASE, id, owner, Date.now()).run();
    if (!countChanges(locked)) throw new HttpError(409, '上传已开始、已过期或任务已删除，请刷新后重试');
    try {
      // Preserve the known-length request stream; never call arrayBuffer/formData.
      const object = await store.put(row.object_key, request.body, { httpMetadata:{ contentType:row.mime } });
      if (!object || object.size !== row.size) throw new HttpError(400, '实际文件大小不符');
      const result = await db.prepare(`UPDATE task_materials SET state='ready',cleanup_after=0 WHERE id=? AND owner=? AND state='uploading' AND ${activeTask}`).bind(id, owner).run();
      if (!countChanges(result)) throw new HttpError(409, '任务或资料已删除');
      return json({ material:view(await find(db, id, owner)) });
    } catch (error) {
      // Keep the durable cleanup marker if either storage or database is unavailable.
      await db.prepare("UPDATE task_materials SET state='deleting',cleanup_after=0 WHERE id=?").bind(id).run();
      await cleanupMaterials(env);
      throw error;
    }
  }
  if (action) throw new HttpError(405, '请求方法不支持');
  if (request.method === 'DELETE') {
    const row = await find(db, id, owner, ['ready','pending','uploading','deleting']);
    await db.prepare("UPDATE task_materials SET state='deleting',version=version+1 WHERE id=? AND owner=?").bind(id, owner).run();
    const result = await cleanupMaterials(env);
    const remains = await first(db.prepare('SELECT id FROM task_materials WHERE id=?').bind(row.id));
    return json({ deleted:true, cleanupPending:Boolean(remains), ...result });
  }
  if (request.method === 'PATCH') {
    const row = await find(db, id, owner), body = await readBody(request);
    if (!body || !Number.isSafeInteger(body.version) || body.version !== row.version) throw new HttpError(409, '资料已被其他设备修改，请刷新后重试');
    const name = body.displayName === undefined ? row.display_name : validate(() => materialName(body.displayName));
    const order = body.order === undefined ? row.sort_order : body.order;
    if (!Number.isSafeInteger(order) || Math.abs(order)>1e12) throw new HttpError(400, '排列顺序无效');
    const result = await db.prepare(`UPDATE task_materials SET display_name=?,sort_order=?,version=version+1 WHERE id=? AND owner=? AND version=? AND state='ready' AND ${activeTask}`).bind(name, order, id, owner, body.version).run();
    if (!countChanges(result)) throw new HttpError(409, '资料已变化，请刷新后重试');
    return json({ material:view(await find(db, id, owner)) });
  }
  throw new HttpError(405, '请求方法不支持');
}
