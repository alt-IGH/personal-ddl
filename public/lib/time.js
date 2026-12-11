export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const formatters = new Map();
export function validZone(zone) {
  if (typeof zone !== 'string' || !zone || zone.length > 128) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); return true; } catch { return false; }
}
export function zonedParts(timestamp, zone = 'Asia/Shanghai') {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }));
  return Object.fromEntries(formatters.get(zone).formatToParts(timestamp)
    .filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
}
export function localInputs(timestamp, zone) {
  const p = zonedParts(timestamp, zone), pad = n => String(n).padStart(2, '0');
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}
export function wallCandidates(date, time, zone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new Error('请选择完整日期和时分');
  const [y, m, d] = date.split('-').map(Number), [h, min] = time.split(':').map(Number);
  const utc = Date.UTC(y, m - 1, d, h, min);
  const check = new Date(utc);
  if (y < 1970 || y > 9998 || check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d || h > 23 || min > 59) throw new Error('日期或时间无效');
  const offsets = new Set();
  for (const delta of [-36, -12, 0, 12, 36]) {
    const probe = utc + delta * HOUR, p = zonedParts(probe, zone);
    offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - probe);
  }
  return [...offsets].map(offset => utc - offset).filter(t => {
    const p = zonedParts(t, zone);
    return p.year === y && p.month === m && p.day === d && p.hour === h && p.minute === min;
  }).sort((a, b) => a - b);
}
export function fromWall(date, time, zone, ambiguity = '') {
  const choices = wallCandidates(date, time, zone);
  if (!choices.length) throw new Error('该时区在此时刻跳过了这段时间，请重新选择');
  if (choices.length > 1 && !ambiguity) throw new Error('该时间在夏令时回拨时出现两次，请选择第一次或第二次');
  return choices[ambiguity === 'later' ? choices.length - 1 : 0];
}
export function relativeDeadline(days, hours, minutes, now = Date.now()) {
  const values = [days, hours, minutes].map(v => v === '' ? 0 : Number(v));
  if (values.some(v => !Number.isSafeInteger(v) || v < 0)) throw new Error('请输入非负整数，小时和分钟不限于 23 / 59');
  const deadline = now + values[0] * DAY + values[1] * HOUR + values[2] * MINUTE;
  if (!Number.isSafeInteger(deadline) || deadline > 253370764740000) throw new Error('时间过大');
  return deadline;
}
export function relativeParts(deadline, now = Date.now()) {
  const minutes = Math.floor(Math.abs(deadline - now) / MINUTE);
  return { days: Math.floor(minutes / 1440), hours: Math.floor(minutes % 1440 / 60), minutes: minutes % 60, overdue: deadline < now };
}
export function parseQuick(input) {
  const text = input.trim().toLowerCase().replace(/\s+/g, '');
  const calendar = { 明天: 1, 后天: 2, 一周后: 7 };
  if (text in calendar) return { calendarDays: calendar[text], needsTime: true };
  const re = /(\d+)(天|小时|分钟|d|h|m)/g;
  let match, end = 0, days = 0, hours = 0, minutes = 0;
  const seen = new Set();
  while ((match = re.exec(text))) {
    if (match.index !== end) throw new Error('支持 252小时34分钟、2d3h、90分钟；模糊表达请直接选择日期和时间');
    const unit = ({ 天: 'd', 小时: 'h', 分钟: 'm' })[match[2]] || match[2];
    if (seen.has(unit)) throw new Error('同一单位请只输入一次');
    seen.add(unit);
    if (unit === 'd') days = Number(match[1]);
    if (unit === 'h') hours = Number(match[1]);
    if (unit === 'm') minutes = Number(match[1]);
    end = re.lastIndex;
  }
  if (!seen.size || end !== text.length) throw new Error('无法确定时间，请选择明确日期和时分');
  relativeDeadline(days, hours, minutes, 0);
  return { days, hours, minutes };
}
export function dateAfterDays(now, days, zone) {
  const p = zonedParts(now, zone);
  return new Date(Date.UTC(p.year, p.month - 1, p.day + days)).toISOString().slice(0, 10);
}
export function fullDate(timestamp, zone, weekday = true) {
  if (timestamp == null) return '无截止时间';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone, year: 'numeric', month: 'long', day: 'numeric',
    ...(weekday ? { weekday: 'long' } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(timestamp);
}
export function countdown(timestamp, now, format = 'hm', showSeconds = false) {
  if (timestamp == null) return '普通待办';
  const diff = timestamp - now;
  let sec = Math.floor(Math.abs(diff) / 1000);
  const seconds = sec % 60, mins = Math.floor(sec / 60), hours = Math.floor(mins / 60);
  const secondsOn = showSeconds || format.endsWith('s');
  let value;
  if (format === 'm') value = `${mins}分钟`;
  else if (format.startsWith('d')) value = `${Math.floor(hours / 24)}天${hours % 24}小时${mins % 60}分钟`;
  else value = `${hours}小时${mins % 60}分钟`;
  if (secondsOn) value += `${seconds}秒`;
  return `${diff < 0 ? '已超时 ' : ''}${value}`;
}
export function nextDeadline(task, now = Date.now()) {
  const rule = task.repeat;
  if (!rule || task.deadline == null) return null;
  const p = zonedParts(task.deadline, rule.zone);
  const anchorDay = rule.anchorDay || p.day;
  const wallTime = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  // Calendar recurrences preserve wall time. In a DST gap use the first valid minute;
  // in a repeated hour use the first occurrence. Explicit user input never guesses.
  for (let step = 1; step <= 100_000; step++) {
    let next;
    if (rule.unit === 'minute' || rule.unit === 'hour') {
      const interval = rule.interval * (rule.unit === 'hour' ? HOUR : MINUTE);
      return task.deadline + Math.max(1, Math.floor((now - task.deadline) / interval) + 1) * interval;
    }
    if (rule.unit === 'month') {
      const start = new Date(Date.UTC(p.year, p.month - 1 + rule.interval * step, 1));
      const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
      start.setUTCDate(Math.min(anchorDay, last)); next = start;
    } else next = new Date(Date.UTC(p.year, p.month - 1, p.day + rule.interval * step * (rule.unit === 'week' ? 7 : 1)));
    const date = next.toISOString().slice(0, 10);
    let choices = wallCandidates(date, wallTime, rule.zone);
    if (!choices.length) {
      const minute = p.hour * 60 + p.minute;
      for (let m = minute + 1; m < Math.min(minute + 181, 1440) && !choices.length; m++) choices = wallCandidates(date, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, rule.zone);
    }
    if (choices.length && choices[0] > now) return choices[0];
  }
  throw new Error('重复时间超出支持范围');
}
