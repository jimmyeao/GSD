/** Video Studio REST client (backend: alice-backend/src/routes/video.js). */

import { fetchJson } from '../auth.js';

const B = '/api/video';
const P = (id) => `/projects/${encodeURIComponent(id)}`; // relative to B (post() adds it)
const post = (path, body) => fetchJson(`${B}${path}`, { method: 'POST', body: body ?? {} });

export const videoApi = {
  styles: () => fetchJson(`${B}/styles`),
  preview: ({ style, palette, fonts, accent }) => {
    const q = new URLSearchParams({ style });
    if (palette) q.set('palette', palette);
    if (fonts) q.set('fonts', fonts);
    if (accent) q.set('accent', accent);
    return fetchJson(`${B}/styles/preview?${q}`);
  },
  list: () => fetchJson(`${B}/projects`),
  get: (id) => fetchJson(`${B}/projects/${encodeURIComponent(id)}`),
  create: (brief, options, images) => post('/projects', { brief, options, ...(images?.length ? { images } : {}) }),
  reopen: (id) => fetchJson(`${B}/projects/${encodeURIComponent(id)}/reopen`, { method: 'POST', body: {} }),
  discardEdits: (id) => fetchJson(`${B}/projects/${encodeURIComponent(id)}/discard-edits`, { method: 'POST', body: {} }),
  editPlan: (id, patch) => fetchJson(`${B}/projects/${encodeURIComponent(id)}/plan`, { method: 'PATCH', body: patch }),
  animatic: (id) => post(`/projects/${encodeURIComponent(id)}/animatic`),
  render: (id) => post(`/projects/${encodeURIComponent(id)}/render`),
  revise: (id, message) => post(`/projects/${encodeURIComponent(id)}/revise`, { message }),
  studioLink: (id) => fetchJson(`${B}/projects/${encodeURIComponent(id)}/studio-link`),
  // asset bin (scene = 0-based plan index)
  regenerate: (id, scene, asset) => post(`${P(id)}/scenes/${scene}/regenerate`, { asset }),
  pick: (id, scene, asset, file) => post(`${P(id)}/scenes/${scene}/pick`, { asset, file }),
  uploadBackground: (id, scene, image) => post(`${P(id)}/scenes/${scene}/upload`, { image }),
  addImages: (id, images) => post(`${P(id)}/images`, { images }),
  portraits: (id) => post(`${P(id)}/portraits`),
  pickPortrait: (id, file) => post(`${P(id)}/portrait`, { file }),
  critique: (id, scene, index, action) => post(`${P(id)}/critique`, { scene, index, action }),
  duplicate: (id) => post(`${P(id)}/duplicate`),
  remove: (id) => fetchJson(`${B}${P(id)}`, { method: 'DELETE' }),
  queue: () => fetchJson(`${B}/queue`),
  cancelQueued: (id) => post(`${P(id)}/queue/cancel`),
};
