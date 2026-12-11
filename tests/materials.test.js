import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, task, operation, change } from './helpers.js';
import { applyOperation } from '../server/db.js';
import { handleRequest } from '../server/api.js';
import { cleanupMaterials, sweepOrphanObjects } from '../server/materials.js';
import { localBucket } from '../scripts/local-bucket.mjs';
import { startServer } from '../scripts/local-server.mjs';
import { fileInfo, materialURL, MAX_FILE_SIZE, FILE_TYPES } from '../public/lib/material-types.js';

async function setup(t) {
  const db = createDatabase(), directory = await mkdtemp(join(tmpdir(),'ddl-materials-'));
  const objects = localBucket(directory), env = {DB:db,MATERIALS:objects,LOCAL_DEV_AUTH_BYPASS:'true'};
  t.after(async () => { db.close(); await rm(directory,{recursive:true,force:true}); });
  await applyOperation(db,operation([change()]));
  const request = (path='', method='GET', body, headers={}) => handleRequest(new Request(`http://localhost/api/materials${path}`, {
    method, headers:{Origin:'http://localhost',...(body===undefined ? {} : {'Content-Type':'application/json'}),...headers},
    ...(body===undefined ? {} : {body:typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body)})
  }),env);
  const json = async (path,method,body,status=200) => {
    const r = await request(path,method,body); assert.equal(r.status,status,await r.clone().text()); return r.json();
  };
  const reserve = async (name='要求.pdf',content='%PDF-1.4\nfixture') => (await json('','POST',{taskId:'task-one',kind:'file',displayName:name,originalName:name,size:Buffer.byteLength(content)},201)).material;
  const put = async (m,content='%PDF-1.4\nfixture',extra={}) => request(`/${m.id}/content`,'PUT',content,{'Content-Type':'application/octet-stream','Content-Length':String(Buffer.byteLength(content)),...extra});
  const link = async (displayName='课程网站') => (await json('','POST',{taskId:'task-one',kind:'link',displayName,url:'https://example.edu/course'},201)).material;
  return {db,env,objects,request,json,reserve,put,link};
}

test('多文件云端元数据、预览/下载、Range、独立客户端读取同一附件',async t => {
  const {db,reserve,put,request,json} = await setup(t);
  for (const name of ['要求.pdf','图像.png','说明.txt','笔记.md','模板.docx','表格.xlsx','讲义.pptx','资料.zip','资料.7z']) {
    const m = await reserve(name); assert.equal((await put(m)).status,200);
    const row = db.sqlite.prepare('SELECT * FROM task_materials WHERE id=?').get(m.id);
    assert.ok(row.object_key); assert.equal(row.owner,'local-only'); assert.equal(row.state,'ready');
    const content = await request(`/${m.id}/content`);
    assert.equal(content.status,200);assert.equal(content.headers.get('Content-Range'),null);
    assert.equal(await content.text(),'%PDF-1.4\nfixture');
    assert.equal(content.headers.get('Cache-Control'),'private, no-store');
    assert.match(content.headers.get('Content-Disposition'), /pdf|png|txt|md/.test(name) ? /^inline/ : /^attachment/);
    assert.equal((await request(`/${m.id}/content?download=1`)).headers.get('Content-Type'),'application/octet-stream');
    const partial = await request(`/${m.id}/content`,'GET',undefined,{Range:'bytes=0-3'});
    assert.equal(partial.status,206); assert.equal(await partial.text(),'%PDF');
    assert.equal((await request(`/${m.id}/content`,'HEAD')).headers.get('Content-Length'),String(row.size));
    assert.equal((await request(`/${m.id}/content`,'GET',undefined,{Range:'bytes=1000-2000'})).status,416);
  }
  // No browser-local state is used to enumerate or open the materials.
  const secondDevice = await json('','GET'); assert.equal(secondDevice.materials.length,9);
  assert.equal(secondDevice.materials[0].object_key,undefined);
});

