/**
 * Resolves which model each agent is ACTUALLY using right now, so the UI never
 * shows a stale hard-coded name (the vLLM container is still called "laguna"
 * long after it stopped serving Laguna).
 *
 * Chain: agent -> model slot (registry.js: general/coder/mail/comfyui)
 *        -> LiteLLM alias (config.models[slot].model, e.g. alice-mail)
 *        -> LiteLLM route (/model/info: hosted_vllm/gpt-4o @ :8765, or
 *           ollama_chat/qwen3:8b while comfyManager has swapped to comfy mode)
 *        -> backend's real model (vLLM /v1/models `root`, e.g.
 *           RadixArk/Qwen4-35B-A3B-NVFP4).
 *
 * Resolved live with a short cache, so it follows model swaps and the
 * ComfyUI-time Ollama fallback without a restart.
 */
import { config } from '../config.js';
import { AGENT_REGISTRY } from '../agents/registry.js';
import { mediaAgentModels } from './mediaModels.js';

const CACHE_MS = 15_000;
const TIMEOUT_MS = 3_000;
const LLM_SLOTS = ['general', 'coder', 'mail'];
// LiteLLM's api_base values are followed only to this box's own services.
const LOCAL_BASE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

/** "RadixArk/Qwen4-35B-A3B-NVFP4" -> "Qwen4-35B-A3B-NVFP4"; "ollama_chat/qwen3:8b" -> "qwen3:8b". */
export function shortName(id) {
  return String(id || '').split('/').pop();
}

async function getJson(fetchImpl, url, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Real model behind one LiteLLM route: { name, id, backend } or null. */
async function resolveRoute(fetchImpl, params) {
  const [provider, ...rest] = String(params?.model || '').split('/');
  const served = rest.join('/');
  const base = String(params?.api_base || '').replace(/\/+$/, '');
  if (provider === 'ollama_chat' || provider === 'ollama') {
    return { name: served, id: served, backend: 'Ollama' };
  }
  if ((provider === 'hosted_vllm' || provider === 'openai') && LOCAL_BASE.test(base)) {
    const url = /\/v1$/.test(base) ? `${base}/models` : `${base}/v1/models`;
    const data = await getJson(fetchImpl, url);
    const hit = (data?.data || []).find(m => m.id === served);
    const id = hit?.root || hit?.id || served;
    return { name: shortName(id), id, backend: 'vLLM' };
  }
  return served ? { name: shortName(served), id: served, backend: provider } : null;
}

/** { general: {name,id,backend}|null, coder: ..., mail: ... } from the live gateway. */
export async function resolveSlots({ fetchImpl = fetch, cfg = config } = {}) {
  const out = {};
  const infoByGateway = new Map();
  for (const slot of LLM_SLOTS) {
    out[slot] = null;
    const { endpoint, model: alias } = cfg.models[slot] || {};
    if (!endpoint || !alias) continue;
    try {
      const gw = endpoint.replace(/\/+$/, '').replace(/\/v1$/, '');
      if (!infoByGateway.has(gw)) {
        const headers = cfg.llmGatewayKey ? { Authorization: `Bearer ${cfg.llmGatewayKey}` } : {};
        infoByGateway.set(gw, getJson(fetchImpl, `${gw}/model/info`, headers));
      }
      const info = await infoByGateway.get(gw);
      const route = (info?.data || []).find(r => r.model_name === alias);
      out[slot] = route ? await resolveRoute(fetchImpl, route.litellm_params) : null;
    } catch (err) {
      console.warn(`[agentModels] could not resolve '${slot}' (${alias}): ${err.message}`);
    }
  }
  return out;
}

/**
 * Per-agent display info: { AgentId: { slot, model, id, backend, [options, selected, detail] } }.
 * ComfyUI agents are named from the model files they load (services/mediaModels.js).
 */
export function agentModels(slots, registry = AGENT_REGISTRY, media = mediaAgentModels) {
  const out = {};
  const comfy = media(slots.general);
  for (const [agentId, def] of Object.entries(registry)) {
    const slot = def.model;
    if (agentId === 'RouterAgent') { out[agentId] = { slot, model: 'Auto', id: null, backend: null }; continue; }
    if (slot === 'comfyui') { out[agentId] = comfy[agentId] ?? { slot, model: 'ComfyUI', id: null, backend: 'ComfyUI' }; continue; }
    const r = slots[slot];
    out[agentId] = r
      ? { slot, model: r.name, id: r.id, backend: r.backend }
      : { slot, model: 'Unavailable', id: null, backend: null };
  }
  return out;
}

let cache = { at: 0, value: null };
let inflight = null;

/** Cached for CACHE_MS; concurrent callers share one lookup. */
export async function getAgentModels({ now = Date.now, resolve = resolveSlots } = {}) {
  if (cache.value && now() - cache.at < CACHE_MS) return cache.value;
  if (!inflight) {
    inflight = resolve()
      .then(slots => { cache = { at: now(), value: agentModels(slots) }; return cache.value; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

export function _resetCache() { cache = { at: 0, value: null }; inflight = null; }
