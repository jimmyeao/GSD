export const AGENTS = [
  {
    id: 'RouterAgent',
    label: 'Auto-Route',
    description: 'Automatically picks the best agent for your prompt.',
    icon: '⚡',
    model: 'Auto',
    isRouter: true,
  },
  {
    id: 'MailAgent',
    label: 'Mail',
    description: 'Email + calendar assistant. Can read, draft, reply, schedule — mutations always ask you to approve.',
    example: 'Reply to the latest email from Sarah confirming Thursday at 10am.',
    icon: '✉',
    model: '…', slot: 'mail',
  },
  {
    id: 'WebAgent',
    label: 'Web',
    description: 'Looks things up on the internet — weather, news, web search, and reading articles. Read-only.',
    example: "What's the weather in London today, and what are the top headlines?",
    icon: '🌐',
    model: '…', slot: 'mail',
  },
  {
    id: 'HomeAssistantAgent',
    label: 'Home',
    description: 'Controls your smart home through Home Assistant — lights, heating, blinds. Only devices exposed to Assist; locks and alarms ask for confirmation.',
    example: 'Turn off the kitchen light',
    icon: '🏠',
    model: 'Home Assistant',
  },
  {
    id: 'AlertAgent',
    label: 'Alert',
    description: 'Summarises alerts and suggests first-response actions.',
    example: 'Summarise these Zabbix alerts and flag anything critical.',
    icon: '🚨',
    model: '…', slot: 'general',
  },
  {
    id: 'AnalystAgent',
    label: 'Analyst',
    description: 'Analyses structured data, logs, and metrics to extract insight.',
    example: 'Analyse this CSV of login attempts and highlight anomalies.',
    icon: '📊',
    model: '…', slot: 'general',
  },
  {
    id: 'ArchitectAgent',
    label: 'Architect',
    description: 'Designs system architectures and evaluates trade-offs.',
    example: 'Design a highly-available file share for 200 Windows clients.',
    icon: '🏛',
    model: '…', slot: 'coder',
  },
  {
    id: 'AssistantAgent',
    label: 'Assistant',
    description: 'General-purpose conversational assistant for everyday questions.',
    example: 'Explain the difference between SCCM and Intune in plain English.',
    icon: '💬',
    model: '…', slot: 'general',
  },
  {
    id: 'ClientBriefAgent',
    label: 'Client Brief',
    description: 'Turns raw notes into polished client-facing briefs.',
    example: 'Write a one-page brief for a 50-seat Intune migration.',
    icon: '📋',
    model: '…', slot: 'general',
  },
  {
    id: 'CoderAgent',
    label: 'Coder',
    description: 'Writes, debugs, and refactors production code in any language.',
    example: 'Write a Python script to parse Intune CSV exports.',
    icon: '💻',
    model: '…', slot: 'coder',
  },
  {
    id: 'DemoAgent',
    label: 'Demo',
    description: 'Builds runnable demo scenarios and walk-through scripts.',
    example: 'Create a demo showing Autopilot enrolment end to end.',
    icon: '🎬',
    model: '…', slot: 'coder',
  },
  {
    id: 'DeployAgent',
    label: 'Deploy',
    description: 'Produces deployment plans, runbooks, and rollout checklists.',
    example: 'Draft a deployment plan for Defender for Endpoint.',
    icon: '🚀',
    model: '…', slot: 'coder',
  },
  {
    id: 'DiagramAgent',
    label: 'Diagram',
    description: 'Generates Mermaid diagrams for architecture and flows.',
    example: 'Diagram the Alice request flow from browser to model.',
    icon: '📐',
    model: '…', slot: 'general',
  },
  {
    id: 'DocAgent',
    label: 'Docs',
    description: 'Writes clear technical documentation and how-to guides.',
    example: 'Document how to rotate the Alice admin password.',
    icon: '📝',
    model: '…', slot: 'general',
  },
  {
    id: 'GitAgent',
    label: 'Git',
    description: 'Helps with Git workflows, commits, merges, and history.',
    example: 'Write a commit message for these staged changes.',
    icon: '🌿',
    model: '…', slot: 'general',
  },
  {
    id: 'HealthAgent',
    label: 'Health',
    description: 'Reports on service health and interprets diagnostics.',
    example: 'Interpret this systemctl status output for alice-web.',
    icon: '🩺',
    model: '…', slot: 'general',
  },
  {
    id: 'ImageAgent',
    label: 'Image',
    description: 'Generates images via a local ComfyUI pipeline.',
    example: 'Generate a dark, minimal hero image for a proposal deck.',
    icon: '🖼',
    model: 'ComfyUI', slot: 'comfyui',
  },
  {
    id: 'InfraAgent',
    label: 'Infra',
    description: 'Plans and scripts infrastructure changes for Windows and Linux.',
    example: 'Script the provisioning of a new Hyper-V VM from a template.',
    icon: '🏗',
    model: '…', slot: 'coder',
  },
  {
    id: 'LogWatchAgent',
    label: 'Log Watch',
    description: 'Watches log streams for errors and surfaces likely causes.',
    example: 'Scan these nginx error logs for the last hour and summarise.',
    icon: '🔍',
    model: '…', slot: 'general',
  },
  {
    id: 'ProposalAgent',
    label: 'Proposal',
    description: 'Drafts client-ready proposals with scope, cost, and risk.',
    example: 'Draft a proposal for a 100-seat Windows 11 refresh.',
    icon: '📄',
    model: '…', slot: 'coder',
  },
  {
    id: 'ResearchAgent',
    label: 'Research',
    description: 'Deep-dives into technical topics and cites sources.',
    example: 'Research best practices for Entra ID Conditional Access.',
    icon: '🔬',
    model: '…', slot: 'coder',
  },
  {
    id: 'ReviewAgent',
    label: 'Review',
    description: 'Reviews code for bugs, style, and security issues.',
    example: 'Review this PowerShell script for unsafe parameter handling.',
    icon: '🔎',
    model: '…', slot: 'coder',
  },
  {
    id: 'SlideAgent',
    label: 'Slides',
    description: 'Generates downloadable PowerPoint presentations.',
    example: 'Build a five-slide intro deck for a Alice client demo.',
    icon: '📊',
    model: '…', slot: 'general',
  },
  {
    id: 'TestAgent',
    label: 'Test',
    description: 'Writes unit and integration tests for existing code.',
    example: 'Write pytest tests for this Alice auth helper.',
    icon: '🧪',
    model: '…', slot: 'coder',
  },
  {
    id: 'VideoAgent',
    label: 'Video',
    description: 'Generates 1080p AI videos. Pick MiniMax H3 (slower, higher fidelity) or LTX-2.5 (faster) and a mode: image-to-video, first/last-frame, or (H3 only) character/style references.',
    example: 'A time-lapse of a modern office building from dawn to dusk, clouds moving across the sky.',
    icon: '🎬',
    model: 'ComfyUI', slot: 'comfyui',
  },
  {
    id: 'VideoScriptAgent',
    label: 'Video Script',
    description: 'Writes scripts and shot lists for short technical videos.',
    example: 'Write a 90-second video script explaining Alice.',
    icon: '🎥',
    model: '…', slot: 'general',
  },
  {
    id: 'MusicAgent',
    label: 'Music',
    description: 'Generates music tracks with ACE-Step, for pairing with Alice-generated videos. Instrumental by default; set a duration and optionally add lyrics.',
    example: 'Ambient, calm piano, cinematic swell, 80 BPM, instrumental.',
    icon: '🎵',
    model: 'ComfyUI', slot: 'comfyui',
  },
  {
    id: 'ExplainerAgent',
    label: 'Explainer',
    description: 'Turns a product or topic brief into a finished explainer or promo video: planned scenes, voiceover, an on-camera presenter, background images, music, captions and motion graphics. Takes 10-25 minutes.',
    example: 'Explainer for PulseBoard, an analytics dashboard for small e-commerce teams: connects to Shopify and Stripe in two clicks, replaces weekly spreadsheet reporting, beta teams cut reporting time by 87%. Free 14-day trial.',
    icon: '🎞️',
    model: 'ComfyUI', slot: 'comfyui',
  },
  {
    id: 'SfxAgent',
    label: 'Sound FX',
    description: 'Generates sound effects, ambience and one-shots with Stable Audio 3. Describe the source, material and space; set a duration (impacts 1-3s, ambience 6-15s+).',
    example: 'Glass bottle shattering on a concrete floor, close-up, sharp impact then tinkling shards.',
    icon: '🔊',
    model: 'ComfyUI', slot: 'comfyui',
  },
];

