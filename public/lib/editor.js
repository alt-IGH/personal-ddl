import { $, el, toast, confirmAction } from './dom.js';
import { parseQuick, relativeDeadline, relativeParts, localInputs, fullDate, fromWall, wallCandidates, dateAfterDays, zonedParts } from './time.js';
export function createEditor(store, getGlobal) {
  let original = null, deadline = null, timeError = '', quickTimer, editingZone;
  const relativeIds = ['relative-days', 'relative-hours', 'relative-minutes'];
  function preview() {
    $('absolute-preview').textContent = timeError || (deadline === null ? '请选择日期和时间' : `${fullDate(deadline, editingZone)} · ${editingZone}`);
    $('editor-error').textContent = timeError;
  }
  function setAbsolute() {
    if (deadline === null) return;
    const fields = localInputs(deadline, editingZone);
    $('absolute-date').value = fields.date;
    const [h, m] = fields.time.split(':'); $('absolute-hour').value = h; $('absolute-minute').value = m;
  }
  function setRelative() {
    if (deadline === null) return;
    const values = relativeParts(deadline);
    relativeIds.forEach((id, i) => { $(id).value = [values.days, values.hours, values.minutes][i]; });
    $('relative-hint').textContent = values.overdue ? '此截止时间已过去。相对输入显示已超时时长；修改相对输入会设为从现在起的剩余时间。' : '以输入时的当前时间换算；保存后截止时间固定。';
  }
  function fromRelative() {
    clearTimeout(quickTimer); quickTimer = null; $('quick-time').value = ''; $('dst-label').hidden = true;
    try {
      deadline = relativeDeadline(...relativeIds.map(id => $(id).value));
      timeError = ''; setAbsolute(); $('relative-hint').textContent = '已按本次输入时刻换算，截止时间固定。';
    } catch (error) { timeError = error.message; }
    preview();
  }
  function fromAbsolute() {
    clearTimeout(quickTimer); quickTimer = null; $('quick-time').value = '';
    try {
      const h = $('absolute-hour').value, m = $('absolute-minute').value;
      if (h === '' || m === '') throw new Error('请填写完整时分');
      if (!/^\d{1,2}$/.test(h) || !/^\d{1,2}$/.test(m)) throw new Error('时分必须为整数');
      const date = $('absolute-date').value, time = `${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
      const candidates = wallCandidates(date, time, editingZone);
      $('dst-label').hidden = candidates.length < 2;
      deadline = fromWall(date, time, editingZone, $('dst-choice').value);
      timeError = ''; setRelative();
    } catch (error) { timeError = error.message; }
    preview();
  }
  function fromQuick() {
    quickTimer = null;
    if (!$('quick-time').value.trim()) { timeError = deadline === null ? '请选择截止时间' : ''; preview(); return; }
    try {
      const value = parseQuick($('quick-time').value);
      if (value.needsTime) {
        $('absolute-date').value = dateAfterDays(Date.now(), value.calendarDays, editingZone);
        $('absolute-hour').value = ''; $('absolute-minute').value = '';
        relativeIds.forEach(id => { $(id).value = ''; });
        $('relative-hint').textContent = '请明确填写截止时分，或重新输入明确时长。';
        deadline = null; timeError = '日期已选好，请明确填写截止时分';
      } else {
        deadline = relativeDeadline(value.days, value.hours, value.minutes);
        relativeIds.forEach((id, i) => { $(id).value = [value.days, value.hours, value.minutes][i]; });
        timeError = ''; setAbsolute(); $('relative-hint').textContent = '已按本次输入时刻换算，截止时间固定。';
      }
    } catch (error) { timeError = error.message; }
    preview();
  }
  relativeIds.forEach(id => $(id).addEventListener('input', fromRelative));
  ['absolute-date', 'absolute-hour', 'absolute-minute', 'dst-choice'].forEach(id => $(id).addEventListener('input', fromAbsolute));
  $('quick-time').addEventListener('input', event => { if (event.isComposing) return; clearTimeout(quickTimer); quickTimer = setTimeout(fromQuick, 350); });
  $('quick-time').addEventListener('compositionend', () => { clearTimeout(quickTimer); quickTimer = setTimeout(fromQuick, 100); });
  $('has-deadline').addEventListener('change', () => { $('time-fields').disabled = !$('has-deadline').checked; });
  $('task-repeat').addEventListener('change', () => {
    $('custom-repeat').hidden = $('task-repeat').value !== 'custom';
    $('repeat-interval').disabled = $('task-repeat').value !== 'custom';
    $('repeat-unit').disabled = $('task-repeat').value !== 'custom';
    $('repeat-hint').hidden = $('task-repeat').value === 'none';
  });
  $('task-form').addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); $('task-form').requestSubmit(); } });
  $('editor').addEventListener('close', () => clearTimeout(quickTimer));
  $('task-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      if (quickTimer && $('quick-time').value.trim()) { clearTimeout(quickTimer); quickTimer = null; fromQuick(); }
      const hasDeadline = $('has-deadline').checked;
      if (hasDeadline && (timeError || deadline === null)) throw new Error(timeError || '请填写截止时间');
      const now = Date.now(), id = original?.id || crypto.randomUUID();
      const repeatType = $('task-repeat').value;
      if (repeatType !== 'none' && !hasDeadline) throw new Error('重复任务需要设置截止时间');
      const unit = repeatType === 'custom' ? $('repeat-unit').value : repeatType;
      const interval = repeatType === 'custom' ? Number($('repeat-interval').value) : 1;
      const repeat = repeatType === 'none' ? null : { unit, interval, zone: editingZone, anchorDay: zonedParts(deadline, editingZone).day };
      // Preserve a monthly series anchor when editing unrelated fields.
      if (repeat && original?.data.repeat && original.data.deadline === deadline && original.data.repeat.unit === unit && original.data.repeat.interval === interval) Object.assign(repeat, original.data.repeat);
      const data = {
        title: $('task-title').value.trim(), deadline: hasDeadline ? deadline : null,
        category: $('task-category').value || null, notes: $('task-notes').value,
        estimateMinutes: $('task-estimate').value === '' ? null : Number($('task-estimate').value),
        pinned: $('task-pinned').checked, completed: original?.data.completed || false,
        createdAt: original?.data.createdAt || now, modifiedAt: now, order: original?.data.order ?? now,
        completionHistory: original?.data.completionHistory || [], repeat,
        seriesId: original?.data.seriesId || id, occurrence: original?.data.occurrence || 0
      };
      await store.enqueue([{ kind: 'task', id, baseVersion: original?.version || 0, data, deleted: false }]);
      $('editor').close(); toast('已保存');
    } catch (error) { $('editor-error').textContent = error.message; }
  });
  $('delete-task').addEventListener('click', async () => {
    if (!original || !await confirmAction(`删除“${original.data.title}”？已删除项目不会被旧设备重新同步回来。`)) return;
    try { await store.enqueue([{ kind: 'task', id: original.id, baseVersion: original.version, data: original.data, deleted: true }]); $('editor').close(); toast('已删除'); }
    catch (error) { $('editor-error').textContent = error.message; }
  });
  return function open(record = null) {
    original = record ? structuredClone(record) : null; editingZone = getGlobal().timezone;
    $('task-form').reset(); deadline = original?.data.deadline ?? null; timeError = '';
    $('relative-hint').textContent = '以输入时的当前时间换算；保存后截止时间固定。';
    $('editor-title').textContent = original ? '编辑任务' : '新建任务';
    $('task-title').value = original?.data.title || ''; $('task-notes').value = original?.data.notes || '';
    $('task-estimate').value = original?.data.estimateMinutes ?? ''; $('task-pinned').checked = original?.data.pinned || false;
    $('delete-task').hidden = !original;
    const categories = store.active.filter(r => r.kind === 'category');
    $('task-category').replaceChildren(el('option', { value: '', text: '未分类' }), ...categories.map(r => el('option', { value: r.id, text: r.data.name })));
    $('task-category').value = original?.data.category || '';
    $('has-deadline').checked = !original || deadline !== null;
    $('time-fields').disabled = !$('has-deadline').checked;
    relativeIds.forEach(id => { $(id).value = ''; });
    $('absolute-date').value = ''; $('absolute-hour').value = ''; $('absolute-minute').value = '';
    if (deadline !== null) { setAbsolute(); setRelative(); }
    $('dst-label').hidden = true;
    const r = original?.data.repeat;
    $('task-repeat').value = !r ? 'none' : r.interval === 1 && ['day','week','month'].includes(r.unit) ? r.unit : 'custom';
    $('repeat-interval').value = r?.interval || 1; $('repeat-unit').value = r?.unit || 'day';
    $('custom-repeat').hidden = $('task-repeat').value !== 'custom'; $('repeat-hint').hidden = !r;
    $('repeat-interval').disabled = $('task-repeat').value !== 'custom'; $('repeat-unit').disabled = $('task-repeat').value !== 'custom';
    preview(); $('editor').showModal(); $('task-title').focus();
  };
}
