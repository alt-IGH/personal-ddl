import { $, el, toast, bindCloseButtons } from './lib/dom.js';
import { openStorage } from './lib/storage.js';
import { Store } from './lib/store.js';
import { sortTasks, completionChanges, keyOf, chunkChanges } from './lib/model.js';
import { DEFAULT_DISPLAY, DEFAULT_GLOBAL, applyDisplay, urgencyColor } from './lib/settings.js';
import { countdown, fullDate } from './lib/time.js';
import { createEditor } from './lib/editor.js';
import { createSettings } from './lib/settings-ui.js';
import { createMaterials } from './lib/materials.js';

bindCloseButtons();
let store;
try { store = await new Store(await openStorage()).init(); }
catch {
  $('tasks').replaceChildren(el('p', { class: 'error', text: '无法打开本地数据库。请允许此网站使用浏览器存储后重新加载；为避免丢失离线修改，暂不允许编辑。' }));
  $('add-task').disabled = true; $('open-settings').disabled = true;
  throw new Error('IndexedDB unavailable');
}
const mobile = matchMedia('(max-width: 600px)');
const device = () => mobile.matches ? 'mobile' : 'desktop';
let previewGlobal = null, previewDisplay = null;
function getGlobal() { return previewGlobal || store.active.find(r => r.kind === 'settings' && r.id === 'global')?.data || DEFAULT_GLOBAL; }
function getDisplay() {
  if (previewDisplay) return previewDisplay;
  const global = getGlobal();
  return global.displayScope === 'unified' ? global.display : store.active.find(r => r.kind === 'settings' && r.id === device())?.data || global.display || DEFAULT_DISPLAY;
}
let filter = 'all', query = '', sort = localStorage.getItem('ddl-sort') || 'deadlineAsc';
if (!['deadlineAsc','deadlineDesc','created','manual'].includes(sort)) sort = 'deadlineAsc';
let grouped = localStorage.getItem('ddl-group') === 'true', draggingId = null;
const openEditor = createEditor(store, getGlobal);
const settings = createSettings(store, getGlobal, getDisplay, device, (global, display) => { previewGlobal = global; previewDisplay = display; render(); });
const materials = createMaterials(store, render);
let categorySource = null, categoryCache = [];
const categories = () => {
  if (categorySource !== store.records) { categorySource = store.records; categoryCache = categorySource.filter(r => r.kind === 'category' && !r.deleted); }
  return categoryCache;
};
const categoryId = task => categories().some(c => c.id === task.data.category) ? task.data.category : '__uncategorized';
function filteredTasks() {
  return store.active.filter(r => r.kind === 'task' && (filter === 'all' || categoryId(r) === filter) && `${r.data.title}\n${r.data.notes}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
}
async function act(action) { try { await action(); } catch (error) { toast(error.message); } }
function taskRow(record) {
  const data = record.data, display = getDisplay(), global = getGlobal();
  const body = el('div', { class: 'task-body', tabIndex: 0, role: 'button', 'aria-label': `编辑 ${data.title}`, onclick: () => openEditor(record), onkeydown: event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openEditor(record); }
  } });
  const title = el('div', { class: 'task-title' });
  if (data.pinned) title.append(el('span', { class: 'pin-mark', text: '置顶' }));
  title.append(document.createTextNode(data.title)); body.append(title);
  const counter = el('div', { class: 'task-countdown', text: data.completed ? '已完成' : countdown(data.deadline, Date.now(), display.format, display.showSeconds) });
  counter.dataset.taskCountdown = record.id; body.append(counter);
  if (display.showDate && data.deadline !== null) body.append(el('div', { class: 'task-date', text: fullDate(data.deadline, global.timezone, display.showWeekday) }));
  const meta = el('div', { class: 'task-meta' });
  if (display.showCategory) {
    const category = categories().find(c => c.id === data.category);
    const tag = el('span', { class: 'category-tag', text: category?.data.name || '未分类' });
    if (category) tag.style.color = category.data.color; meta.append(tag);
  }
  if (display.showEstimate && data.estimateMinutes) meta.append(el('span', { text: `预计 ${data.estimateMinutes} 分钟` }));
  if (data.repeat) meta.append(el('span', { text: `每${data.repeat.interval === 1 ? '' : data.repeat.interval}${({ day:'天',week:'周',month:'月',hour:'小时',minute:'分钟' })[data.repeat.unit]}重复` }));
  if (meta.childNodes.length) body.append(meta);
  if (display.showNotes && data.notes) body.append(el('div', { class: 'task-notes', text: data.notes }));
  if (display.showLatestStart && data.deadline !== null && data.estimateMinutes && !data.completed) {
    const latest = el('div', { class: 'latest-start' }); latest.dataset.latestStart = record.id; body.append(latest);
  }
  const complete = el('button', { class: 'complete-button', text: data.completed ? '✓' : '', 'aria-label': `${data.completed ? '恢复' : '完成'} ${data.title}`, title: data.completed ? '恢复任务' : '完成任务', onclick: () => act(() => store.enqueue(completionChanges(record, store.records))) });
  const actions = el('div', { class: 'task-actions' }, [el('button', { text: data.pinned ? '取消' : '置顶', title:data.pinned ? '取消置顶' : '置顶', 'aria-label': data.pinned ? `取消置顶 ${data.title}` : `置顶 ${data.title}`, onclick: () => act(() => store.enqueue([{ kind:'task',id:record.id,baseVersion:record.version,data:{ ...data,pinned:!data.pinned,modifiedAt:Date.now() },deleted:false }])) })]);
  const row = el('article', { class: `task${data.completed ? ' completed' : ''}` }, [complete, body, actions]); row.dataset.taskId = record.id;
  row.append(materials.row(record));
  if (sort === 'manual' && !data.completed) {
    const handle = el('button', { text:'↕', title:'拖拽排序；也可使用上下按钮', draggable:true, 'aria-label':`拖动 ${data.title}` });
    handle.addEventListener('dragstart', event => { draggingId = record.id; event.dataTransfer.setData('text/plain', record.id); event.dataTransfer.effectAllowed = 'move'; row.classList.add('dragging'); });
    handle.addEventListener('dragend', () => { draggingId = null; document.querySelectorAll('.dragging,.drag-over').forEach(n => n.classList.remove('dragging','drag-over')); });
    row.addEventListener('dragover', event => { if (draggingId && draggingId !== record.id) { event.preventDefault(); row.classList.add('drag-over'); } });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', event => { event.preventDefault(); if (draggingId) act(() => moveTask(draggingId, record.id)); });
    actions.append(handle, el('button', { text:'↑', 'aria-label':`上移 ${data.title}`, onclick: () => act(() => moveBy(record.id, -1)) }), el('button', { text:'↓', 'aria-label':`下移 ${data.title}`, onclick: () => act(() => moveBy(record.id, 1)) }));
  }
  return row;
}
async function moveBy(id, delta) {
  const moving = store.active.find(r => r.kind === 'task' && r.id === id); if (!moving) return;
  const visible = sortTasks(filteredTasks().filter(t => !t.data.completed && t.data.pinned === moving.data.pinned && (!grouped || categoryId(t) === categoryId(moving))), 'manual');
  const index = visible.findIndex(t => t.id === id), next = visible[index + delta];
  if (!next) return;
  if (delta < 0) return moveTask(id, next.id);
  const after = visible[index + 2]; return moveTask(id, after?.id || null);
}
async function moveTask(id, beforeId) {
  const all = sortTasks(store.active.filter(r => r.kind === 'task' && !r.data.completed), 'manual');
  const moving = all.find(r => r.id === id); if (!moving || id === beforeId) return;
  const rest = all.filter(r => r.id !== id && r.data.pinned === moving.data.pinned && (!grouped || categoryId(r) === categoryId(moving)));
  const index = beforeId ? rest.findIndex(r => r.id === beforeId) : rest.length;
  if (index < 0) { toast('请在相同置顶状态与分类分组内排序'); return; }
  const prev = rest[index - 1]?.data.order, next = rest[index]?.data.order;
  const order = prev === undefined ? (next ?? 0) - 1000 : next === undefined ? prev + 1000 : (prev + next) / 2;
  if (order === prev || order === next) {
    rest.splice(index, 0, moving);
    const changes = rest.map((r, i) => ({ kind:'task',id:r.id,baseVersion:r.version,data:{ ...r.data,order:i*1000,modifiedAt:Date.now() },deleted:false }));
    for (const batch of chunkChanges(changes)) await store.enqueue(batch);
    return;
  }
  await store.enqueue([{ kind:'task',id,baseVersion:moving.version,data:{ ...moving.data,order,modifiedAt:Date.now() },deleted:false }]);
}
function renderList(container, tasks, completed = false) {
  const sorted = sortTasks(tasks, sort), nodes = [];
  if (grouped) {
    for (const cat of [...categories().map(c => ({ id:c.id,name:c.data.name })), { id:'__uncategorized',name:'未分类' }]) {
      const group = sorted.filter(t => categoryId(t) === cat.id);
      if (group.length) nodes.push(el('h3', { text:`${cat.name} · ${group.length}` }), ...group.map(taskRow));
    }
  } else nodes.push(...sorted.map(taskRow));
  if (!nodes.length && !completed) nodes.push(el('div', { class:'empty' }, [el('p', { text:query ? '没有匹配的任务' : filter !== 'all' ? '这个分类暂无待办' : '暂无待完成任务' }), el('button', { text:'＋ 新建任务', onclick:() => openEditor() })]));
  container.replaceChildren(...nodes);
}
function render() {
  const global = getGlobal(), display = getDisplay(); applyDisplay(display);
  document.title = global.siteName; $('site-name').textContent = global.siteName;
  const active = store.active.filter(r => r.kind === 'task' && !r.data.completed);
  $('task-count').textContent = `${active.length} 项待办`;
  const filters = [{ id:'all',name:'全部',count:active.length }, ...categories().map(c => ({ id:c.id,name:c.data.name,count:active.filter(t => categoryId(t) === c.id).length }))];
  const uncat = active.filter(t => categoryId(t) === '__uncategorized').length;
  if (uncat) filters.push({ id:'__uncategorized',name:'未分类',count:uncat });
  if (!filters.some(f => f.id === filter)) filter = 'all';
  $('filters').replaceChildren(...filters.map(f => el('button', { text:`${f.name} ${f.count}`, 'aria-current':String(filter === f.id), onclick:() => { filter = f.id; render(); } })));
  const filtered = filteredTasks();
  renderList($('tasks'), filtered.filter(t => !t.data.completed));
  const completed = filtered.filter(t => t.data.completed); renderList($('completed-tasks'), completed, true);
  $('completed-summary').textContent = `已完成 · ${completed.length}`;
  $('sync-status').textContent = store.state.conflict ? '有同步冲突' : store.state.outbox.length && store.status === '已同步' ? '等待同步' : store.status;
  $('sync-status').title = `${store.lastError || ''}${store.state.lastSync ? ` 上次同步：${new Date(store.state.lastSync).toLocaleString('zh-CN', { timeZone:global.timezone })}` : ''}`;
  $('conflict-banner').hidden = !store.state.conflict;
  $('timezone-label').textContent = global.timezone;
  $('pending-label').textContent = store.state.outbox.length ? `${store.state.outbox.length} 组修改等待同步` : '';
  updateCountdowns();
}
function updateCountdowns() {
  const map = new Map(store.active.filter(r => r.kind === 'task').map(t => [t.id, t.data])), now = Date.now(), display = getDisplay();
  document.querySelectorAll('[data-task-countdown]').forEach(node => {
    const task = map.get(node.dataset.taskCountdown); if (!task || task.completed) return;
    node.textContent = countdown(task.deadline, now, display.format, display.showSeconds);
    node.style.color = urgencyColor(task.deadline, now, display);
  });
  document.querySelectorAll('[data-latest-start]').forEach(node => {
    const task = map.get(node.dataset.latestStart); if (!task) return;
    const timestamp = task.deadline - task.estimateMinutes * 60000;
    node.textContent = `${timestamp < now ? '已超过最晚开始时间：' : '距离最晚开始：'}${countdown(timestamp, now, display.format, display.showSeconds).replace('已超时 ', '')}`;
  });
}
function showConflict() {
  const conflict = store.state.conflict; if (!conflict) return;
  const op = store.state.outbox.find(o => o.id === conflict.opId), server = new Map(store.state.records.map(r => [keyOf(r),r]));
  $('conflict-content').replaceChildren(...(op?.changes || []).map(change => {
    const latestLocal = store.records.find(r => keyOf(r) === keyOf(change)) || change;
    const remote = server.get(keyOf(change));
    const describe = r => !r ? '不存在' : r.deleted ? '已删除' : JSON.stringify(r.data,null,2);
    return el('div', { class:'conflict-item' }, [el('strong', { text:latestLocal.data.title || latestLocal.data.name || `设置 · ${change.id}` }), el('p',{text:'本地修改'}), el('pre',{text:describe(latestLocal)}), el('p',{text:'服务器当前版本'}), el('pre',{text:describe(remote)})]);
  }));
  if (!$('conflict-dialog').open) $('conflict-dialog').showModal();
}
$('review-conflict').addEventListener('click', showConflict);
$('conflict-server').addEventListener('click', () => act(async () => { await store.resolveConflict(false); $('conflict-dialog').close(); }));
$('conflict-local').addEventListener('click', () => act(async () => { await store.resolveConflict(true); $('conflict-dialog').close(); }));
$('add-task').addEventListener('click', () => openEditor());
$('open-settings').addEventListener('click', () => settings.open());
$('sync-status').addEventListener('click', () => { if (store.state.conflict) showConflict(); else if (store.status.startsWith('登录')) location.reload(); else store.sync(); });
$('search').addEventListener('input', event => { if (!event.isComposing) { query = event.target.value; render(); } });
$('search').addEventListener('compositionend', event => { query = event.target.value; render(); });
$('sort').value = sort; $('sort').addEventListener('change', () => { sort = $('sort').value; localStorage.setItem('ddl-sort',sort); render(); });
$('group').checked = grouped; $('group').addEventListener('change', () => { grouped = $('group').checked; localStorage.setItem('ddl-group',String(grouped)); render(); });
mobile.addEventListener('change', () => { if (!$('settings').open) render(); });
store.addEventListener('change', render); render(); store.sync();
let lastMinute = Math.floor(Date.now()/60000);
setInterval(() => { if (!document.hidden) { const minute = Math.floor(Date.now()/60000); if (minute !== lastMinute) { lastMinute = minute; render(); } else updateCountdowns(); } },1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { updateCountdowns(); store.sync(); } });
window.addEventListener('focus', () => { if (!document.hidden) store.sync(); });
window.addEventListener('online', () => store.sync());
// An open foreground page checks once per five minutes, independent of its
// one-second local countdown. Background pages do not poll.
setInterval(() => { if (!document.hidden) store.sync(); },300000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
