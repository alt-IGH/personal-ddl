import { el, toast, confirmAction } from './dom.js';
import { FILE_TYPES, fileInfo, materialName, materialURL, extension, formatSize } from './material-types.js';

export function createMaterials(store, render) {
  let items = [], loaded = false, storageConfigured = false, refreshing = null, current = null, busy = false;
  const expanded = new Set();
  const dialog = el('dialog', { 'aria-labelledby':'materials-heading' });
  const heading = el('h2', { id:'materials-heading', text:'任务资料' });
  const close = el('button', { text:'关闭', onclick:() => dialog.close() });
  const message = el('p', { class:'hint', role:'status', 'aria-live':'polite' });
  const list = el('div', { class:'materials-manage' });
  const name = el('input', { type:'text', maxLength:255, required:true, placeholder:'链接名称' });
  const url = el('input', { type:'url', maxLength:4096, required:true, placeholder:'https://…' });
  const addLink = el('button', { type:'submit', text:'添加链接' });
  const linkForm = el('form', { onsubmit:event => { event.preventDefault(); run(async () => {
    await ensureTask();
    await request('/api/materials', 'POST', { taskId:current.id, kind:'link', displayName:materialName(name.value), url:materialURL(url.value.trim()) });
    name.value = ''; url.value = ''; message.textContent = '链接已保存到云端';
  }); } }, [el('label', { text:'链接名称' }, [name]), el('label', { text:'网页 URL' }, [url]), addLink]);
  const files = el('input', { type:'file', multiple:true, accept:Object.keys(FILE_TYPES).map(e => `.${e}`).join(','), 'aria-label':'选择一个或多个资料文件' });
  files.addEventListener('change', () => {
    const selected = Array.from(files.files || []); files.value = '';
    if (!selected.length) return;
    run(async () => {
      await ensureTask();
      let succeeded = 0, failed = 0; const failures = [];
      for (const [index, file] of selected.entries()) {
        let reserved = null;
        try {
          fileInfo(file.name, file.size);
          message.textContent = `准备上传 ${index+1}/${selected.length}：${file.name}`;
          reserved = (await request('/api/materials','POST',{taskId:current.id,kind:'file',originalName:file.name,displayName:file.name,size:file.size})).material;
          await upload(reserved.id, file, percent => { message.textContent = `上传 ${index+1}/${selected.length}：${file.name} · ${percent}%${percent === 100 ? ' · 正在保存到云端' : ''}`; });
          succeeded++; await refresh(true); draw();
        } catch (error) {
          failed++; failures.push(`${file.name}：${error.message}`);
          // A lost success response must not delete an already committed file.
          if (reserved) {
            await refresh(true).catch(() => {});
            if (items.some(m => m.id === reserved.id)) { succeeded++; failed--; failures.pop(); }
          }
        }
      }
      message.textContent = `已保存 ${succeeded} 个文件${failed ? `；${failed} 个失败，可重新选择失败文件重试。${failures.join('；')}` : '，其他设备刷新资料即可查看。'}`;
    });
  });
  const refreshButton = el('button', { text:'刷新资料', onclick:() => run(async () => { await refresh(true); message.textContent = '已获取最新云端资料'; }) });
  dialog.append(el('div', { class:'dialog-heading' }, [heading, close]),
    el('p', { class:'hint', text:'资料须联网保存。单文件上限 25 MiB，每任务最多 100 条。支持 PDF、Office、文本、图片和常见压缩文件；文件不会发送给第三方预览服务。' }),
    el('label', { class:'file-button', text:'＋ 上传文件（可多选）' }, [files]), message, list,
    el('h3', { text:'＋ 添加网页链接' }), linkForm, el('div', { class:'dialog-footer' }, [refreshButton]));
  document.body.append(dialog);
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

  async function request(path, method = 'GET', body) {
    const response = await fetch(path, { method, credentials:'same-origin', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(30000),
      ...(body === undefined ? {} : { headers:{'Content-Type':'application/json'},body:JSON.stringify(body) }) });
    if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('登录可能已过期，请刷新页面重新登录');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `资料请求失败 (${response.status})`);
    return result;
  }
  function upload(id, file, progress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open('PUT', `/api/materials/${id}/content`); xhr.timeout = 600000;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = e => { if (e.lengthComputable) progress(Math.min(100,Math.round(e.loaded/e.total*100))); };
      xhr.onload = () => {
        let result; try { result = JSON.parse(xhr.responseText); } catch { reject(new Error('登录可能已过期，请刷新页面后检查资料')); return; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(result); else reject(new Error(result.error || `上传失败 (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('网络中断，请联网后刷新资料并重试'));
      xhr.ontimeout = () => reject(new Error('上传超时，请刷新资料确认后重试'));
      xhr.send(file);
    });
  }
  async function refresh(force = false) {
    if (refreshing) { await refreshing; if (force) return refresh(true); return; }
    refreshing = (async () => {
      const result = await request('/api/materials');
      items = result.materials; storageConfigured = result.storageConfigured; loaded = true;
      render(); if (dialog.open && !list.contains(document.activeElement)) draw();
    })();
    try { await refreshing; } finally { refreshing = null; }
  }
  async function ensureTask() {
    if (store.running) throw new Error('任务正在同步，请稍后重试');
    await store.sync();
    if (store.state.conflict || store.state.outbox.some(op => op.changes.some(c => c.kind === 'task' && c.id === current.id)) || !store.state.records.some(r => r.kind === 'task' && r.id === current.id && !r.deleted)) throw new Error('请先联网同步此任务并处理同步冲突');
  }
  async function run(fn) {
    if (busy) return; busy = true; setDisabled();
    try { await fn(); await refresh(true); }
    catch (error) { message.textContent = error.message; toast(error.message); await refresh(true).catch(() => {}); }
    finally { busy = false; setDisabled(); if (dialog.open) draw(); }
  }
  function setDisabled() {
    close.disabled = busy; files.disabled = busy || !loaded || !storageConfigured; addLink.disabled = busy; refreshButton.disabled = busy;
    name.disabled = busy; url.disabled = busy;
    list.querySelectorAll('button,input').forEach(node => { node.disabled = busy || node.dataset.edgeDisabled === 'true'; });
  }
  const forTask = id => items.filter(m => m.taskId === id).sort((a,b) => a.order-b.order || a.id.localeCompare(b.id));
  const contentURL = m => `/api/materials/${m.id}/content`;
  function fileLink(m) {
    return el('a', { class:'material-name', text:`${m.kind === 'link' ? '🔗' : '📄'} ${m.displayName}`, title:m.displayName,
      href:m.kind === 'link' ? m.url : contentURL(m), target:'_blank', rel:'noopener noreferrer' });
  }
  async function open(record) {
    if (busy) return;
    current = record; heading.textContent = `任务资料 · ${record.data.title}`; name.value = ''; url.value = '';
    message.textContent = '正在读取云端资料…'; draw(); dialog.showModal();
    try { await refresh(true); message.textContent = storageConfigured ? '点击文件名即可预览或下载。' : 'R2 尚未绑定：可管理网页链接，文件上传暂不可用。'; }
    catch (error) { message.textContent = `无法获取最新资料：${error.message}。请联网后刷新。`; }
    setDisabled();
  }
  function draw() {
    if (!current) return;
    const materials = forTask(current.id);
    list.replaceChildren(...materials.map((m, index) => {
      const input = el('input', { value:m.displayName, maxLength:255, 'aria-label':`资料显示名称 ${m.displayName}` });
      const save = el('button', { text:'保存名称', onclick:() => run(async () => {
        await request(`/api/materials/${m.id}`, 'PATCH', {version:m.version,displayName:materialName(input.value)}); message.textContent = '名称已保存';
      }) });
      const move = delta => run(async () => {
        // Give only the moved item a new rank; CAS detects concurrent edits to it.
        // Re-fetch first so another device's current order participates.
        await refresh(true); const fresh = forTask(current.id), i = fresh.findIndex(v => v.id === m.id), j = i+delta;
        if (i < 0 || j < 0 || j >= fresh.length) return;
        const reordered = [...fresh]; const [moving] = reordered.splice(i,1); reordered.splice(j,0,moving);
        await request('/api/materials/reorder', 'POST', { taskId:current.id, items:reordered.map(v => ({id:v.id,version:v.version})) });
        message.textContent = '排列顺序已保存';
      });
      const remove = el('button', { text:'删除', class:'danger', onclick:async () => {
        if (busy || !await confirmAction(`删除资料“${m.displayName}”？云端文件也会删除。`)) return;
        run(async () => { const result = await request(`/api/materials/${m.id}`, 'DELETE'); message.textContent = result.cleanupPending ? '资料已移除，云端文件清理已排队，将自动重试。' : '资料已删除，云端文件已清理'; });
      } });
      const up = el('button', {text:'↑','aria-label':`上移 ${m.displayName}`,onclick:() => move(-1)}); up.dataset.edgeDisabled = String(index===0);
      const down = el('button', {text:'↓','aria-label':`下移 ${m.displayName}`,onclick:() => move(1)}); down.dataset.edgeDisabled = String(index===materials.length-1);
      const actions = el('div', { class:'material-actions' }, [up,down,remove]);
      if (m.kind === 'file') actions.prepend(el('a', { href:`${contentURL(m)}?download=1`,target:'_blank',rel:'noopener noreferrer',text:'下载' }));
      return el('div', { class:'material-edit' }, [fileLink(m), el('span',{class:'hint',text:m.kind==='file'?`${extension(m.originalName).toUpperCase()} · ${formatSize(m.size)} · 原文件：${m.originalName}`:m.url}), el('div',{class:'material-rename'},[input,save]), actions]);
    }));
    setDisabled();
  }
  function row(record) {
    const materials = forTask(record.id);
    const root = el('div', { class:'task-materials' });
    if (materials.length) {
      const details = el('details', { open:expanded.has(record.id) }, [el('summary', {text:`📎 任务资料（${materials.length}）`})]);
      details.addEventListener('toggle', () => { if (!details.isConnected) return; if (details.open) expanded.add(record.id); else expanded.delete(record.id); });
      details.append(el('div',{class:'material-list'},materials.map(m => el('div',{class:'material-row'},[fileLink(m),el('span',{class:'hint',text:m.kind==='file'?`${extension(m.originalName).toUpperCase()} · ${formatSize(m.size)}`:'网页链接'})]))));
      root.append(details);
    }
    root.append(el('button', {class:'quiet material-add',text:materials.length?'＋ 添加 / 管理资料':'＋ 添加资料',onclick:() => open(record)}));
    return root;
  }
  store.addEventListener('synced', () => refresh().catch(() => {}));
  refresh().catch(() => {});
  return { row, refresh };
}