// Badge colour follows the agent's model slot, not the model's name — the
// name is whatever the backend reports it's actually running.
const SLOT_BADGE_CLASS = {
  coder: 'badge-coder',
  general: 'badge-general',
  mail: 'badge-mail',
  comfyui: 'badge-image',
};

export function badgeClassFor(agent) {
  if (agent.isRouter) return 'badge-auto';
  return SLOT_BADGE_CLASS[agent.slot] || 'badge-general';
}

/**
 * Overwrite each agent's `model` (and `slot`) with what the backend says it is
 * actually using right now (GET /api/agents/models — resolved live through
 * LiteLLM and vLLM/Ollama). Returns true if anything changed.
 */
export function applyAgentModels(agents, reported) {
  let changed = false;
  for (const agent of agents) {
    const r = reported?.[agent.id];
    if (!r || typeof r.model !== 'string') continue;
    const title = r.detail || (r.id ? `${r.id}${r.backend ? ` (${r.backend})` : ''}` : '');
    const options = r.options && typeof r.options === 'object' ? r.options : null;
    const before = JSON.stringify([agent.model, agent.slot, agent.modelTitle, agent.options ?? null]);
    agent.model = r.model;
    if (r.slot) agent.slot = r.slot;
    agent.modelTitle = title;
    agent.options = options;
    if (before !== JSON.stringify([agent.model, agent.slot, agent.modelTitle, agent.options])) changed = true;
  }
  return changed;
}

/**
 * The model an agent will use for the picker choice the user has made
 * (Image/Video agents have a model picker; others ignore `choice`).
 * Returns { model, title }.
 */
export function displayModel(agent, choice) {
  const picked = choice && agent.options?.[choice];
  if (picked && typeof picked.model === 'string') {
    return { model: picked.model, title: picked.id ? `${picked.id} (ComfyUI)` : '' };
  }
  return { model: agent.model, title: agent.modelTitle || '' };
}

/**
 * Rename a model <select>'s options to the models the backend reports, keeping
 * each option's speed/quality hint, e.g. "LTX-2.5 (faster)". "auto" options
 * read "Auto (<model it resolves to>)".
 */
export function labelPickerOptions(select, options) {
  if (!select || !options) return;
  for (const option of Array.from(select.options || [])) {
    const r = options[option.value];
    if (!r || typeof r.model !== 'string') continue;
    if (option.dataset.hint === undefined) {
      const m = /\(([^)]*)\)\s*$/.exec(option.textContent || '');
      option.dataset.hint = option.value === 'auto' || !m ? '' : m[1];
    }
    const hint = option.dataset.hint;
    option.textContent = option.value === 'auto' ? `Auto (${r.model})` : `${r.model}${hint ? ` (${hint})` : ''}`;
    if (r.id) option.title = r.id;
  }
}
