import test from 'node:test';
import assert from 'node:assert/strict';
import { createMaterials } from '../public/lib/materials.js';
import { handleRequest } from '../server/api.js';
import { applyOperation } from '../server/db.js';
import { createDatabase,operation,change,task } from './helpers.js';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localBucket } from '../scripts/local-bucket.mjs';

// DOM contract tests run real UI event handlers against real API/SQLite.
// They do not emulate browser layout, native file dialogs or PDF viewers.
class Element extends EventTarget {
  constructor(tag) { super();Object.assign(this,{tag,children:[],dataset:{},value:'',textContent:'',open:false,disabled:false,isConnected:true}); }
  setAttribute(k,v) { this[k]=v; }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children=nodes; }
  showModal() { this.open=true; }
  close() { this.open=false; }
  querySelectorAll(selectors) {
    return this.children.flatMap(c=>typeof c==='object' ? [...(selectors.split(',').includes(c.tag)?[c]:[]),...c.querySelectorAll(selectors)] : []);
  }
  contains(node) { return this===node || this.children.some(c=>typeof c==='object' && c.contains(node)); }
}
const flush = () => new Promise(resolve=>setTimeout(resolve,5));
async function until(fn) { for(let i=0;i<300;i++) { if(fn()) return;await flush(); } assert.fail('UI action did not settle'); }
test('资料UI多选上传进度、即时列表、链接、新标签下载、改名与排序事件',async t=>{
  const db=createDatabase(),directory=await mkdtemp(join(tmpdir(),'ddl-ui-')),originalFetch=globalThis.fetch,originalDocument=globalThis.document,originalXHR=globalThis.XMLHttpRequest;
  const env={DB:db,MATERIALS:localBucket(directory),LOCAL_DEV_AUTH_BYPASS:'true'};
  await applyOperation(db,operation([change()]));
  const record={kind:'task',id:'task-one',version:1,data:task()};
  const store=new EventTarget();Object.assign(store,{state:{outbox:[],records:[record]},sync:async()=>{}});
  const body=new Element('body'),toast=new Element('div');
  globalThis.document={body,activeElement:null,createElement:tag=>new Element(tag),createTextNode:t=>t,getElementById:()=>toast};
  globalThis.fetch=(path,options={})=>handleRequest(new Request(new URL(path,'http://localhost'),{...options,headers:{Origin:'http://localhost',...options.headers}}),env);
  const progress=[];
  globalThis.XMLHttpRequest=class {
    constructor(){this.upload={};}
    open(method,path){this.method=method;this.path=path;}
    setRequestHeader(){}
    async send(file){
      this.upload.onprogress({lengthComputable:true,loaded:1,total:file.size});progress.push('started');
      const result=await handleRequest(new Request(new URL(this.path,'http://localhost'),{method:'PUT',headers:{Origin:'http://localhost','Content-Length':String(file.size)},body:await file.arrayBuffer()}),env);
      this.upload.onprogress({lengthComputable:true,loaded:file.size,total:file.size});progress.push('complete');
      this.status=result.status;this.responseText=await result.text();this.onload();
    }
  };
  t.after(async()=>{globalThis.fetch=originalFetch;globalThis.document=originalDocument;globalThis.XMLHttpRequest=originalXHR;db.close();await rm(directory,{recursive:true,force:true});});
  const materials=createMaterials(store,()=>{});await materials.refresh();
  let row=materials.row(record);assert.equal(row.querySelectorAll('details').length,0);
  row.querySelectorAll('button')[0].dispatchEvent(new Event('click'));await flush();
  const dialog=body.children[0];await until(()=>dialog.open && !dialog.querySelectorAll('input')[0].disabled);
  const files=dialog.querySelectorAll('input').find(v=>v.type==='file');assert.equal(files.multiple,true);
  files.files=[new File(['%PDF test'],'要求.pdf'),new File(['text'],'说明.txt')];files.dispatchEvent(new Event('change'));
  await until(()=>db.sqlite.prepare("SELECT COUNT(*) n FROM task_materials WHERE state='ready'").get().n===2 && !files.disabled);
  assert.equal(progress.length,4);row=materials.row(record);assert.match(row.querySelectorAll('summary')[0].textContent,/（2）/);
  const links=row.querySelectorAll('a');assert.equal(links.length,2);assert.equal(links[0].target,'_blank');assert.match(links[0].rel,/noopener/);
  const form=dialog.querySelectorAll('form')[0],inputs=form.querySelectorAll('input');inputs[0].value='课程要求';inputs[1].value='https://example.edu/course';
  form.dispatchEvent(new Event('submit',{cancelable:true}));await until(()=>db.sqlite.prepare('SELECT COUNT(*) n FROM task_materials').get().n===3 && !files.disabled);
  const edits=dialog.querySelectorAll('div').filter(v=>v.className==='material-edit');assert.equal(edits.length,3);
  const rename=edits[0].querySelectorAll('input')[0];rename.value='新的显示名称';edits[0].querySelectorAll('button').find(v=>v.textContent==='保存名称').dispatchEvent(new Event('click'));
  await until(()=>db.sqlite.prepare("SELECT COUNT(*) n FROM task_materials WHERE display_name='新的显示名称'").get().n===1 && !files.disabled);
  const fresh=dialog.querySelectorAll('div').filter(v=>v.className==='material-edit');fresh[2].querySelectorAll('button').find(v=>v.textContent==='↑').dispatchEvent(new Event('click'));
  await until(()=>db.sqlite.prepare("SELECT sort_order FROM task_materials WHERE kind='link'").get().sort_order===1 && !files.disabled);
  assert.ok(dialog.querySelectorAll('a').some(v=>v.href?.includes('?download=1')));
});
