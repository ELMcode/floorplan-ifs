import { discoverAskClis } from './ask-cli.mjs';
import { listHttpModels, normalizeEndpoint } from './ask-http.mjs';

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

function modelId(value, required) {
  if (!required && (value === undefined || value === '')) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) {
    reject(400, 'Enter a valid model ID.');
  }
  return value.trim();
}

export function createAskSession({ initial, localOnly, discover = discoverAskClis }) {
  let selected = initial && { kind: 'local', port: initial.port, model: initial.model,
    baseUrl: 'http://127.0.0.1:' + initial.port + '/v1' };
  let revision = 0, pending = false, epoch = new AbortController();

  function state() {
    let aiProvider = null;
    if (selected) {
      aiProvider = { kind: selected.kind, model: selected.model };
      if (selected.kind === 'custom') aiProvider.baseUrl = selected.baseUrl;
      if (selected.kind === 'local') aiProvider.port = selected.port;
    }
    return { aiProvider, aiRevision: revision, aiLocalOnly: localOnly };
  }
  function set(value) {
    epoch.abort();
    epoch = new AbortController();
    revision++;
    selected = value;
    return state();
  }
  function check(value) {
    if (value !== revision) reject(409, 'The AI provider changed. Review the current destination and try again.');
  }
  async function clis() {
    return localOnly ? { codex: false, claude: false } : discover();
  }
  async function configure(body, ownPort) {
    check(body.revision);
    const { action, kind } = body;
    if (action === 'disconnect') return set(undefined);
    if (!['list', 'connect'].includes(action) || !['local', 'custom', 'codex', 'claude'].includes(kind)) {
      reject(400, 'Choose an available AI provider and action.');
    }
    if (localOnly && kind !== 'local') reject(403, 'This workspace allows only inference on this computer.');
    if (pending) reject(429, 'Another provider check is in progress.');
    const model = modelId(body.model, action === 'connect' && (kind === 'local' || kind === 'custom'));
    const provider = { kind, model };
    if (kind === 'local') {
      const port = typeof body.port === 'number' || (typeof body.port === 'string' && /^\d+$/.test(body.port))
        ? Number(body.port) : NaN;
      if (!Number.isInteger(port) || port <= 0 || port > 65535 || port === ownPort) {
        reject(400, 'Enter a local inference port different from the workbench port.');
      }
      Object.assign(provider, { port, baseUrl: 'http://127.0.0.1:' + port + '/v1' });
    } else if (kind === 'custom') {
      try { provider.baseUrl = normalizeEndpoint(body.baseUrl); }
      catch (error) { reject(400, error.message); }
      const endpoint = new URL(provider.baseUrl);
      if (['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname) && Number(endpoint.port) === ownPort) {
        reject(400, 'Enter the inference server URL instead of the workbench URL.');
      }
      if (body.apiKey !== undefined && (typeof body.apiKey !== 'string' || body.apiKey.length > 8192 || /[^\x20-\x7e]/.test(body.apiKey))) {
        reject(400, 'Enter a valid single-line API key.');
      }
      provider.apiKey = body.apiKey;
    }
    pending = true;
    try {
      if (kind === 'codex' || kind === 'claude') {
        if (action === 'list') reject(400, 'Use the CLI default or enter a model supported by your CLI.');
        const installed = await clis();
        if (!installed[kind]) reject(409, 'This CLI is unavailable. Check its installation and refresh provider availability.');
        if (kind === 'codex' && installed.codexGlobalInstructions) {
          if (body.allowGlobalInstructions !== true) reject(409, 'Review the global instructions option before using Codex.');
          provider.allowGlobalInstructions = true;
        }
      } else if (action === 'list' || kind === 'local') {
        const models = await listHttpModels(provider, AbortSignal.any([epoch.signal, AbortSignal.timeout(10000)]));
        check(body.revision);
        if (action === 'list') return { models };
        if (!models.includes(model)) reject(409, 'Refresh the available models and select a model again.');
      }
      check(body.revision);
      return set(provider);
    } finally { pending = false; }
  }
  return { state, clis, configure, check, get selected() { return selected; },
    get signal() { return epoch.signal; }, get revision() { return revision; } };
}
