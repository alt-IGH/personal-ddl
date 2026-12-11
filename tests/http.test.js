import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../scripts/local-server.mjs';
import { createDatabase,task,operation,change } from './helpers.js';
test('实际HTTP服务加载页面/模块并端到端持久化任务，非公开路径不可读取',async t=>{
  const app=await startServer({port:0,database:createDatabase()});t.after(()=>app.close());
  const page=await fetch(app.url);assert.equal(page.status,200);assert.match(await page.text(),/id="relative-hours"/);
  const module=await fetch(`${app.url}/lib/editor.js`);assert.equal(module.status,200);assert.match(module.headers.get('Content-Type'),/javascript/);
  const posted=await fetch(`${app.url}/api/sync`,{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:JSON.stringify(operation([change('http-task',task())]))});
  assert.equal(posted.status,200);assert.equal((await posted.json()).accepted,true);
  const snapshot=await(await fetch(`${app.url}/api/sync`)).json();assert.equal(snapshot.records.find(r=>r.id==='http-task').data.title,'测试任务');
  assert.equal((await fetch(`${app.url}/server/auth.js`)).status,404);
  assert.equal((await fetch(`${app.url}/.local/ddl.sqlite`)).status,404);
  assert.equal((await fetch(`${app.url}/api/sync`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
});
