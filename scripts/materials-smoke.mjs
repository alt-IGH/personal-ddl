import assert from 'node:assert/strict';
import process from 'node:process';
const base = process.env.DDL_LOCAL_URL || 'http://127.0.0.1:8790';
if (!['localhost','127.0.0.1'].includes(new URL(base).hostname) || new URL(base).protocol !== 'http:') throw new Error('Only local emulators are allowed.');
const call = (path,method='GET',body,headers={}) => fetch(new URL(path,base),{
  method, headers:{ Origin:base,...(body!==undefined && !(body instanceof Uint8Array) ? {'Content-Type':'application/json'} : {}),...headers },
  ...(body===undefined ? {} : {body:body instanceof Uint8Array ? body : JSON.stringify(body)})
});
const json = async (path,method,body,status=200) => {
  const r=await call(path,method,body); assert.equal(r.status,status,await r.clone().text());return r.json();
};
const id=crypto.randomUUID(),now=Date.now();
const data={title:'资料功能本地模拟器测试',notes:'测试数据',category:'homework',deadline:now+3600000,estimateMinutes:null,completed:false,pinned:false,createdAt:now,modifiedAt:now,order:now,completionHistory:[],repeat:null,seriesId:id,occurrence:0};
const sync = (deleted=false) => json('/api/sync','POST',{id:crypto.randomUUID(),changes:[{kind:'task',id,data,baseVersion:deleted?1:0,deleted}]});
await sync();
try {
  const uploaded=[];
  for (const filename of ['课程要求.pdf','图片.png','说明.txt','笔记.md','模板.docx','表格.xlsx','演示.pptx','压缩包.zip','压缩包.7z']) {
    const bytes = new TextEncoder().encode(`streaming fixture ${filename}`);
    const m=(await json('/api/materials','POST',{taskId:id,kind:'file',originalName:filename,displayName:filename,size:bytes.length},201)).material;
    const put=await call(`/api/materials/${m.id}/content`,'PUT',bytes,{'Content-Type':'application/octet-stream'});
    assert.equal(put.status,200,await put.clone().text()); uploaded.push(m);
    const content=await call(`/api/materials/${m.id}/content`); assert.equal(content.status,200);assert.equal(content.headers.get('Content-Range'),null);assert.deepEqual(new Uint8Array(await content.arrayBuffer()),bytes);
    assert.equal(content.headers.get('Cache-Control'),'private, no-store');
    const range=await call(`/api/materials/${m.id}/content`,'GET',undefined,{Range:'bytes=0-3'});
    assert.equal(range.status,206);assert.equal(await range.text(),'stre');
    const download=await call(`/api/materials/${m.id}/content?download=1`);assert.match(download.headers.get('Content-Disposition'),/^attachment/);await download.arrayBuffer();
    assert.equal((await call(`/api/materials/${m.id}/content`,'PUT',bytes,{'Content-Type':'application/octet-stream'})).status,404);
  }
  const link=(await json('/api/materials','POST',{taskId:id,kind:'link',displayName:'课程网页',url:'https://example.edu/course'},201)).material;
  await json(`/api/materials/${link.id}`,'PATCH',{version:1,displayName:'新名称'});
  await json(`/api/materials/${link.id}`,'PATCH',{version:1,displayName:'过时名称'},409);
  await json('/api/materials','POST',{taskId:id,kind:'link',displayName:'错误URL',url:'javascript:alert(1)'},400);
  const materials=(await json('/api/materials')).materials.filter(m=>m.taskId===id);
  await json('/api/materials/reorder','POST',{taskId:id,items:[...materials].reverse().map(m=>({id:m.id,version:m.version}))});
  assert.equal((await json('/api/materials')).materials.filter(m=>m.taskId===id)[0].id,link.id);
  const deleted=await json(`/api/materials/${uploaded[0].id}`,'DELETE');assert.equal(deleted.cleanupPending,false);
  await json(`/api/materials/${uploaded[0].id}/content`,'GET',undefined,404);
  // Exercise a larger known-length browser-style body through real workerd/R2.
  const bytes=new Uint8Array(2*1024*1024).fill(65);
  const large=(await json('/api/materials','POST',{taskId:id,kind:'file',originalName:'large.zip',displayName:'large.zip',size:bytes.length},201)).material;
  assert.equal((await call(`/api/materials/${large.id}/content`,'PUT',bytes,{'Content-Type':'application/octet-stream'})).status,200);
  const cross=await call(`/api/materials/${large.id}`,'DELETE',undefined,{Origin:'https://evil.example'});assert.equal(cross.status,403);
  await sync(true);
  await json('/api/materials/cleanup','POST');
  assert.equal((await json('/api/materials')).materials.filter(m=>m.taskId===id).length,0);
  await json(`/api/materials/${large.id}/content`,'GET',undefined,404);
  console.log('PASS: real Pages Functions + D1 + private R2 emulator: 9 file types, streamed 2 MiB PUT, read/range/download, links, CAS rename, atomic reorder, delete cleanup, task lifecycle, origin rejection.');
} finally {
  await sync(true).catch(()=>{});
  await json('/api/materials/cleanup','POST').catch(()=>{});
}
