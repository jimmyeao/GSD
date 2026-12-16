/**
 * agents.js — sidebar model badges come from the backend's live report
 * (GET /api/agents/models), never from hard-coded names.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS, applyAgentModels, badgeClassFor, displayModel, labelPickerOptions } from '../src/js/agents.js';

describe('agent model badges', () => {
  it('has no hard-coded LLM model names left', () => {
    for (const a of AGENTS) {
      assert.ok(!/laguna|qwen/i.test(a.model), `${a.id} still hard-codes ${a.model}`);
    }
  });

  it('applies the reported model, slot and hover title, and reports whether anything changed', () => {
    const agents = [{ id: 'MailAgent', model: '…', slot: 'mail' }, { id: 'VideoAgent', model: 'ComfyUI', slot: 'comfyui' }];
    const reported = {
      MailAgent: { slot: 'mail', model: 'Qwen4-35B-A3B-NVFP4', id: 'RadixArk/Qwen4-35B-A3B-NVFP4', backend: 'vLLM' },
      VideoAgent: { slot: 'comfyui', model: 'ComfyUI', id: null, backend: 'ComfyUI' },
    };
    assert.equal(applyAgentModels(agents, reported), true);
    assert.equal(agents[0].model, 'Qwen4-35B-A3B-NVFP4');
    assert.equal(agents[0].modelTitle, 'RadixArk/Qwen4-35B-A3B-NVFP4 (vLLM)');
    assert.equal(applyAgentModels(agents, reported), false, 'same report -> no rebuild');

    // ComfyUI job swaps chat to the Ollama fallback: the badge follows it.
    reported.MailAgent = { slot: 'mail', model: 'qwen3:8b', id: 'qwen3:8b', backend: 'Ollama' };
    assert.equal(applyAgentModels(agents, reported), true);
    assert.equal(agents[0].model, 'qwen3:8b');
  });

  it('ignores agents missing from the report and malformed entries', () => {
    const agents = [{ id: 'X', model: '…', slot: 'general' }];
    assert.equal(applyAgentModels(agents, { X: { model: 42 } }), false);
    assert.equal(applyAgentModels(agents, null), false);
    assert.equal(agents[0].model, '…');
  });

  it('colours badges by slot', () => {
    assert.equal(badgeClassFor({ slot: 'coder' }), 'badge-coder');
    assert.equal(badgeClassFor({ slot: 'mail' }), 'badge-mail');
    assert.equal(badgeClassFor({ slot: 'comfyui' }), 'badge-image');
    assert.equal(badgeClassFor({ isRouter: true, slot: 'general' }), 'badge-auto');
    assert.equal(badgeClassFor({}), 'badge-general');
  });

  it('Image/Video badges follow the picker choice, using the reported options', () => {
    const agent = { id: 'VideoAgent', model: '…', slot: 'comfyui' };
    applyAgentModels([agent], { VideoAgent: {
      slot: 'comfyui', model: 'MiniMax H3', id: 'h3.safetensors', backend: 'ComfyUI',
      options: { h3: { model: 'MiniMax H3', id: 'h3.safetensors' }, ltx: { model: 'LTX-2.5', id: 'ltx.safetensors' } },
    } });
    assert.deepEqual(displayModel(agent, 'ltx'), { model: 'LTX-2.5', title: 'ltx.safetensors (ComfyUI)' });
    assert.equal(displayModel(agent, 'h3').model, 'MiniMax H3');
    assert.equal(displayModel(agent, 'nope').model, 'MiniMax H3', 'unknown choice -> reported default');
    assert.equal(displayModel({ model: 'X', modelTitle: 't' }, undefined).title, 't');
  });

  it('relabels picker options with the real model names, keeping their hints', () => {
    const mk = (value, text) => ({ value, textContent: text, dataset: {}, title: '' });
    const select = { options: [mk('auto', 'Auto (ERNIE Turbo / SD)'), mk('flux2', 'Flux.2 Dev (slower, higher fidelity)'), mk('krea2', 'Krea 2 Turbo (fast, aesthetic)')] };
    const opts = { auto: { model: 'ERNIE Image Turbo', id: 'e.safetensors' }, flux2: { model: 'Flux.3 Dev', id: 'f3.safetensors' }, krea2: { model: 'Not installed', id: null } };
    labelPickerOptions(select, opts);
    assert.deepEqual(select.options.map(o => o.textContent), ['Auto (ERNIE Image Turbo)', 'Flux.3 Dev (slower, higher fidelity)', 'Not installed (fast, aesthetic)']);
    labelPickerOptions(select, opts); // idempotent: hint isn't re-parsed from the new text
    assert.equal(select.options[1].textContent, 'Flux.3 Dev (slower, higher fidelity)');
    assert.equal(select.options[1].title, 'f3.safetensors');
    labelPickerOptions(null, opts); labelPickerOptions(select, null); // no-ops
  });
});
