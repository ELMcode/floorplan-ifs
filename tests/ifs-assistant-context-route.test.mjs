import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';

test('the Workbench provides context for a release and an exact object without an inference API', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'ifs-context-route-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const core = path.join(folder, 'core'), cust = path.join(folder, 'cust');
  await Promise.all([mkdir(core), mkdir(cust)]);
  await writeFile(path.join(core, 'Sample.plsql'), 'layer Core;\nPROCEDURE Describe_ IS BEGIN NULL; END;\n-- NOT_A_CONTEXT_EXCERPT');
  await writeFile(path.join(cust, 'Sample-Cust.plsql'), 'layer Cust;\n@Overtake\nPROCEDURE Describe_ IS BEGIN NULL; END;');
  const { server, refresh } = createWorkbench([{ label: 'Reference release', core, cust }], {
    discoverStudio: async () => ({}), discoverDesktopStudio: async () => null
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await refresh();
  const origin = 'http://127.0.0.1:' + server.address().port;
  const state = await fetch(origin + '/api/state').then(r => r.json());
  assert.equal('aiProvider' in state, false);
  const endpoint = (route, params) => origin + route + '?' + new URLSearchParams({ release: 0, generation: state.generation, ...params });
  const response = await fetch(endpoint('/api/assistant-context', {}));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const context = await response.json();
  assert.deepEqual(context.roots.map(r => [r.layer, r.path]).sort(), [['Core', await realpath(core)], ['Cust', await realpath(cust)]]);
  assert.deepEqual(context.anchors, []);
  const { items } = await fetch(endpoint('/api/symbols', { q: 'Describe_' })).then(r => r.json());
  const object = items.find(item => item.name === 'Describe_' && item.layer === 'Core');
  const selected = await fetch(endpoint('/api/assistant-context', { ref: object.ref }));
  assert.equal(selected.status, 200);
  const payload = await selected.json();
  assert.ok(payload.anchors.some(item => item.path === 'Sample.plsql' && item.line === object.line));
  assert.doesNotMatch(JSON.stringify(payload), /NOT_A_CONTEXT_EXCERPT/);
  const brief = await fetch(endpoint('/api/assistant-context', { ref: object.ref, brief: '1' }));
  assert.equal(brief.status, 200);
  const summary = await brief.json();
  assert.deepEqual(summary.anchors, payload.anchors);
  assert.deepEqual(summary.coverage.byDirection, { incoming: 1, outgoing: 0 });
  assert.equal((await fetch(endpoint('/api/assistant-context', { brief: '1', offset: 0 }))).status, 400);
  assert.equal((await fetch(endpoint('/api/assistant-context', { brief: 'true' }))).status, 400);
  assert.equal((await fetch(endpoint('/api/assistant-context', { generation: state.generation - 1 }))).status, 409);
  assert.equal((await fetch(endpoint('/api/assistant-context', { file: '../forged' }))).status, 400);
  assert.equal((await fetch(endpoint('/api/assistant-context', {}) + '&release=0')).status, 400);
  for (const route of ['/api/ai-providers', '/api/investigation', '/api/artifact-evidence']) {
    assert.equal((await fetch(endpoint(route, { id: object.id }))).status, 404);
  }
  assert.equal((await fetch(endpoint('/api/ask', { id: object.id }), { method: 'POST' })).status, 405);
});