test('链接校验、名称安全、类型白名单、大小限制和存储缺配置',async t => {
  const {json,request,env,reserve} = await setup(t);
  for (const url of ['javascript:alert(1)','data:text/html,test','file:///a','ftp://example.com','https://','https://user:password@example.com','https://a.com/\n']) assert.throws(()=>materialURL(url));
  for (const ext of Object.keys(FILE_TYPES)) assert.ok(fileInfo(`文件.${ext}`,1));
  for (const name of ['a.html','a.svg','../a.pdf','a\\b.pdf','a\r\n.pdf','a'.repeat(256)+'.pdf']) assert.throws(()=>fileInfo(name,1));
  for (const size of [0,-1,MAX_FILE_SIZE+1,1.5]) assert.throws(()=>fileInfo('a.pdf',size));
  await json('','POST',{taskId:'task-one',kind:'link',displayName:'课设要求',url:'javascript:alert(1)'},400);
  await json('','POST',{taskId:'task-one',kind:'link',displayName:'a\r\nb',url:'https://example.com'},400);
  await json('','POST',{taskId:'missing',kind:'link',displayName:'a',url:'https://example.com'},404);
  delete env.MATERIALS;
  assert.equal((await request('','POST',{taskId:'task-one',kind:'file',displayName:'a.pdf',originalName:'a.pdf',size:10})).status,503);
  assert.equal((await json('','GET')).storageConfigured,false);
  assert.equal((await json('','POST',{taskId:'task-one',kind:'link',displayName:'a',url:'https://example.com'},201)).material.kind,'link');
  void reserve;
});

test('名称版本CAS、原子排序、旧排序冲突不部分写入、100条上限',async t => {
  const {db,json,link} = await setup(t);
  const a = await link('A'), b = await link('B'), c = await link('C');
  await json(`/${a.id}`,'PATCH',{version:1,displayName:'新名称'});
  await json(`/${a.id}`,'PATCH',{version:1,displayName:'旧设备'},409);
  const before = (await json('','GET')).materials;
  const reordered = [...before].reverse();
  await json('/reorder','POST',{taskId:'task-one',items:reordered.map(m=>({id:m.id,version:m.version}))});
  assert.deepEqual((await json('','GET')).materials.map(m=>m.id),[c.id,b.id,a.id]);
  const versions = (await json('','GET')).materials;
  await json('/reorder','POST',{taskId:'task-one',items:before.map(m=>({id:m.id,version:m.version}))},409);
  assert.deepEqual((await json('','GET')).materials,versions);
  await json('/reorder','POST',{taskId:'task-one',items:[{id:a.id,version:versions.find(v=>v.id===a.id).version}]},409);
  for (let i=3;i<100;i++) await link(String(i));
  await json('','POST',{taskId:'task-one',kind:'link',displayName:'101',url:'https://example.com'},409);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM task_materials').get().n,100);
});

test('认证/同源验证及其他owner、错误ID和被删除任务资料隔离',async t => {
  const {db,env,request,json,reserve,put} = await setup(t);
  const m = await reserve(); await put(m);
  const production = {...env,ACCESS_TEAM_DOMAIN:'test.cloudflareaccess.com',ACCESS_AUD:'aud',ALLOWED_EMAIL:'me@example.com'};
  for (const method of ['GET','PUT','DELETE','PATCH']) {
    const r = await handleRequest(new Request(`https://ddl.example/api/materials/${m.id}/content`,{method}),production); assert.equal(r.status,401);
  }
  for (const method of ['POST','PATCH','DELETE','PUT']) assert.equal((await request(`/${m.id}`,method,{}, {Origin:'https://evil.example'})).status,403);
  await json('/missing','DELETE',undefined,404);
  db.sqlite.prepare('UPDATE task_materials SET owner=? WHERE id=?').run('other@example.com',m.id);
  assert.equal((await json('','GET')).materials.length,0);
  for (const [path,method,body] of [[`/${m.id}/content`,'GET'],[`/${m.id}`,'DELETE'],[`/${m.id}`,'PATCH',{version:1,displayName:'盗取'}],[`/${m.id}/content`,'PUT','test']]) assert.equal((await request(path,method,body)).status,404);
  await json('/reorder','POST',{taskId:'task-one',items:[{id:m.id,version:1}]},409);
});

