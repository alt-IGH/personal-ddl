import { $, el, toast, confirmAction } from './dom.js';
import { DEFAULT_DISPLAY, DEFAULT_GLOBAL, NUMERIC_SETTINGS, COLOR_SETTINGS, TOGGLE_SETTINGS, validateDisplay } from './settings.js';
import { validZone } from './time.js';
import { exportBackup, parseBackup, importPlan } from './backup.js';
import { chunkChanges } from './model.js';
export function createSettings(store, getGlobal, getDisplay, device, onPreview) {
  let draftGlobal, draftDisplay, target, bases = new Map(), pending = new Map(), timer, busy = false;
  const record = id => store.records.find(r => r.kind === 'settings' && r.id === id && !r.deleted);
  function mark(id, data) {
    if (!bases.has(id)) bases.set(id, record(id)?.version || 0);
    pending.set(id, structuredClone(data));
    clearTimeout(timer); timer = setTimeout(flush, 500);
  }
  async function flush() {
    clearTimeout(timer);
    if (busy || !pending.size) return;
    const sending = new Map(pending); pending.clear(); busy = true;
    try {
      await store.enqueue([...sending].map(([id, data]) => ({ kind: 'settings', id, data, deleted: false, baseVersion: bases.get(id) })));
      for (const [id] of sending) bases.set(id, bases.get(id) + 1);
      $('settings-error').textContent = '';
    } catch (error) {
      for (const [id, data] of sending) if (!pending.has(id)) pending.set(id, data);
      $('settings-error').replaceChildren(`设置未保存：${error.message}。`, el('button', { text:'重新载入已保存设置', onclick:async () => {
        if (!await confirmAction('放弃面板中尚未保存的设置，重新载入当前已保存版本？')) return;
        pending.clear(); onPreview(null,null); openPanel();
      } }));
    } finally { busy = false; if (pending.size && !$('settings-error').textContent) timer = setTimeout(flush, 100); }
  }
  function preview() {
    onPreview(draftGlobal, draftDisplay);
    $('settings-preview').replaceChildren(el('span', { class: 'task-title', text: '示例任务' }), el('span', { class: 'task-countdown', text: '252小时34分钟' }), el('span', { class: 'task-date', text: '2026年12月13日 星期日 18:30' }));
  }
  function changeDisplay(key, value) {
    const next = { ...draftDisplay, [key]: value };
    if (key === 'format') next.showSeconds = value.endsWith('s');
    if (key === 'showSeconds') {
      if (value && next.format === 'hm') next.format = 'hms';
      if (value && next.format === 'dhm') next.format = 'dhms';
      if (!value && next.format === 'hms') next.format = 'hm';
      if (!value && next.format === 'dhms') next.format = 'dhm';
    }
    try {
      validateDisplay(next); draftDisplay = next;
      if (target === 'global') { draftGlobal.display = next; mark('global', draftGlobal); } else mark(target, next);
      $('settings-error').textContent = '';
      if ($('display-format')) $('display-format').value = next.format;
      if ($('display-showSeconds')) $('display-showSeconds').checked = next.showSeconds;
      preview();
    } catch (error) { $('settings-error').textContent = error.message; }
  }
  function controls() {
    target = draftGlobal.displayScope === 'unified' ? 'global' : device();
    $('display-target').textContent = target === 'global' ? '当前调整：所有设备' : `当前调整：${target === 'mobile' ? '手机（≤ 600px）' : '电脑（> 600px）'}。同类设备共享设置。`;
    $('display-scope').value = draftGlobal.displayScope;
    const nodes = [];
    for (const [key, label, min, max, step, unit] of NUMERIC_SETTINGS) {
      const number = el('input', { type: 'number', min, max, step, value: draftDisplay[key], 'aria-label': label });
      const range = el('input', { type: 'range', min, max, step, value: draftDisplay[key], 'aria-label': `${label}滑块` });
      const change = source => {
        const value = Number(source.value);
        if (source.value === '' || !source.validity.valid) { $('settings-error').textContent = `${label}范围为 ${min}～${max}`; return; }
        number.value = value; range.value = value; changeDisplay(key, value);
      };
      number.addEventListener('input', () => change(number)); range.addEventListener('input', () => change(range));
      nodes.push(el('div', { class: 'setting-number' }, [el('label', {}, [el('span', { text: `${label}${unit ? `（${unit}）` : ''}` }), number]), range]));
    }
    for (const [key, label] of COLOR_SETTINGS) {
      const color = el('input', { type: 'color', value: draftDisplay[key], 'aria-label': label });
      const text = el('input', { type: 'text', value: draftDisplay[key], maxLength: 7, 'aria-label': `${label}颜色值` });
      color.addEventListener('input', () => { text.value = color.value; changeDisplay(key, color.value); });
      text.addEventListener('input', () => { if (/^#[a-f0-9]{6}$/i.test(text.value)) { color.value = text.value; changeDisplay(key, text.value); } else $('settings-error').textContent = '颜色格式示例：#ffffff'; });
      nodes.push(el('div', { class: 'setting-color' }, [el('label', {}, [el('span', { text: label }), color]), text]));
    }
    const selects = [
      ['format', '倒计时格式', [['dhm','天＋小时＋分钟'],['hm','总小时＋分钟'],['m','总分钟'],['dhms','天＋小时＋分钟＋秒'],['hms','总小时＋分钟＋秒']]],
      ['position', '倒计时位置', [['right','任务右侧（手机自动换行）'],['below','标题下方']]],
      ['font', '字体', [['system','系统无衬线'],['yahei','微软雅黑'],['pingfang','苹方'],['sans','Arial / Noto Sans'],['mono','等宽字体']]],
      ['theme', '明暗模式', [['light','浅色'],['dark','深色']]]
    ];
    for (const [key, label, options] of selects) {
      const select = el('select', { id:`display-${key}` }, options.map(([value, text]) => el('option', { value, text }))); select.value = draftDisplay[key];
      select.addEventListener('change', () => {
        if (key === 'theme') {
          const palette = select.value === 'dark' ? { background:'#111111',text:'#f5f5f5',countdownColor:'#f5f5f5',secondary:'#aaaaaa',divider:'#383838',lightColor:'#d4ad7a',orangeColor:'#ef9a50',redColor:'#ff6b6b' } : Object.fromEntries(COLOR_SETTINGS.map(([k]) => [k, DEFAULT_DISPLAY[k]]));
          Object.assign(draftDisplay, palette); changeDisplay(key, select.value); controls();
        } else changeDisplay(key, select.value);
      });
      nodes.push(el('label', {}, [el('span', { text: label }), select]));
    }
    for (const [key, label] of TOGGLE_SETTINGS) {
      const checkbox = el('input', { id:`display-${key}`,type: 'checkbox', checked: draftDisplay[key] });
      checkbox.addEventListener('change', () => changeDisplay(key, checkbox.checked));
      nodes.push(el('label', { class: 'check-label' }, [checkbox, label]));
    }
    $('display-controls').replaceChildren(...nodes);
  }
  async function categories() {
    const rows = store.active.filter(r => r.kind === 'category').map(r => {
      let current = structuredClone(r);
      const color = el('input', { type: 'color', value: r.data.color, 'aria-label': `${r.data.name}颜色` });
      const name = el('input', { value: r.data.name, maxLength: 60, 'aria-label': '分类名称' });
      const save = async () => {
        try { await store.enqueue([{ kind:'category',id:r.id,baseVersion:current.version,data:{ name: name.value.trim(), color: color.value },deleted:false }]); current = structuredClone(store.records.find(c => c.kind === 'category' && c.id === r.id)); toast('分类已保存'); }
        catch (e) { $('settings-error').textContent = e.message; }
      };
      color.addEventListener('change', save); name.addEventListener('change', save);
      const remove = el('button', { text: '删除', onclick: async () => {
        if (!await confirmAction(`删除分类“${name.value}”？其中的任务会保留。`)) return;
        try { await store.enqueue([{ kind:'category',id:r.id,baseVersion:current.version,data:current.data,deleted:true }]); categories(); } catch (e) { $('settings-error').textContent = e.message; }
      } });
      return el('div', { class: 'category-row' }, [color, name, remove]);
    });
    $('category-settings').replaceChildren(...rows);
  }
  $('display-scope').addEventListener('change', async () => {
    await flush();
    draftGlobal.displayScope = $('display-scope').value;
    if (draftGlobal.displayScope === 'unified') draftGlobal.display = draftDisplay;
    else draftDisplay = structuredClone(record(device())?.data || draftDisplay);
    mark('global', draftGlobal); controls(); preview();
  });
  $('reset-display').addEventListener('click', async () => {
    if (!await confirmAction('恢复当前设备范围的全部默认显示设置？任务与分类保持不变。')) return;
    draftDisplay = structuredClone(DEFAULT_DISPLAY);
    if (target === 'global') { draftGlobal.display = draftDisplay; mark('global', draftGlobal); } else mark(target, draftDisplay);
    controls(); preview();
  });
  $('setting-name').addEventListener('change', () => {
    const value = $('setting-name').value.trim();
    if (!value) { $('settings-error').textContent = '网站名称不能为空'; return; }
    draftGlobal.siteName = value; mark('global', draftGlobal); preview();
  });
  $('setting-timezone').addEventListener('change', () => {
    const value = $('setting-timezone').value.trim();
    if (!validZone(value)) { $('settings-error').textContent = '无法识别该 IANA 时区'; return; }
    draftGlobal.timezone = value; mark('global', draftGlobal); preview();
  });
  $('category-form').addEventListener('submit', async event => {
    event.preventDefault();
    try { await store.put('category', crypto.randomUUID(), { name: $('new-category').value.trim(), color: $('new-category-color').value }); $('new-category').value = ''; categories(); }
    catch (error) { $('settings-error').textContent = error.message; }
  });
  $('export-data').addEventListener('click', async () => {
    await flush();
    const blob = new Blob([JSON.stringify(exportBackup(store.records), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob), a = el('a', { href: url, download: `DDL-${new Date().toISOString().slice(0,10)}.json` });
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('import-file').addEventListener('change', async () => {
    try {
      const file = $('import-file').files[0]; if (!file) return;
      if (file.size > 20_000_000) throw new Error('备份文件不能超过 20 MB');
      const backup = parseBackup(await file.text()), active = backup.records.filter(r => !r.deleted);
      const include = el('input', { type: 'checkbox' });
      const button = el('button', { text: '确认合并导入', onclick: async () => {
        try {
          await flush();
          if (include.checked && !await confirmAction('导入备份中的显示与全局设置，会替换对应设置。确认继续？')) return;
          const plan = importPlan(backup, store.records, include.checked);
          button.disabled = true;
          for (const batch of chunkChanges(plan)) await store.enqueue(batch);
          $('import-preview').hidden = true; toast(`已合并 ${plan.length} 条记录`); categories();
        } catch (error) { button.disabled = false; $('settings-error').textContent = error.message; }
      } });
      $('import-preview').replaceChildren(el('p', { text: `校验通过：${active.filter(r => r.kind === 'task').length} 个任务，${active.filter(r => r.kind === 'category').length} 个分类。已有相同记录会跳过，发生差异则另存副本；删除标记不会应用到现有数据。` }), el('label', { class: 'check-label' }, [include, '同时恢复备份设置（需要确认替换）']), button);
      $('import-preview').hidden = false; $('settings-error').textContent = '';
    } catch (error) { $('settings-error').textContent = error.message; }
    $('import-file').value = '';
  });
  $('settings').addEventListener('close', async () => { await flush(); onPreview(null, null); });
  function openPanel() {
      if (pending.size) { if (!$('settings').open) $('settings').showModal(); return; }
      bases = new Map(['global','desktop','mobile'].map(id => [id,record(id)?.version || 0])); draftGlobal = structuredClone(getGlobal() || DEFAULT_GLOBAL); draftDisplay = structuredClone(getDisplay());
      $('setting-name').value = draftGlobal.siteName; $('setting-timezone').value = draftGlobal.timezone;
      $('settings-error').textContent = ''; controls(); categories(); preview(); if (!$('settings').open) $('settings').showModal();
  }
  return { open:openPanel,flush };
}
