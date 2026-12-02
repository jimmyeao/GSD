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

/** A message for an error thrown by fetchJson ({status, body}) or anything else. */
export function errorText(err) {
  return err?.body?.error || err?.message || (err?.status ? `HTTP ${err.status}` : 'Something went wrong');
}

export const lines = (text) => String(text ?? '').split('\n').map(s => s.trim()).filter(Boolean);

export const fmtTime = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–');

export const STAGES = {
  questions: 'Answering questions', storyboard: 'Storyboard', rendering: 'Rendering', done: 'Finished',
};
