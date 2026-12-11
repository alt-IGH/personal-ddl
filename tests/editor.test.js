import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditor } from '../public/lib/editor.js';
import { DEFAULT_GLOBAL } from '../public/lib/settings.js';
import { task } from './helpers.js';
import { HOUR,MINUTE,fromWall } from '../public/lib/time.js';

// Minimal DOM contract, not a rendering engine: these tests execute the real
// editor event handlers, catch conversion/save regressions, and make no claim
// about browser layout or touch behavior.
class Field extends EventTarget {
  constructor() { super(); this.value='';this.hidden=false;this.disabled=false;this.checked=false;this.textContent='';this.open=false;this.children=[]; }
  setAttribute(key,value) { this[key]=value; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children=children; }
  focus() {}
  showModal() { this.open=true; }
  close() { this.open=false;this.dispatchEvent(new Event('close')); }
}
function fixture() {
  const fields = new Map(),get=id=>{if(!fields.has(id))fields.set(id,new Field());return fields.get(id);};
  globalThis.document={getElementById:get,createElement:()=>new Field(),createTextNode:t=>t};
  get('task-form').reset=()=>{for(const field of fields.values()){field.value='';field.checked=false;}get('task-repeat').value='none';};
  const saved=[],store={active:[],records:[],enqueue:async changes=>{saved.push(structuredClone(changes));}};
  const open=createEditor(store,()=>DEFAULT_GLOBAL);
  const input=(id,value)=>{get(id).value=String(value);get(id).dispatchEvent(new Event('input'));};
  const save=async()=>{get('task-form').dispatchEvent(new Event('submit',{cancelable:true}));await Promise.resolve();await Promise.resolve();};
  return {get,open,input,save,saved};
}
test('编辑器真实输入事件允许252小时34分钟及90分钟，保存不会重新延后',async t=>{
  const f=fixture(),realNow=Date.now;let now=Date.UTC(2026,11,10,10,0,12,345);Date.now=()=>now;t.after(()=>{Date.now=realNow;delete globalThis.document;});
  f.open();f.get('task-title').value='作业';f.input('relative-hours',252);f.input('relative-minutes',34);
  const expected=now+252*HOUR+34*MINUTE;
  assert.equal(f.get('relative-hours').value,'252');
  now+=20000;await f.save();assert.equal(f.saved[0][0].data.deadline,expected);
  f.open();f.get('task-title').value='90分钟';f.input('relative-minutes',90);await f.save();assert.equal(f.saved[1][0].data.deadline,now+90*MINUTE);
});
test('快捷转换后等待再保存不漂移；模糊日期要求手动补充时分',async t=>{
  const f=fixture(),realNow=Date.now;let now=Date.UTC(2026,11,10,10,0,0,123);Date.now=()=>now;t.after(()=>{Date.now=realNow;delete globalThis.document;});
  f.open();f.get('task-title').value='快捷';f.input('quick-time','252h34m');
  await new Promise(resolve=>setTimeout(resolve,400));
  const expected=now+252*HOUR+34*MINUTE;now+=60000;await f.save();assert.equal(f.saved[0][0].data.deadline,expected);
  f.open();f.get('task-title').value='明天';f.input('quick-time','明天');await f.save();assert.equal(f.saved.length,1);assert.match(f.get('editor-error').textContent,/时分/);
  f.input('absolute-hour','18');f.input('absolute-minute','30');await f.save();assert.equal(f.saved[1][0].data.deadline,fromWall('2026-12-11','18:30','Asia/Shanghai'));
});
test('编辑已有任务仅修改标题，绝对时间戳及毫秒完全保持',async t=>{
  const f=fixture();t.after(()=>delete globalThis.document);
  const original={kind:'task',id:'existing',version:7,data:task({deadline:Date.UTC(2026,11,13,10,30,49,987)})};
  f.open(original);f.get('task-title').value='改名';await f.save();
  assert.equal(f.saved[0][0].baseVersion,7);assert.equal(f.saved[0][0].data.deadline,original.data.deadline);
});
test('编辑器绝对日期时分自动反算相对值，超时编辑不会覆盖原始时间',async t=>{
  const f=fixture(),realNow=Date.now,now=Date.UTC(2026,11,10,10,30);Date.now=()=>now;t.after(()=>{Date.now=realNow;delete globalThis.document;});
  f.open();f.get('task-title').value='绝对';f.input('absolute-date','2026-12-13');f.input('absolute-hour','18');f.input('absolute-minute','30');
  assert.equal(Number(f.get('relative-days').value),3);assert.equal(Number(f.get('relative-hours').value),0);await f.save();
  const original={kind:'task',id:'past',version:1,data:task({deadline:now-HOUR})};f.open(original);assert.match(f.get('relative-hint').textContent,/已过去/);await f.save();assert.equal(f.saved[1][0].data.deadline,now-HOUR);
});
test('无截止时间普通待办与重复任务的输入约束',async t=>{
  const f=fixture();t.after(()=>delete globalThis.document);
  f.open();f.get('task-title').value='普通待办';f.get('has-deadline').checked=false;await f.save();assert.equal(f.saved[0][0].data.deadline,null);
  f.open();f.get('task-title').value='错误重复';f.get('has-deadline').checked=false;f.get('task-repeat').value='day';await f.save();assert.equal(f.saved.length,1);assert.match(f.get('editor-error').textContent,/需要设置/);
});
