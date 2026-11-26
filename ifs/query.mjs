#!/usr/bin/env node
import http from 'node:http';
import { parseArgs } from 'node:util';
import { createOfflineQuery, traceSource } from './lib/offline-query.mjs';

const invocation = process.argv[0] === process.argv[1] ? 'floorplan-ifs-query.exe' : 'node ifs/query.mjs';
const usage = 'Usage: ' + invocation + ' <init|audit|find|callers|callees|impact|unit|trace|findings|status|changes|replay> [NAME]\n' +
  'Choose --port PORT for a running workbench or --config FILE, --core DIR [--cust DIR], or --cust DIR for offline queries.\n' +
  'Use init with offline release options and --cache-dir DIR to save an index. Use audit [--strict] with offline release options.\n' +
  'Use --previous-core DIR [--previous-cust DIR] to compare two releases.\n' +
  'Filters: --release INDEX --layer Core|Cust|touched|all --component NAME --kind TYPE --file PATH --unit NAME --rule CODE --severity error|warning|info.\n' +
  'Bounds: --ref OBJECT --depth N --limit N --offset N. Use --execution effective for proven Cust dispatch in object links and trace.\n' +
  'Trace accepts --id ID --line LINE, a unique Package_API.Method, or --source FILE --line LINE.';

const options = {
  port: { type: 'string' }, release: { type: 'string' }, layer: { type: 'string' }, component: { type: 'string' },
  kind: { type: 'string' }, rule: { type: 'string' }, ref: { type: 'string' }, limit: { type: 'string' },
  offset: { type: 'string' }, depth: { type: 'string' }, id: { type: 'string' }, line: { type: 'string' },
  execution: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  config: { type: 'string' }, core: { type: 'string' }, cust: { type: 'string' }, label: { type: 'string' },
  'previous-core': { type: 'string' }, 'previous-cust': { type: 'string' }, 'previous-label': { type: 'string' },
  'cache-dir': { type: 'string' }, strict: { type: 'boolean' }, source: { type: 'string' },
  file: { type: 'string' }, unit: { type: 'string' }, select: { type: 'string' }, method: { type: 'string' }, severity: { type: 'string' },
};
const modes = new Set(['find', 'unit', 'status', 'findings', 'changes', 'replay', 'trace', 'callers', 'callees', 'impact', 'init', 'audit']);
const rootOptions = ['config', 'core', 'cust', 'label', 'previous-core', 'previous-cust', 'previous-label', 'cache-dir'];

