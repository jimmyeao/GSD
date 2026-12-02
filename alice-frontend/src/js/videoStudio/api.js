/** Video Studio REST client (backend: alice-backend/src/routes/video.js). */

import { fetchJson } from '../auth.js';

const B = '/api/video';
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
  create: (brief, options) => post('/projects', { brief, options }),
  editPlan: (id, patch) => fetchJson(`${B}/projects/${encodeURIComponent(id)}/plan`, { method: 'PATCH', body: patch }),
  animatic: (id) => post(`/projects/${encodeURIComponent(id)}/animatic`),
  render: (id) => post(`/projects/${encodeURIComponent(id)}/render`),
  revise: (id, message) => post(`/projects/${encodeURIComponent(id)}/revise`, { message }),
  studioLink: (id) => fetchJson(`${B}/projects/${encodeURIComponent(id)}/studio-link`),
};
