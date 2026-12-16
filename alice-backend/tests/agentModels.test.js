import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSlots, agentModels, getAgentModels, shortName, _resetCache,
} from '../src/services/agentModels.js';
import { createAgentModelsRouter } from '../src/routes/agentModels.js';

const CFG = {
  llmGatewayKey: 'test-key',
  models: {
    general: { endpoint: 'http://localhost:4000', model: 'alice-general' },
    coder: { endpoint: 'http://localhost:4000', model: 'alice-coder' },
    mail: { endpoint: 'http://localhost:4000/v1', model: 'alice-mail' },
  },
};
const VLLM_ROUTE = { model: 'hosted_vllm/gpt-4o', api_base: 'http://127.0.0.1:8765/v1' };
const VLLM_MODELS = { data: [{ id: 'laguna', root: 'RadixArk/Qwen4-35B-A3B-NVFP4' }, { id: 'gpt-4o', root: 'RadixArk/Qwen4-35B-A3B-NVFP4' }] };

function fakeFetch(routes, calls = []) {
  return async (url, opts = {}) => {
    calls.push({ url, auth: opts.headers?.Authorization });
    const body = routes[url];
    if (body === undefined) return { ok: false, status: 404, json: async () => ({}) };
    if (body instanceof Error) throw body;
    return { ok: true, status: 200, json: async () => body };
  };
}
const info = params => ({
  data: ['alice-general', 'alice-coder', 'alice-mail'].map(model_name => ({ model_name, litellm_params: params })),
});

describe('agentModels — live model resolution', () => {
  it('follows alias -> LiteLLM route -> vLLM root to the real model, not the container alias', async () => {
    const calls = [];
    const slots = await resolveSlots({
      cfg: CFG,
      fetchImpl: fakeFetch({
        'http://localhost:4000/model/info': info(VLLM_ROUTE),
        'http://127.0.0.1:8765/v1/models': VLLM_MODELS,
      }, calls),
    });
    for (const slot of ['general', 'coder', 'mail']) {
      assert.deepEqual(slots[slot], { name: 'Qwen4-35B-A3B-NVFP4', id: 'RadixArk/Qwen4-35B-A3B-NVFP4', backend: 'vLLM' });
    }
    // One gateway lookup shared by all slots (mail's /v1 suffix is normalised), sent with the key.
    const gw = calls.filter(c => c.url.endsWith('/model/info'));
    assert.equal(gw.length, 1);
    assert.equal(gw[0].auth, 'Bearer test-key');
  });

  it('reports the Ollama fallback while comfyManager has swapped LiteLLM to comfy mode', async () => {
    const slots = await resolveSlots({
      cfg: CFG,
      fetchImpl: fakeFetch({
        'http://localhost:4000/model/info': info({ model: 'ollama_chat/qwen3:8b', api_base: 'http://127.0.0.1:11434' }),
      }),
    });
    assert.deepEqual(slots.general, { name: 'qwen3:8b', id: 'qwen3:8b', backend: 'Ollama' });
  });

  it('never follows a non-local api_base, and degrades to null when the gateway is down', async () => {
    const calls = [];
    const remote = await resolveSlots({
      cfg: CFG,
      fetchImpl: fakeFetch({
        'http://localhost:4000/model/info': info({ model: 'hosted_vllm/x/Model-7B', api_base: 'http://evil.example:8000/v1' }),
      }, calls),
    });
    assert.ok(!calls.some(c => c.url.includes('evil.example')));
    assert.equal(remote.general.name, 'Model-7B');

    const down = await resolveSlots({ cfg: CFG, fetchImpl: fakeFetch({ 'http://localhost:4000/model/info': new Error('ECONNREFUSED') }) });
    assert.deepEqual(down, { general: null, coder: null, mail: null });
  });

  it('maps every agent from its registry slot; ComfyUI and Auto stay fixed', () => {
    const r = { name: 'Qwen4-35B-A3B-NVFP4', id: 'RadixArk/Qwen4-35B-A3B-NVFP4', backend: 'vLLM' };
    const media = planner => ({ VideoAgent: { slot: 'comfyui', model: 'MiniMax H3', id: 'h3.safetensors', backend: 'ComfyUI', plannedBy: planner.name } });
    const out = agentModels({ general: r, coder: r, mail: null }, {
      RouterAgent: { model: 'general' }, MailAgent: { model: 'mail' }, CoderAgent: { model: 'coder' },
      VideoAgent: { model: 'comfyui' }, SfxAgent: { model: 'comfyui' },
    }, media);
    assert.equal(out.RouterAgent.model, 'Auto');
    assert.deepEqual(out.CoderAgent, { slot: 'coder', model: 'Qwen4-35B-A3B-NVFP4', id: r.id, backend: 'vLLM' });
    assert.equal(out.MailAgent.model, 'Unavailable');
    assert.equal(out.VideoAgent.model, 'MiniMax H3');
    assert.equal(out.VideoAgent.plannedBy, 'Qwen4-35B-A3B-NVFP4', 'media agents get the live general LLM');
    assert.equal(out.SfxAgent.model, 'ComfyUI', 'unknown media agent falls back to ComfyUI');
    assert.equal(shortName('RadixArk/Qwen4-35B-A3B-NVFP4'), 'Qwen4-35B-A3B-NVFP4');
  });

  it('caches for 15 s and shares one in-flight lookup', async () => {
    _resetCache();
    let n = 0, t = 1_000;
    const resolve = async () => { n++; return { general: { name: `M${n}`, id: `M${n}`, backend: 'vLLM' }, coder: null, mail: null }; };
    const [a, b] = await Promise.all([getAgentModels({ now: () => t, resolve }), getAgentModels({ now: () => t, resolve })]);
    assert.equal(n, 1);
    assert.equal(a, b);
    t += 10_000; await getAgentModels({ now: () => t, resolve }); assert.equal(n, 1);
    t += 6_000; const fresh = await getAgentModels({ now: () => t, resolve }); assert.equal(n, 2);
    assert.equal(fresh.AssistantAgent.model, 'M2');
    _resetCache();
  });

  it('GET /models is behind auth and returns the lookup', async () => {
    const seen = [];
    const router = createAgentModelsRouter({
      auth: (_req, _res, next) => { seen.push('auth'); next(); },
      lookup: async () => ({ MailAgent: { model: 'Qwen4-35B-A3B-NVFP4' } }),
    });
    const layer = router.stack.find(l => l.route?.path === '/models');
    const handlers = layer.route.stack.map(s => s.handle);
    let body;
    const res = { json: b => { body = b; }, status() { return this; } };
    await new Promise(done => handlers[0]({}, res, done));
    await handlers[1]({}, res);
    assert.deepEqual(seen, ['auth']);
    assert.deepEqual(body, { agents: { MailAgent: { model: 'Qwen4-35B-A3B-NVFP4' } } });
  });
});
