import test from 'node:test';
import assert from 'node:assert/strict';
import { sortTasks, completionChanges, validateRecord } from '../public/lib/model.js';
import { DEFAULT_DISPLAY, DEFAULT_GLOBAL, NUMERIC_SETTINGS, validateDisplay, applyDisplay, urgencyColor } from '../public/lib/settings.js';
import { exportBackup, parseBackup, importPlan } from '../public/lib/backup.js';
import { task } from './helpers.js';
const r = (id,overrides) => ({kind:'task',id,version:1,deleted:false,data:task(overrides)});
test('自动排序置顶、超时、正常、无日期及升降序',()=>{
  const list = [r('none',{deadline:null}),r('future',{deadline:5000}),r('overdue',{deadline:100}),r('pinned',{pinned:true,deadline:10000}),r('soon',{deadline:2000})];
  assert.deepEqual(sortTasks(list,'deadlineAsc',1000).map(r=>r.id),['pinned','overdue','soon','future','none']);
  assert.deepEqual(sortTasks(list,'deadlineDesc',1000).map(r=>r.id),['pinned','overdue','future','soon','none']);
  assert.deepEqual(sortTasks([r('b',{order:2}),r('a',{order:1})],'manual').map(r=>r.id),['a','b']);
  assert.deepEqual(sortTasks([r('normal',{order:1}),r('pinned',{order:9,pinned:true})],'manual').map(r=>r.id),['pinned','normal']);
});
test('重复任务生成标识固定、恢复后再完成不重复生成，保留完成记录',()=>{
  const original = r('task-one',{deadline:1000,repeat:{unit:'hour',interval:1,zone:'Asia/Shanghai',anchorDay:1}});
  const first = completionChanges(original,[original],2000);
  assert.equal(first.length,2); assert.equal(first[1].id,'task-one:1'); assert.equal(first[0].data.completed,true);
  assert.deepEqual(first[0].data.completionHistory,[2000]);
  assert.equal(completionChanges(original,[original,{kind:'task',id:'task-one:1',deleted:true}],2000).length,1);
  const restored = completionChanges({...original,data:first[0].data},[],3000);
  assert.equal(restored[0].data.completed,false); assert.equal(restored.length,1);
});
test('全部数字显示参数可精确设置并集中输出 CSS Variables',()=>{
  const variables = new Map(),root = {style:{setProperty:(k,v)=>variables.set(k,v)},dataset:{}};
  for (const [key,,min,max,,unit] of NUMERIC_SETTINGS) {
    if (['redHours','orangeHours','lightHours'].includes(key)) continue;
    const display = {...DEFAULT_DISPLAY,[key]:max}; validateDisplay(display); applyDisplay(display,root);
    assert.equal(variables.get(`--${key}`),`${max}${unit}`);
    assert.throws(()=>validateDisplay({...display,[key]:min-1}));
  }
  assert.throws(()=>validateDisplay({...DEFAULT_DISPLAY,redHours:100}));
  assert.throws(()=>validateDisplay({...DEFAULT_DISPLAY,font:'__proto__'}));
});
test('紧迫颜色阈值及关闭颜色提示',()=>{
  const d = DEFAULT_DISPLAY;
  assert.equal(urgencyColor(0,1,d),d.redColor);
  assert.equal(urgencyColor(73*3600000,0,d),d.countdownColor);
  assert.equal(urgencyColor(72*3600000,0,d),d.lightColor);
  assert.equal(urgencyColor(23*3600000,0,d),d.orangeColor);
  assert.equal(urgencyColor(1,0,{...d,urgencyColors:false}),d.countdownColor);
});
test('JSON完整往返、分类关系与完成记录，导入不覆盖现有项目和墓碑',()=>{
  const existing = [r('task-one',{title:'服务器新版本'}),{kind:'category',id:'homework',data:{name:'课程',color:'#123456'},version:2,deleted:false}];
  const imported = [r('task-one',{title:'备份版本',completionHistory:[1,2]}),{kind:'category',id:'homework',data:{name:'作业',color:'#111111'},deleted:false}];
  const backup = parseBackup(JSON.stringify(exportBackup(imported)));
  const plan = importPlan(backup,existing);
  assert.equal(plan.length,2); assert.notEqual(plan[0].id,'task-one'); assert.equal(plan[0].data.category,plan[1].id);
  assert.deepEqual(plan[0].data.completionHistory,[1,2]);
  assert.equal(importPlan(exportBackup(existing),existing).length,0);
  const deleted = [{...existing[0],deleted:true}];
  assert.notEqual(importPlan(backup,deleted)[0].id,'task-one');
  assert.throws(()=>parseBackup('{"app":"DDL","schemaVersion":9,"records":[]}'));
  assert.throws(()=>parseBackup('garbage'));
  assert.throws(()=>parseBackup(JSON.stringify(exportBackup([r('bad',{title:''})]))));
});
test('全局和设备显示设置校验',()=>{
  validateRecord('settings','global',DEFAULT_GLOBAL);
  validateRecord('settings','mobile',DEFAULT_DISPLAY);
  assert.throws(()=>validateRecord('settings','global',{...DEFAULT_GLOBAL,timezone:'garbage'}));
  assert.throws(()=>validateRecord('settings','global',{...DEFAULT_GLOBAL,timezone:undefined}));
  assert.throws(()=>validateRecord('task','x',task({repeat:{unit:'day',interval:1,zone:'bad'}})));
});
test('导入发生冲突的重复任务系列后，下一次标识仍对应已导入的下一次',()=>{
  const root=r('task-one',{title:'备份根任务',completed:true,repeat:{unit:'day',interval:1,zone:'Asia/Shanghai',anchorDay:13}});
  const next=r('task-one:1',{title:'备份下一次',occurrence:1});
  const plan=importPlan(exportBackup([root,next]),[r('task-one',{title:'新版本'}),r('task-one:1',{title:'新下一次'})]);
  assert.notEqual(plan[0].id,'task-one');assert.equal(plan[1].id,`${plan[0].data.seriesId}:1`);
  const restored={kind:'task',id:plan[0].id,version:1,data:{...plan[0].data,completed:false}};
  assert.equal(completionChanges(restored,[restored,{kind:'task',id:plan[1].id,data:plan[1].data}],root.data.deadline).length,1);
});
