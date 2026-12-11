import { authenticate, HttpError } from './auth.js';
import { getSnapshot, getChanges, applyOperation } from './db.js';
import { validateRecord } from '../public/lib/model.js';
import { handleMaterials, cleanupMaterials } from './materials.js';
const MAX_BODY = 1_000_000;
function response(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Vary': 'Cf-Access-Jwt-Assertion',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
  } });
}
export async function readBody(request) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new HttpError(415, '请使用 JSON 请求');
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) throw new HttpError(413, '请求过大');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, '缺少请求内容');
  let length = 0, chunks = [];
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    length += value.byteLength;
    if (length > MAX_BODY) { await reader.cancel(); throw new HttpError(413, '请求过大'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new HttpError(400, 'JSON 格式无效'); }
}
export async function handleRequest(request, env, context) {
  try {
    const claims = await authenticate(request, env);
    const url = new URL(request.url);
    if (!env.DB) throw new HttpError(503, '未绑定 D1 数据库');
    if (!['GET','HEAD'].includes(request.method) && (request.headers.get('Origin') !== url.origin || request.headers.get('Sec-Fetch-Site') === 'cross-site')) throw new HttpError(403, '仅允许同源修改');
    if (url.pathname === '/api/materials' || url.pathname.startsWith('/api/materials/')) return await handleMaterials(request, env, claims, readBody, response);
    if (url.pathname !== '/api/sync') throw new HttpError(404, '接口不存在');
    if (request.method === 'GET') {
      const cursor = url.searchParams.get('cursor');
      if (cursor === null) return response(await getSnapshot(env.DB));
      if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) throw new HttpError(400, '同步游标无效');
      return response(await getChanges(env.DB, Number(cursor)));
    }
    if (request.method !== 'POST') throw new HttpError(405, '请求方法不支持');
    if (request.headers.get('Origin') !== url.origin || request.headers.get('Sec-Fetch-Site') === 'cross-site') throw new HttpError(403, '仅允许同源修改');
    const operation = await readBody(request);
    if (!operation || typeof operation.id !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(operation.id) || !Array.isArray(operation.changes) || !operation.changes.length || operation.changes.length > 50) throw new HttpError(400, '操作格式无效（每组最多 50 条）');
    const keys = new Set();
    for (const change of operation.changes) {
      if (!change || !Number.isSafeInteger(change.baseVersion) || change.baseVersion < 0 || typeof change.deleted !== 'boolean') throw new HttpError(400, '记录版本无效');
      try { validateRecord(change.kind, change.id, change.data, change.deleted); } catch (error) { throw new HttpError(400, error.message); }
      const key = `${change.kind}/${change.id}`;
      if (keys.has(key)) throw new HttpError(400, '操作含有重复记录');
      keys.add(key);
    }
    const result = await applyOperation(env.DB, operation);
    if (result.accepted && operation.changes.some(c => c.kind === 'task' && c.deleted)) {
      const cleanup = cleanupMaterials(env).catch(error => console.error('Material cleanup deferred', error.message));
      if (context?.waitUntil) context.waitUntil(cleanup); else await cleanup;
    }
    return response(result);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500) console.error('DDL API failure', error.message);
    return response({ error: status === 500 ? '服务器暂时无法完成请求，请稍后重试' : error.message }, status);
  }
}