function requestAt(port, route, options = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== '') query.set(key, value);
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname: '127.0.0.1', port, path: route + '?' + query, agent: false,
      signal: AbortSignal.timeout(60000) }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 12 * 1024 * 1024) response.destroy(new Error('Response exceeds the query limit.'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (response.statusCode !== 200) throw new Error(value.error ?? 'The local query failed.');
          resolve(value);
        } catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
  });
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options });
  const [command, ...words] = positionals;
  const query = words.join(' ');
  if (values.help) { console.log(usage); return; }
  if (!modes.has(command)) throw new Error(usage);
  if (values.strict && command !== 'audit') throw new Error('--strict is available for audit.');
  if (values.severity && !['error', 'warning', 'info'].includes(values.severity)) throw new Error('Choose error, warning or info severity.');
  if (values.line !== undefined && (!/^\d+$/.test(values.line) || !Number.isSafeInteger(Number(values.line)) || Number(values.line) < 1)) {
    throw new Error('Choose a positive source line number.');
  }
  const offlineOptions = rootOptions.some(option => values[option] !== undefined);
  if (values.source) {
    if (command !== 'trace' || values.port !== undefined || offlineOptions || values.id || values.ref ||
        (!values.line && !values.method && !query)) throw new Error('Use trace --source FILE with --line or a method name.');
    return traceSource(values.source, { line: values.line, method: values.method || query || undefined, select: values.select });
  }
  let local;
  if (values.port !== undefined) {
    if (offlineOptions || command === 'init' || command === 'audit') throw new Error('Use --port for workbench queries or offline release options.');
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a workbench port from 1 to 65535.');
    local = (route, options) => requestAt(port, route, options);
  } else {
    local = await createOfflineQuery(values, command);
  }
  const state = await local('/api/state');
  if (!state.releases.length) throw new Error('The local index is still building or was unavailable.');
  const release = values.release ?? state.releases.length - 1;
  if (!/^(0|[1-9]\d*)$/.test(String(release)) || !state.releases[release]) throw new Error('Choose a release index from the status command.');
  const opts = { release, generation: state.generation, q: query, layer: values.layer, component: values.component,
    kind: values.kind, file: values.file, unit: values.unit, limit: values.limit, offset: values.offset, execution: values.execution,
    select: values.select, method: values.method, severity: values.severity };
  if (command === 'init') return state;
  if (command === 'audit') {
    const filters = { ...opts, layer: opts.layer || 'all', code: values.rule, counts: true };
    const { counts, ...findings } = await local('/api/issues', filters);
    const upgrade = await local('/audit-upgrade', filters);
    if (values.strict && (counts.error || upgrade?.counts.error)) process.exitCode = 1;
    const { label, layers, stats } = state.releases[release];
    return { release: label, layers, counts, findings, ...(upgrade ? { upgrade } : {}), stats };
  }
  if (command === 'status') {
    const { token, ...safe } = state;
    return { ...safe, source: await local('/api/snapshot-status', opts) };
  }
  if (command === 'find') return {
    artifacts: await local('/api/search', opts), objects: await local('/api/symbols', opts)
  };
  if (command === 'unit') {
    const files = await local('/api/search', { ...opts, limit: 100 });
    const exact = files.items.filter(f => f.name.toUpperCase() === query.toUpperCase());
    return { unit: query, files: await Promise.all(exact.map(file => local('/api/artifact', { ...opts, id: file.id, limit: values.limit ?? 35 }))),
      ...(exact.length ? {} : { suggestions: files.items.slice(0, 15) }) };
  }
  if (command === 'findings') return local('/api/issues', { ...opts, code: values.rule });
  if (command === 'changes') return local('/api/changes', { ...opts, view: values.rule === 'files' ? 'changes' : 'risks' });
  if (command === 'replay') return local('/api/replay', { ...opts, status: values.rule });
  if (command === 'trace' && values.id && (values.line || values.method)) {
    const trace = await local('/api/routine', { ...opts, id: values.id, line: values.line });
    if (!trace) throw new Error('No executable procedure or function matches the requested source location.');
    return trace;
  }
  if (['callers', 'callees', 'impact', 'trace'].includes(command)) {
    const direction = command === 'callees' ? 'outgoing' : 'incoming';
    let ref = values.ref, item;
    if (!ref) {
      const result = await local('/api/symbols', { ...opts, limit: 50 });
      const exact = result.items.filter(m => m.name.toUpperCase() === query.split('.').at(-1).toUpperCase());
      const eligible = command === 'trace' ? exact.filter(m => ['procedure', 'function'].includes(m.kind)) : exact;
      if (eligible.length === 1) {
        item = eligible[0];
        ref = item.ref;
      } else if (!eligible.length && command !== 'trace' && query) {
        const files = await local('/api/search', { ...opts, limit: 50 });
        const artifacts = files.items.filter(file => file.name.toUpperCase() === query.toUpperCase());
        if (artifacts.length === 1) ref = artifacts[0].id + '/';
        else if (artifacts.length > 1) return { choose: artifacts.map(file => ({ ...file, ref: file.id + '/' })),
          hint: 'Choose an artifact using --ref.' };
      }
      if (!ref) return { choose: eligible.length ? eligible : result.items, hint: 'Choose a declaration using --ref.' };
    }
    if (command === 'trace') {
      item ??= (await local('/api/object', { ...opts, ref, limit: 1 }))?.item;
      if (!item) throw new Error('Choose a declaration from find.');
      const trace = await local('/api/routine', { ...opts, id: item.id, line: item.line });
      if (!trace) throw new Error('No executable procedure or function matches that declaration.');
      return trace;
    }
    return local('/api/object-impact', { ...opts, ref, direction, depth: values.depth ?? (command === 'impact' ? 3 : 1) });
  }
  throw new Error(usage);
}

main().then(value => { if (value !== undefined) console.log(JSON.stringify(value, null, 2)); })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
