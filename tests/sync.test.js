import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase,task,change,operation,transport } from './helpers.js';
import { applyOperation, getSnapshot, getChanges } from '../server/db.js';
import { Store } from '../public/lib/store.js';
import { memoryStorage } from '../public/lib/storage.js';
import { completionChanges,chunkChanges } from '../public/lib/model.js';
import { handleRequest } from '../server/api.js';
import { localBucket } from '../scripts/local-bucket.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
async function client(db) { return new Store(memoryStorage(),{fetcher:transport(db),channel:false}).init(); }

test('默认fetch保持浏览器全局接收者，原待同步队列正常提交并允许添加附件',async t=>{
  const db=createDatabase(),originalFetch=globalThis.fetch,storage=memoryStorage();
  const directory=await mkdtemp(join(tmpdir(),'ddl-sync-upload-'));
  const env={DB:db,MATERIALS:localBucket(directory),LOCAL_DEV_AUTH_BYPASS:'true'};
  const realTransport=(path,options={})=>handleRequest(new Request(new URL(path,'http://localhost:8788'),{...options,headers:{Origin:'http://localhost:8788',...options.headers}}),env);
  let wrongReceiver=0;
  // Native browser fetch rejects Store as its receiver (Illegal invocation).
  // Node fetch and previous injected transports do not expose this regression.
  globalThis.fetch=function(...args) {
    if(this!==globalThis){wrongReceiver++;throw new TypeError('Illegal invocation');}
    return realTransport(...args);
  };
  t.after(async()=>{globalThis.fetch=originalFetch;db.close();await rm(directory,{recursive:true,force:true});});
  const offline=await new Store(storage,{fetcher:()=>Promise.reject(new TypeError('Failed to fetch')),channel:false}).init();
  t.after(()=>offline.close());
  await offline.enqueue([change('waiting-browser-task')]);await offline.sync();
  const originalOperation=structuredClone(offline.state.outbox[0]);
  const restored=await new Store(storage,{channel:false}).init();t.after(()=>restored.close());
  restored.lastError='Illegal invocation';await restored.sync();
  assert.equal(restored.status,'已同步');assert.equal(wrongReceiver,0);
  assert.equal(restored.state.outbox.length,0);assert.equal(restored.lastError,null);
  assert.equal(restored.state.conflict,null);
  assert.equal(db.sqlite.prepare('SELECT accepted FROM receipts WHERE id=?').get(originalOperation.id).accepted,1);
  assert.equal((await getSnapshot(db)).records.find(r=>r.id==='waiting-browser-task').data.title,'测试任务');
  const link=await realTransport('/api/materials',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'link',taskId:'waiting-browser-task',displayName:'资料入口验证',url:'https://example.edu/course'})});
  assert.equal(link.status,201);
  const reserve=await realTransport('/api/materials',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'file',taskId:'waiting-browser-task',displayName:'同步验证.txt',originalName:'同步验证.txt',size:5})});
  assert.equal(reserve.status,201);const material=(await reserve.json()).material;
  const uploaded=await realTransport(`/api/materials/${material.id}/content`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','Content-Length':'5'},body:'hello'});
  assert.equal(uploaded.status,200);
  assert.equal(await(await realTransport(`/api/materials/${material.id}/content`)).text(),'hello');
});
test('实际SQLite schema、触发器、CAS更新、幂等重试及增量同步',async t=>{
  const db = createDatabase(); t.after(()=>db.close());
  const initial = await getSnapshot(db); assert.equal(initial.records.length,4);
  const op = operation([change()]);
  assert.equal((await applyOperation(db,op)).accepted,true);
  assert.equal((await applyOperation(db,op)).accepted,true);
  assert.equal((await getSnapshot(db)).records.find(r=>r.id==='task-one').version,1);
  assert.equal((await applyOperation(db,operation([change('task-one',task({title:'新标题'}),1)]))).accepted,true);
  const stale = await applyOperation(db,operation([change('task-one',task({title:'旧标题'}),1)]));
  assert.equal(stale.accepted,false); assert.equal(stale.records[0].data.title,'新标题');
  const delta = await getChanges(db,initial.cursor); assert.equal(delta.records.length,2); assert.equal(delta.cursor,initial.cursor+2);
  const reused = {...op,changes:[change('other-task')]}; assert.equal((await applyOperation(db,reused)).accepted,false);
});
test('删除墓碑拒绝旧设备更新和相同ID重建',async t=>{
  const db = createDatabase(); t.after(()=>db.close());
  await applyOperation(db,operation([change()]));
  assert.equal((await applyOperation(db,operation([change('task-one',task(),1,true)]))).accepted,true);
  assert.equal((await applyOperation(db,operation([change('task-one',task(),1)]))).accepted,false);
  assert.equal((await applyOperation(db,operation([change('task-one',task(),2)]))).accepted,false);
  assert.equal((await applyOperation(db,operation([change()]))).accepted,false);
});
test('重复完成与下一次任务原子提交，竞争完成只产生一次',async t=>{
  const db = createDatabase(); t.after(()=>db.close());
  const data = task({repeat:{unit:'day',interval:1,zone:'Asia/Shanghai',anchorDay:13}});
  await applyOperation(db,operation([change('task-one',data)]));
  const original = (await getSnapshot(db)).records.find(r=>r.id==='task-one');
  const group = completionChanges(original,[original],data.deadline);
  const results = await Promise.all([applyOperation(db,operation(group)),applyOperation(db,operation(group))]);
  assert.deepEqual(results.map(r=>r.accepted),[true,false]);
  const records = (await getSnapshot(db)).records.filter(r=>r.kind==='task');
  assert.equal(records.length,2); assert.equal(records.filter(r=>r.data.completed).length,1);
});
test('一个原子组中任何版本不符，全部修改均不落库',async t=>{
  const db = createDatabase(); t.after(()=>db.close());
  await applyOperation(db,operation([change()]));
  assert.equal((await applyOperation(db,operation([change('task-one',task({title:'不该保存'}),99),change('must-not-exist')]))).accepted,false);
  assert.equal((await getSnapshot(db)).records.some(r=>r.id==='must-not-exist'),false);
});
test('离线队列持久化、恢复同步、两设备重进获取最新数据',async t=>{
  const db = createDatabase(), storage = memoryStorage(); t.after(()=>db.close());
  let online = false;
  const fetcher = (...args) => online ? transport(db)(...args) : Promise.reject(new Error('offline'));
  const a = await new Store(storage,{fetcher,channel:false}).init(); t.after(()=>a.close());
  await a.enqueue([change()]); await a.sync(); assert.equal(a.state.outbox.length,1);
  const reopened = await new Store(storage,{fetcher,channel:false}).init(); t.after(()=>reopened.close());
  assert.equal(reopened.records.find(r=>r.id==='task-one').data.title,'测试任务');
  online = true; await reopened.sync(); assert.equal(reopened.state.outbox.length,0);
  const b = await client(db); t.after(()=>b.close()); await b.sync();
  assert.equal(b.records.find(r=>r.id==='task-one').data.title,'测试任务');
  await b.put('task','task-one',task({title:'设备B修改'})); await b.sync(); await reopened.sync();
  assert.equal(reopened.records.find(r=>r.id==='task-one').data.title,'设备B修改');
});
test('两设备同时改同一任务：显式冲突，不丢本地修改，可选服务器版本',async t=>{
  const db = createDatabase(); t.after(()=>db.close()); await applyOperation(db,operation([change()]));
  const a = await client(db), b = await client(db); t.after(()=>{a.close();b.close();}); await a.sync(); await b.sync();
  await a.put('task','task-one',task({title:'A'})); await b.put('task','task-one',task({title:'B'}));
  await a.sync(); await b.sync(); assert.ok(b.state.conflict); assert.equal(b.records.find(r=>r.id==='task-one').data.title,'B');
  await b.resolveConflict(false); await b.sync(); assert.equal(b.records.find(r=>r.id==='task-one').data.title,'A');
});
test('本地冲突保留版本与相关后续编辑，远端已删除时另存新任务',async t=>{
  const db = createDatabase(); t.after(()=>db.close()); await applyOperation(db,operation([change()]));
  const a = await client(db), b = await client(db); t.after(()=>{a.close();b.close();}); await a.sync(); await b.sync();
  await b.put('task','task-one',task({title:'本地编辑1'})); await b.put('task','task-one',task({title:'本地编辑2'}));
  await a.put('task','task-one',task(),true); await a.sync(); await b.sync(); assert.ok(b.state.conflict);
  await b.resolveConflict(true); await b.sync();
  const records = (await getSnapshot(db)).records.filter(r=>r.kind==='task');
  assert.equal(records.length,2); assert.equal(records.find(r=>r.id==='task-one').deleted,true);
  assert.equal(records.find(r=>!r.deleted).data.title,'本地编辑2');
});
test('不同任务的并发修改互不覆盖，连续离线编辑版本顺序正确',async t=>{
  const db = createDatabase(); t.after(()=>db.close());
  const a = await client(db),b = await client(db); t.after(()=>{a.close();b.close();});
  await a.enqueue([change('a'),change('b')]); await a.sync(); await b.sync();
  await a.put('task','a',task({title:'A'})); await a.put('task','a',task({title:'A2'})); await b.put('task','b',task({title:'B'}));
  await Promise.all([a.sync(),b.sync()]); await a.sync(); await b.sync();
  assert.equal(a.state.conflict,null); assert.equal(b.state.conflict,null);
  assert.equal(b.records.find(r=>r.id==='a').data.title,'A2'); assert.equal(a.records.find(r=>r.id==='b').data.title,'B');
});
test('写入已提交但响应丢失，原操作ID重试不会二次递增版本',async t=>{
  const db=createDatabase();t.after(()=>db.close());let drop=true;
  const fetcher=async(path,options)=>{const response=await transport(db)(path,options);if(options?.method==='POST'&&drop){drop=false;throw new Error('lost response');}return response;};
  const a=await new Store(memoryStorage(),{fetcher,channel:false}).init();t.after(()=>a.close());
  await a.enqueue([change()]);await a.sync();assert.equal(a.state.outbox.length,1);
  assert.equal((await getSnapshot(db)).records.find(r=>r.id==='task-one').version,1);
  await a.sync();assert.equal(a.state.outbox.length,0);assert.equal((await getSnapshot(db)).records.find(r=>r.id==='task-one').version,1);
});
test('增量分页超过500条不跳过记录',async t=>{
  const db=createDatabase();t.after(()=>db.close());const cursor=(await getSnapshot(db)).cursor;
  for(let start=0;start<510;start+=50) await applyOperation(db,operation(Array.from({length:Math.min(50,510-start)},(_,i)=>change(`paged-${start+i}`))));
  const first=await getChanges(db,cursor),second=await getChanges(db,first.cursor);
  assert.equal(first.more,true);assert.equal(first.records.length,500);assert.equal(second.records.length,10);assert.equal(second.cursor,cursor+510);
});
test('共享持久化状态的两个标签页拒绝旧的本地版本',async t=>{
  const storage=memoryStorage(),db=createDatabase();t.after(()=>db.close());let tail=Promise.resolve();
  const lock=fn=>{const next=tail.then(fn);tail=next.catch(()=>{});return next;};
  const options={fetcher:transport(db),channel:false,lock};
  const a=await new Store(storage,options).init(),b=await new Store(storage,options).init();t.after(()=>{a.close();b.close();});
  await a.enqueue([change()]);await b.reload();const old=b.records.find(r=>r.id==='task-one');
  await a.put('task','task-one',task({title:'另一标签页'}));
  await assert.rejects(()=>b.enqueue([{...change('task-one',task({title:'过期表单'}),old.version)}]),/刚刚发生变化/);
});
test('重复任务完成遇远端删除，保留本地时整组系列引用一致且不重复生成',async t=>{
  const db=createDatabase();t.after(()=>db.close());const data=task({repeat:{unit:'hour',interval:1,zone:'Asia/Shanghai',anchorDay:13}});
  await applyOperation(db,operation([change('task-one',data)]));
  const a=await client(db),b=await client(db);t.after(()=>{a.close();b.close();});await a.sync();await b.sync();
  const original=b.records.find(r=>r.id==='task-one');await b.enqueue(completionChanges(original,b.records,data.deadline));
  await a.put('task','task-one',data,true);await a.sync();await b.sync();assert.ok(b.state.conflict);
  await b.resolveConflict(true);await b.sync();
  const copied=b.active.filter(r=>r.kind==='task'),root=copied.find(r=>r.data.completed),next=copied.find(r=>!r.data.completed);
  assert.equal(copied.length,2);assert.equal(next.id,`${root.data.seriesId}:1`);
  const undo=completionChanges(root,b.records);await b.enqueue(undo);await b.sync();
  const restored=b.records.find(r=>r.id===root.id);assert.equal(completionChanges(restored,b.records).length,1);
});
test('大量中文长备注按UTF-8字节分组，可通过真实API完成导入同步',async t=>{
  const db=createDatabase();t.after(()=>db.close());const a=await client(db);t.after(()=>a.close());
  const changes=Array.from({length:35},(_,i)=>change(`large-${i}`,task({notes:'中'.repeat(20000)})));
  const batches=chunkChanges(changes);assert.ok(batches.length>1);
  for(const batch of batches) await a.enqueue(batch);await a.sync();
  assert.equal(a.state.outbox.length,0);assert.equal((await getSnapshot(db)).records.filter(r=>r.kind==='task').length,35);
});
test('Access登录重定向识别为会话失效，保留离线队列并停止自动重试',async t=>{
  const a=await new Store(memoryStorage(),{channel:false,fetcher:async()=>({type:'opaqueredirect',status:0})}).init();t.after(()=>a.close());
  await a.enqueue([change()]);await a.sync();assert.match(a.status,/登录已失效/);assert.equal(a.state.outbox.length,1);
});
