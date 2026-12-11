export const MAX_FILE_SIZE = 25 * 1024 * 1024;
export const MAX_MATERIALS = 100;
export const FILE_TYPES = Object.freeze({
  pdf:'application/pdf', doc:'application/msword', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt:'application/vnd.ms-powerpoint', pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls:'application/vnd.ms-excel', xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt:'text/plain', md:'text/plain', csv:'text/csv', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg',
  webp:'image/webp', zip:'application/zip', '7z':'application/x-7z-compressed', rar:'application/vnd.rar',
  gz:'application/gzip', tar:'application/x-tar'
});
export const extension = name => name.split('.').at(-1).toLowerCase();
export function fileInfo(name, size) {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\x00-\x1f\x7f/\\]/.test(name)) throw new Error('文件名无效（最多 255 字符，不能包含路径或控制字符）');
  const mime = FILE_TYPES[extension(name)];
  if (!mime) throw new Error('不支持此文件类型');
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_SIZE) throw new Error('单个文件须大于 0 且不超过 25 MiB');
  return { mime };
}
export function materialName(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 255 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('资料名称须为 1–255 字符，不能包含控制字符');
  return value.trim();
}
export function materialURL(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x20\x7f]/.test(value) || !/^https?:\/\//i.test(value)) throw new Error('请填写有效的 HTTP/HTTPS 链接');
  let url; try { url = new URL(value); } catch { throw new Error('链接格式无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('请填写不含用户名密码的 HTTP/HTTPS 链接');
  return url.href;
}
export function formatSize(size) { return size < 1024 ? `${size} B` : size < 1048576 ? `${(size/1024).toFixed(1)} KiB` : `${(size/1048576).toFixed(1)} MiB`; }
