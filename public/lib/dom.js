export const $ = id => document.getElementById(id);
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in node && !key.startsWith('aria-')) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  return node;
}
let toastTimer;
export function toast(text) {
  const target = $('toast'); target.textContent = text; target.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { target.hidden = true; }, 4500);
  toastTimer.unref?.();
}
export async function confirmAction(message) {
  $('confirm-message').textContent = message; $('confirm-dialog').showModal();
  return new Promise(resolve => {
    const finish = result => { $('confirm-dialog').close(); cleanup(); resolve(result); };
    const yes = () => finish(true), no = () => finish(false), cancel = () => finish(false);
    const cleanup = () => { $('confirm-yes').removeEventListener('click', yes); $('confirm-no').removeEventListener('click', no); $('confirm-dialog').removeEventListener('cancel', cancel); };
    $('confirm-yes').addEventListener('click', yes); $('confirm-no').addEventListener('click', no); $('confirm-dialog').addEventListener('cancel', cancel);
  });
}
export function bindCloseButtons() {
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => $(button.dataset.close).close()));
}
