/**
 * GET /agents/models — the model each agent is actually using right now
 * (resolved live through LiteLLM and the backend; see services/agentModels.js).
 * Mounted under /agents (NGINX: /api/agents/models), cookie-session auth.
 */
import { Router } from 'express';
import { expressAuth } from '../auth.js';
import { getAgentModels } from '../services/agentModels.js';

export function createAgentModelsRouter({ auth = expressAuth, lookup = getAgentModels } = {}) {
  const router = Router();
  router.get('/models', auth, async (_req, res) => {
    try {
      res.json({ agents: await lookup() });
    } catch (err) {
      console.error('[agentModels] lookup failed:', err.message);
      res.status(502).json({ error: 'model lookup failed' });
    }
  });
  return router;
}

export default createAgentModelsRouter();
