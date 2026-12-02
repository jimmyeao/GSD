/**
 * Tiny DOM builder for the Video Studio. Text always goes in via
 * textContent — project text (scripts, titles, vision-model notes) is never
 * parsed as HTML.
 *
 *   el('button', { class: 'vs-btn', onclick: fn, disabled: true }, 'Save')
 */

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'value') node.value = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const clear = (node) => { node.replaceChildren(); return node; };

/** A message for an error thrown by fetchJson ({status, body: response text}) or anything else. */
export function errorText(err) {
  let body = err?.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  return body?.error || err?.message || (err?.status ? `HTTP ${err.status}` : 'Something went wrong');
}

export const lines = (text) => String(text ?? '').split('\n').map(s => s.trim()).filter(Boolean);

export const fmtTime = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–');

export const STAGES = {
  questions: 'Answering questions', storyboard: 'Storyboard', rendering: 'Rendering', done: 'Finished',
};

// The backend's JSON body limit is 10 MB and images travel as base64 (+33%).
export const MAX_UPLOAD_BYTES = 7 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** Image Files → [{name, dataUrl}]; throws a readable Error for wrong types / too large. */
export async function readImages(files) {
  const list = [...files];
  const bad = list.find(f => !IMAGE_TYPES.includes(f.type));
  if (bad) throw new Error(`${bad.name}: only PNG, JPEG, WebP or GIF images`);
  const total = list.reduce((n, f) => n + f.size, 0);
  if (total > MAX_UPLOAD_BYTES) throw new Error(`images are ${(total / 1048576).toFixed(1)} MB together — at most 7 MB per upload`);
  return Promise.all(list.map(f => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: f.name, dataUrl: r.result });
    r.onerror = () => reject(new Error(`could not read ${f.name}`));
    r.readAsDataURL(f);
  })));
}

/** A hidden file input; `onFiles(FileList)` when the user picks. */
export function filePicker(onFiles, { multiple = false } = {}) {
  const input = el('input', { type: 'file', accept: IMAGE_TYPES.join(','), multiple, hidden: true });
  input.addEventListener('change', () => { if (input.files.length) onFiles(input.files); input.value = ''; });
  return input;
}
