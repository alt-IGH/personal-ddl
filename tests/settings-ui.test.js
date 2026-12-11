import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettings } from '../public/lib/settings-ui.js';
import { DEFAULT_GLOBAL,DEFAULT_DISPLAY } from '../public/lib/settings.js';
class Node extends EventTarget {
  constructor(tag='div'){super();this.tagName=tag;this.value='';this.checked=false;this.hidden=false;this.open=false;this.children=[];this.validity={valid:true};this.style={};}
  setAttribute(key,value){this[key]=value;}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;this.textContent=nodes.map(n=>typeof n==='string'?n:n.textContent||'').join('');}
  showModal(){this.open=true;}
  close(){this.open=false;this.dispatchEvent(new Event('close'));}
}
function setup(){
  const fields=new Map(),get=id=>{if(!fields.has(id))fields.set(id,new Node());return fields.get(id);};
  globalThis.document={getElementById:get,createElement:tag=>new Node(tag),createTextNode:t=>t};
  let records=[],preview;
  const store={get records(){return records;},get active(){return records.filter(r=>!r.deleted);},enqueue:async changes=>{
    for(const c of changes){const old=records.find(r=>r.kind===c.kind&&r.id===c.id);if((old?.version||0)!==c.baseVersion)throw new Error('记录刚刚发生变化');}
    for(const c of changes){records=records.filter(r=>!(r.kind===c.kind&&r.id===c.id));records.push({...c,version:c.baseVersion+1});}
  }};
  const global=()=>store.records.find(r=>r.id==='global')?.data||DEFAULT_GLOBAL;
  const display=()=>global().displayScope==='unified'?global().display:store.records.find(r=>r.id==='mobile')?.data||global().display;
  const settings=createSettings(store,global,display,()=> 'mobile',(g,d)=>{preview=d;});
  const walk=node=>[node,...(node?.children||[]).flatMap(n=>typeof n==='object'?walk(n):[])];
  const control=(label)=>walk(get('display-controls')).find(n=>n['aria-label']===label);
  const input=(node,value)=>{node.value=String(value);node.dispatchEvent(new Event('input'));};
  return{get,store,settings,control,input,byId:id=>walk(get('display-controls')).find(n=>n.id===id),get preview(){return preview;}};
}
test('设置面板数值与滑块双向联动，精确字重、间距实时预览并持久化',async()=>{
  const f=setup();f.settings.open();
  f.input(f.control('字体粗细'),451);assert.equal(f.preview.fontWeight,451);assert.equal(f.control('字体粗细滑块').value,451);
  f.input(f.control('字间距滑块'),1.7);assert.equal(f.preview.letterSpacing,1.7);assert.equal(f.control('字间距').value,1.7);
  f.input(f.control('任务垂直间距'),37);f.input(f.control('任务内部间距'),13);await f.settings.flush();
  const global=f.store.records.find(r=>r.id==='global');assert.equal(global.data.display.taskGap,37);assert.equal(global.data.display.elementGap,13);assert.equal(global.data.display.fontWeight,451);
});
test('统一与手机独立显示设置切换，并分别持久化',async()=>{
  const f=setup();f.settings.open();f.get('display-scope').value='separate';f.get('display-scope').dispatchEvent(new Event('change'));await Promise.resolve();await Promise.resolve();
  f.input(f.control('任务标题字号'),29);await f.settings.flush();
  assert.equal(f.store.records.find(r=>r.id==='global').data.displayScope,'separate');
  assert.equal(f.store.records.find(r=>r.id==='mobile').data.titleSize,29);
  assert.equal(f.store.records.find(r=>r.id==='global').data.display.titleSize,DEFAULT_DISPLAY.titleSize);
});
test('打开设置后其他标签页先更新，旧面板的保存被拒绝',async()=>{
  const f=setup();f.settings.open();
  await f.store.enqueue([{kind:'settings',id:'global',data:structuredClone(DEFAULT_GLOBAL),baseVersion:0,deleted:false}]);
  f.input(f.control('任务标题字号'),30);await f.settings.flush();
  assert.equal(f.store.records.find(r=>r.id==='global').data.display.titleSize,DEFAULT_DISPLAY.titleSize);
  assert.match(f.get('settings-error').children[0],/未保存/);
});
test('秒数开关与五种格式联动，关闭秒数确实切回无秒格式',async()=>{
  const f=setup();f.settings.open();const format=f.byId('display-format');format.value='hms';format.dispatchEvent(new Event('change'));
  assert.equal(f.preview.showSeconds,true);assert.equal(f.preview.format,'hms');
  const checkbox=f.byId('display-showSeconds');checkbox.checked=false;checkbox.dispatchEvent(new Event('change'));
  assert.equal(f.preview.showSeconds,false);assert.equal(f.preview.format,'hm');await f.settings.flush();
});
