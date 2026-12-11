import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { voxcpmWarm, VOXCPM_LOAD_TIMEOUT_MS } from '../src/services/voxcpmClient.js';

describe('voxcpmWarm (wait for a slow VoxCPM2 model load)', () => {
  it('does nothing when the model is already loaded', async () => {
    let spoke = 0;
    await voxcpmWarm('bf_alice', { loaded: async () => true, speak: async () => { spoke++; } });
    assert.equal(spoke, 0);
  });

  it('loads the model with a warm-up line and the long load timeout', async () => {
    const calls = [];
    const progress = [];
    await voxcpmWarm('bf_alice', { loaded: async () => false, speak: async (...a) => { calls.push(a); }, onProgress: (m) => progress.push(m) });
    assert.deepEqual(calls, [['Ready.', 'bf_alice', { timeoutMs: VOXCPM_LOAD_TIMEOUT_MS }]]);
    assert.ok(VOXCPM_LOAD_TIMEOUT_MS >= 15 * 60_000, 'must outlast the ~14 min loads seen under memory pressure');
    assert.match(progress[0], /Loading the VoxCPM2 voice model/);
    assert.match(progress[1], /ready \(\d+ s\)/);
  });

  it('fails fast when the service is down (the caller then uses Kokoro)', async () => {
    await assert.rejects(voxcpmWarm('bf_alice', { loaded: async () => null, speak: async () => assert.fail('no warm-up when down') }), /not reachable/);
  });

  it('passes a load that times out on to the caller', async () => {
    await assert.rejects(voxcpmWarm('bf_alice', { loaded: async () => false, speak: async () => { throw new Error('The operation was aborted due to timeout'); } }), /timeout/);
  });
});