test('删除附件同时清理对象，R2失败保留清理工作，重复清理安全',async t => {
  const {db,env,reserve,put,json,objects} = await setup(t);
  const m = await reserve(); await put(m);
  const key = db.sqlite.prepare('SELECT object_key FROM task_materials WHERE id=?').get(m.id).object_key;
  env.MATERIALS = {...objects,delete:async()=>{throw new Error('simulated R2 outage');}};
  assert.equal((await json(`/${m.id}`,'DELETE')).cleanupPending,true);
  assert.equal((await json('','GET')).materials.length,0); assert.ok(await objects.head(key));
  env.MATERIALS=objects; assert.equal((await cleanupMaterials(env)).cleaned,1);
  assert.equal(await objects.head(key),null); assert.equal((await cleanupMaterials(env)).cleaned,0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM task_materials').get().n,0);
});

test('删除任务原子标记附件、上传竞争、过期预留/上传自动回收',async t => {
  const {db,env,reserve,put,json,objects,link} = await setup(t);
  const a = await reserve(), b = await reserve('待上传.pdf'); await put(a); await link();
  const key = db.sqlite.prepare('SELECT object_key FROM task_materials WHERE id=?').get(a.id).object_key;
  await applyOperation(db,operation([change('task-one',task(),1,true)]));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM task_materials WHERE state='deleting'").get().n,3);
  assert.equal((await json('','GET')).materials.length,0);
  assert.equal((await put(b)).status,404);
  await cleanupMaterials(env); assert.equal(await objects.head(key),null);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM task_materials').get().n,1);
  db.sqlite.prepare('UPDATE task_materials SET cleanup_after=0').run();
  await cleanupMaterials(env); assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM task_materials').get().n,0);
  await applyOperation(db,operation([change('next-task')]));
  const pending = (await json('','POST',{taskId:'next-task',kind:'file',originalName:'崩溃.pdf',displayName:'崩溃',size:4},201)).material;
  const row = db.sqlite.prepare('SELECT * FROM task_materials WHERE id=?').get(pending.id);
  await objects.put(row.object_key,new Blob(['test']).stream());
  db.sqlite.prepare("UPDATE task_materials SET state='uploading',cleanup_after=0 WHERE id=?").run(pending.id);
  await cleanupMaterials(env); assert.equal(await objects.head(row.object_key),null);
});

test('流式上传禁止重复PUT、伪报大小、失败上传保留可回收状态',async t => {
  const {db,env,reserve,put,request,objects,json} = await setup(t);
  const m = await reserve();
  assert.equal((await put(m,'wrong')).status,413);
  assert.equal((await request(`/${m.id}/content`,'PUT','test',{'Content-Type':'application/octet-stream'})).status,411);
  assert.equal((await put(m)).status,200); assert.equal((await put(m)).status,404);
  const p = await reserve('失败.pdf');
  env.MATERIALS={...objects,put:async()=>{throw new Error('simulated streaming failure');}};
  assert.equal((await put(p)).status,500);
  assert.equal(db.sqlite.prepare('SELECT id FROM task_materials WHERE id=?').get(p.id),undefined);
  assert.equal((await json('','GET')).materials.length,1);
});

test('PUT在途删除任务不会留下刚写完的孤立对象，租期保护未完成流',async t => {
  const {db,env,reserve,put,objects} = await setup(t);
  const m = await reserve();
  const row = db.sqlite.prepare('SELECT object_key FROM task_materials WHERE id=?').get(m.id);
  let started,release;
  const entered = new Promise(resolve=>{started=resolve;}), gate=new Promise(resolve=>{release=resolve;});
  env.MATERIALS={...objects,put:async (key,body,options)=>{started();await gate;return objects.put(key,body,options);}};
  const uploading=put(m);await entered;
  await applyOperation(db,operation([change('task-one',task(),1,true)]));
  assert.equal((await cleanupMaterials(env)).cleaned,0);
  release();assert.equal((await uploading).status,409);
  assert.equal(await objects.head(row.object_key),null);
  assert.equal(db.sqlite.prepare('SELECT id FROM task_materials WHERE id=?').get(m.id),undefined);
});

test('定时孤立对象扫描保留活跃与新对象，回收无元数据旧对象并记录扫描游标',async t => {
  const {db,env,reserve,put,objects} = await setup(t);
  const m=await reserve();await put(m);
  const live=db.sqlite.prepare('SELECT object_key FROM task_materials WHERE id=?').get(m.id).object_key;
  await objects.put('task-materials/orphan',new Blob(['lost']).stream());
  await objects.put('task-materials/fresh',new Blob(['new']).stream());
  const old=new Date(Date.now()-2*86400000);
  let requested;
  env.MATERIALS={...objects,list:async options=>{requested=options;return {objects:[{key:live,uploaded:old},{key:'task-materials/orphan',uploaded:old},{key:'task-materials/fresh',uploaded:new Date()}],truncated:true,cursor:'next-page'};}};
  assert.deepEqual(await sweepOrphanObjects(env),{removed:1,more:true});
  assert.equal(await objects.head('task-materials/orphan'),null);assert.ok(await objects.head(live));assert.ok(await objects.head('task-materials/fresh'));
  assert.equal(db.sqlite.prepare('SELECT cursor FROM materials_maintenance').get().cursor,'next-page');
  env.MATERIALS.list=async options=>{requested=options;return {objects:[],truncated:false};};
  await sweepOrphanObjects(env);assert.equal(requested.cursor,'next-page');assert.equal(db.sqlite.prepare('SELECT cursor FROM materials_maintenance').get().cursor,null);
});

test('真实HTTP多文件上传、重开服务后读取持久文件及任务删除清理',async t => {
  const directory = await mkdtemp(join(tmpdir(),'ddl-material-http-'));
  const objects = localBucket(join(directory,'objects')), database = join(directory,'test.sqlite');
  let app = await startServer({port:0,database:createDatabase(database),materials:objects});
  t.after(async () => { await app.close(); await rm(directory,{recursive:true,force:true}); });
  const call = async (path,method='GET',body,headers={}) => fetch(app.url+path,{method,headers:{Origin:app.url,...(body && !(body instanceof Uint8Array)?{'Content-Type':'application/json'}:{}),...headers},...(body===undefined?{}:{body:body instanceof Uint8Array?body:JSON.stringify(body)})});
  await call('/api/sync','POST',operation([change()]));
  const ids=[];
  for (const filename of ['课设.pdf','照片.png','模板.docx']) {
    const data=Buffer.from(`fixture: ${filename}`);
    const m=(await(await call('/api/materials','POST',{taskId:'task-one',kind:'file',originalName:filename,displayName:filename,size:data.length})).json()).material;
    assert.equal((await call(`/api/materials/${m.id}/content`,'PUT',data,{'Content-Type':'application/octet-stream'})).status,200);ids.push(m.id);
  }
  await app.close(); app = await startServer({port:0,database:createDatabase(database),materials:objects});
  assert.equal((await(await call('/api/materials')).json()).materials.length,3);
  assert.match(await(await call(`/api/materials/${ids[0]}/content`)).text(),/fixture/);
  await call('/api/sync','POST',operation([change('task-one',task(),1,true)]));
  assert.equal((await(await call('/api/materials')).json()).materials.length,0);
  assert.equal(app.db.sqlite.prepare('SELECT COUNT(*) n FROM task_materials').get().n,0);
});
