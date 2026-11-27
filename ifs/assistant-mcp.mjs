// Optional stdio connection from an external assistant to an already running Workbench.
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { port: { type: 'string' } } });
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Usage: node ifs/assistant-mcp.mjs --port WORKBENCH_PORT');
  process.exit(2);
}
const origin = 'http://127.0.0.1:' + port;
const protocol = '2025-11-25';
const versions = new Set([protocol, '2025-06-18', '2025-03-26', '2024-11-05']);
const properties = {
  release: { type: 'integer', minimum: 0, description: 'Release number from ifs_releases.' },
  generation: { type: 'integer', minimum: 0, description: 'Index generation returned by ifs_releases.' },
  q: { type: 'string', maxLength: 320, description: 'Question, artifact, or qualified symbol to search for in the release index.' },
  ticket: { type: 'string', maxLength: 71 }, component: { type: 'string', maxLength: 100 },
  layer: { type: 'string', enum: ['Core', 'Cust', 'all'] },
  id: { type: 'integer', minimum: 0, description: 'Indexed source artifact ID.' },
  ref: { type: 'string', maxLength: 512, description: 'Indexed object reference.' },
};
const tools = [
  { name: 'ifs_releases', description: 'List available IFS source releases and the current index generation.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'ifs_investigate', description: 'Search the IFS release index using a ticket, symbol, file or component as a starting point. Returns indexed facts, source locations and coverage.',
    inputSchema: { type: 'object', properties, required: ['release', 'generation'], additionalProperties: false } },
].map(tool => ({ ...tool, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));

let initialized = false, token;
const running = new Map();
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const fail = (id, code, message) => send({ id, error: { code, message } });
async function get(route, query, signal) {
  const address = new URL(route, origin);
  address.search = new URLSearchParams(query);
  const res = await fetch(address, { redirect: 'error', signal, headers: token ? { 'x-ifs-token': token } : {} });
  if (!res.ok) throw new Error('The Workbench could not return this selection (HTTP ' + res.status + '). Check the release and generation.');
  return res.json();
}
function valid(args, key) {
  const rule = Object.hasOwn(properties, key) && properties[key], value = args[key];
  if (!rule) return false;
  if (rule.type === 'integer') return Number.isSafeInteger(value) && value >= 0;
  return typeof value === 'string' && (rule.enum ? rule.enum.includes(value) : value.trim().length && value.length <= rule.maxLength);
}
async function call(name, args, signal) {
  const session = await get('/api/state', {}, signal);
  if (session.aiLocalOnly !== false) throw new Error('This workspace restricts investigation to this computer.');
  if (!session.token || (token && token !== session.token)) throw new Error('The Workbench session changed. Reconnect to the intended workspace.');
  token = session.token;
  if (name === 'ifs_releases') return {
    generation: session.generation,
    releases: session.releases.map(({ label, layers }, release) => ({ release, label, layers })),
  };
  if (args.generation !== session.generation || !session.releases[args.release]) throw new Error('The release or index changed. Call ifs_releases again.');
  const data = await get('/api/investigation', { ...args, metadata: '1', handoff: '1' }, signal);
  if (data.metadataOnly !== true || !Array.isArray(data.evidence)) throw new Error('The Workbench does not support metadata-only handoff.');
  return { scope: data.scope, coverage: data.coverage, evidence: data.evidence.map(({ ref, artifact, path, file, layer, component, line, kind, text }) =>
    ({ ref, artifact, path, file, layer, component, line, kind, text })) };
}
async function handle(line) {
  let m;
  try { m = JSON.parse(line); } catch { return fail(null, -32700, 'Invalid JSON'); }
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(null, -32600, 'Invalid request');
  const { id, method, params } = m;
  if (id === undefined) {
    if (method === 'notifications/cancelled') running.get(params?.requestId)?.abort();
    return;
  }
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return fail(null, -32600, 'Invalid request ID');
  const result = value => send({ id, result: value });
  if (method === 'initialize') {
    if (initialized || typeof params?.protocolVersion !== 'string') return fail(id, -32602, 'Invalid initialization');
    initialized = true;
    return result({ protocolVersion: versions.has(params.protocolVersion) ? params.protocolVersion : protocol,
      capabilities: { tools: {} }, serverInfo: { name: 'floorplan-ifs', version: '1.0.0' } });
  }
  if (method === 'ping') return result({});
  if (!initialized) return fail(id, -32600, 'Initialize first');
  if (method === 'tools/list') return result({ tools });
  if (method !== 'tools/call') return fail(id, -32601, 'Unknown method');
  const name = params?.name, args = params?.arguments ?? {};
  if (!tools.some(tool => tool.name === name) || !args || typeof args !== 'object' || Array.isArray(args) ||
      (name === 'ifs_releases' ? Object.keys(args).length : (!('release' in args && 'generation' in args) ||
        !Object.keys(args).every(key => valid(args, key)) || ![args.q, args.ticket, args.component, args.ref, args.id].some(value => value !== undefined)))) {
    return fail(id, -32602, 'Invalid IFS tool arguments');
  }
  if (running.has(id) || running.size >= 3) return fail(id, -32000, 'Another investigation is in progress');
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const value = await call(name, args, AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]));
    result({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  } catch (error) {
    result({ isError: true, content: [{ type: 'text', text: error.message }] });
  } finally { running.delete(id); }
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', line => {
  if (line.length > 16384) fail(null, -32600, 'Request exceeds the stdio message limit');
  else handle(line).catch(() => fail(null, -32603, 'Could not process request'));
});
input.on('close', () => { for (const controller of running.values()) controller.abort(); });
