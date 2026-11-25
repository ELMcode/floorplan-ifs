#!/usr/bin/env node
import http from 'node:http';
import { parseArgs } from 'node:util';

const usage = 'Usage: node ifs/query.mjs --port PORT <find|callers|callees|impact|unit|trace|findings|status|changes|replay> [NAME]\n' +
  'Options: --release INDEX --layer Core|Cust --component NAME --kind TYPE --ref OBJECT --depth N --limit N --offset N\n' +
  'Use --execution effective to follow resolved Cust overrides. Trace accepts --id ID --line LINE or a unique Package_API.Method.\n' +
  'Start the local workbench first.';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  port: { type: 'string' }, release: { type: 'string' }, layer: { type: 'string' }, component: { type: 'string' },
  kind: { type: 'string' }, rule: { type: 'string' }, ref: { type: 'string' }, limit: { type: 'string' },
  offset: { type: 'string' }, depth: { type: 'string' }, id: { type: 'string' }, line: { type: 'string' },
  execution: { type: 'string' }, help: { type: 'boolean', short: 'h' }
} });

const port = Number(values.port);
const [command, ...words] = positionals;
const query = words.join(' ');

function local(route, options = {}) {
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
  if (values.help) { console.log(usage); return; }
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !command) throw new Error(usage);
  const state = await local('/api/state');
  if (!state.releases.length) throw new Error('The local index is still building or was unavailable.');
  const release = values.release ?? state.releases.length - 1;
  const opts = { release, generation: state.generation, q: query, layer: values.layer, component: values.component,
    kind: values.kind, limit: values.limit, offset: values.offset, execution: values.execution };
  if (!state.releases[release]) throw new Error('Choose a release index from the status command.');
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
  if (command === 'trace' && values.id && values.line) return local('/api/routine', { ...opts, id: values.id, line: values.line });
  if (['callers', 'callees', 'impact', 'trace'].includes(command)) {
    const direction = command === 'callees' ? 'outgoing' : 'incoming';
    let ref = values.ref, item;
    if (!ref) {
      const result = await local('/api/symbols', { ...opts, limit: 50 });
      const exact = result.items.filter(m => m.name.toUpperCase() === query.split('.').at(-1).toUpperCase());
      const executable = command === 'trace' ? exact.filter(m => ['procedure','function'].includes(m.kind)) : exact;
      if (executable.length !== 1) return { choose: executable.length ? executable : result.items, hint: 'Choose a declaration using --ref.' };
      item = executable[0];
      ref = item.ref;
    }
    if (command === 'trace') {
      item ??= (await local('/api/object', { ...opts, ref, limit: 1 })).item;
      return local('/api/routine', { ...opts, id: item.id, line: item.line });
    }
    return local('/api/object-impact', { ...opts, ref, direction, depth: values.depth ?? (command === 'impact' ? 3 : 1) });
  }
  throw new Error(usage);
}

main().then(value => { if (value !== undefined) console.log(JSON.stringify(value, null, 2)); })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
