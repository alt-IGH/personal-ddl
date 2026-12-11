export const NUMERIC_SETTINGS = [
  ['fontSize', '全局字号', 10, 32, 1, 'px'], ['titleSize', '任务标题字号', 10, 64, 1, 'px'],
  ['countdownSize', '倒计时字号', 10, 72, 1, 'px'], ['dateSize', '截止日期字号', 10, 36, 1, 'px'],
  ['tagSize', '分类标签字号', 10, 28, 1, 'px'], ['notesSize', '备注字号', 10, 36, 1, 'px'],
  ['fontWeight', '字体粗细', 100, 900, 1, ''], ['letterSpacing', '字间距', -1, 10, 0.1, 'px'],
  ['lineHeight', '行高', 1, 2.5, 0.05, ''], ['taskGap', '任务垂直间距', 0, 80, 1, 'px'],
  ['elementGap', '任务内部间距', 0, 40, 1, 'px'], ['pagePadding', '页面左右留白', 8, 120, 1, 'px'],
  ['maxWidth', '内容最大宽度', 280, 1600, 10, 'px'], ['dividerWidth', '分隔线粗细', 0, 4, 0.1, 'px'],
  ['redHours', '红色阈值（小于 / 小时）', 0.1, 10000, 0.1, ''],
  ['orangeHours', '橙色阈值（小于 / 小时）', 0.1, 10000, 0.1, ''],
  ['lightHours', '浅橙阈值（小于 / 小时）', 0.1, 10000, 0.1, '']
];
export const COLOR_SETTINGS = [
  ['background', '页面背景'], ['text', '正文'], ['countdownColor', '倒计时'], ['secondary', '次要文字'],
  ['divider', '分隔线'], ['redColor', '红色 / 超时'], ['orangeColor', '橙色'], ['lightColor', '浅橙色']
];
export const TOGGLE_SETTINGS = [
  ['showCategory', '显示分类标签'], ['showDate', '显示具体截止日期'], ['showWeekday', '显示星期'],
  ['showNotes', '显示备注'], ['showEstimate', '显示预计耗时'], ['showSeconds', '显示秒数'],
  ['showLatestStart', '显示距离最晚开始时间'], ['urgencyColors', '紧迫程度颜色提示']
];
export const FONTS = {
  system: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
  yahei: '"Microsoft YaHei", "PingFang SC", sans-serif',
  pingfang: '"PingFang SC", "Microsoft YaHei", sans-serif',
  sans: 'Arial, "Noto Sans CJK SC", sans-serif',
  mono: 'ui-monospace, "Cascadia Code", "Microsoft YaHei", monospace'
};
export const DEFAULT_DISPLAY = {
  fontSize: 16, titleSize: 19, countdownSize: 22, dateSize: 14, tagSize: 12, notesSize: 14,
  fontWeight: 400, letterSpacing: 0, lineHeight: 1.6, taskGap: 22, elementGap: 5,
  pagePadding: 24, maxWidth: 880, dividerWidth: 1, background: '#ffffff', text: '#000000',
  countdownColor: '#000000', secondary: '#686868', divider: '#e5e5e5',
  redColor: '#cb2929', orangeColor: '#bf641b', lightColor: '#b98951',
  redHours: 1, orangeHours: 24, lightHours: 72, urgencyColors: true,
  showCategory: true, showDate: true, showWeekday: true, showNotes: true,
  showEstimate: true, showSeconds: false, showLatestStart: false,
  position: 'right', format: 'hm', font: 'system', theme: 'light'
};
export const DEFAULT_GLOBAL = { siteName: 'DDL', timezone: 'Asia/Shanghai', displayScope: 'unified', display: DEFAULT_DISPLAY };
export function validateDisplay(display) {
  if (!display || typeof display !== 'object') throw new Error('显示设置无效');
  for (const [key, , min, max] of NUMERIC_SETTINGS) if (typeof display[key] !== 'number' || !Number.isFinite(display[key]) || display[key] < min || display[key] > max) throw new Error(`显示参数 ${key} 超出范围`);
  for (const [key] of COLOR_SETTINGS) if (!/^#[a-f0-9]{6}$/i.test(display[key])) throw new Error('颜色必须为六位十六进制值');
  for (const [key] of TOGGLE_SETTINGS) if (typeof display[key] !== 'boolean') throw new Error('显示开关无效');
  if (!(display.redHours <= display.orangeHours && display.orangeHours <= display.lightHours)) throw new Error('阈值应满足：红色 ≤ 橙色 ≤ 浅橙色');
  if (!['right', 'below'].includes(display.position) || !['dhm','hm','m','dhms','hms'].includes(display.format) || !Object.hasOwn(FONTS, display.font) || !['light','dark'].includes(display.theme)) throw new Error('显示选项无效');
}
export function applyDisplay(display, root = document.documentElement) {
  for (const [key, , , , , unit] of NUMERIC_SETTINGS) root.style.setProperty(`--${key}`, `${display[key]}${unit}`);
  for (const [key] of COLOR_SETTINGS) root.style.setProperty(`--${key}`, display[key]);
  root.style.setProperty('--font', FONTS[display.font]);
  root.style.colorScheme = display.theme;
  root.dataset.position = display.position;
}
export function urgencyColor(deadline, now, display) {
  if (deadline === null || !display.urgencyColors) return display.countdownColor;
  const hours = (deadline - now) / 3600000;
  if (hours < display.redHours) return display.redColor;
  if (hours < display.orangeHours) return display.orangeColor;
  if (hours <= display.lightHours) return display.lightColor;
  return display.countdownColor;
}
