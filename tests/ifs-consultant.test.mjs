import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createWorkbench } from '../ifs/lib/server.mjs';

const exec = promisify(execFile);

async function app(t, cacheDir) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-consultant-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const fixture = [
    ['old','demo/Order.plsql','layer Core;\nPROCEDURE Post(id_ IN NUMBER) IS\nBEGIN\n IF id_ = 1 THEN\n  RETURN;\n END IF;\n UPDATE orders_tab SET id = id_;\nEND;'],
    ['new','demo/Order.plsql','layer Core;\nPROCEDURE Post(id_ IN VARCHAR2) IS\nBEGIN\n IF id_ = 1 THEN\n  RETURN;\n END IF;\n UPDATE orders_tab SET id = id_;\nEND;'],
    ['oldCust','demo/Order-Cust.plsql','layer Cust;\n@Override\nPROCEDURE Post(id_ IN NUMBER) IS\nBEGIN\n super(id_);\nEND;'],
    ['newCust','demo/Order-Cust.plsql','layer Cust;\n@Override\nPROCEDURE Post(id_ IN VARCHAR2) IS\nBEGIN\n super(id_);\nEND;'],
  ];
  for (const [folder, file, source] of fixture) {
    const full = path.join(root,folder,file);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, source);
  }
  const config = [
    { label: '25.2.5', core: path.join(root, 'old'), cust: path.join(root, 'oldCust') },
    { label: '25.2.6', core: path.join(root, 'new'), cust: path.join(root, 'newCust') },
  ];
  async function launch() {
    const current = createWorkbench(config, { cacheDir: cacheDir && path.join(root, 'cache') });
    const listening = once(current.server, 'listening');
    current.server.listen(0, '127.0.0.1');
    await listening;
    t.after(() => { current.server.close(); current.server.closeAllConnections(); });
    const port = current.server.address().port;
    const call = (route, options) => fetch('http://127.0.0.1:' + port + route, options);
    await current.refresh();
    const state = await call('/api/state').then(r => r.json());
    return { ...current, port, call, state };
  }
  return { root, launch };
}

test('consultant HTTP joins objects, source trace scenarios, and graph export', async t => {
  const setup = await app(t);
  const { call, state, port } = await setup.launch();
  const params = 'release=1&generation=' + state.generation;
  const objects = await call('/api/symbols?' + params + '&q=ORDER_API.Post').then(r => r.json());
  const core = objects.items.find(record => record.layer === 'Core');
  const cust = objects.items.find(record => record.layer === 'Cust');
  assert.ok(core && cust);
  const behavior = await call('/api/routine?' + params + '&id=' + core.id + '&line=' + core.line).then(r => r.json());
  const branch = behavior.rows.find(r => r.kind === 'branch');
  assert.ok(branch);
  assert.equal(behavior.rows.find(r => r.kind === 'write').reachable, false);
  const alternative = new URLSearchParams({ select: JSON.stringify({ [branch.id]: 1 }) });
  const alternate = await call('/api/routine?' + params + '&id=' + core.id + '&line=' + core.line + '&' + alternative).then(r => r.json());
  assert.equal(alternate.rows.find(r => r.kind === 'write').reachable, true);
  const custom = await call('/api/routine?' + params + '&id=' + cust.id + '&line=' + cust.line).then(r => r.json());
  const callStep = custom.rows.find(r => r.kind === 'call');
  assert.ok(callStep.targets.some(r => r.id === core.id));
  const map = await call('/map?' + params + '&ref=' + encodeURIComponent(cust.ref) + '&export=1');
  assert.equal(map.status, 200);
  assert.match(map.headers.get('Content-Disposition'), /attachment/);
  const html = await map.text();
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /data-ifs-detail/);
  const cli = await exec(process.execPath, [fileURLToPath(new URL('../ifs/query.mjs', import.meta.url)),
    '--port', String(port), 'find', 'ORDER_API.Post']);
  assert.ok(JSON.parse(cli.stdout).objects.items.length >= 2);
});

test('replay waits for valid authority and links to the actual edits', async t => {
  const setup = await app(t);
  const { call, state } = await setup.launch();
  assert.equal((await call('/api/replay', { method: 'POST' })).status, 403);
  assert.equal((await call('/api/replay', { method: 'POST', headers: { 'x-ifs-token': state.token } })).status, 202);
  const start = Date.now();
  let status;
  do {
    if (Date.now() - start > 4000) throw new Error('Replay did not complete.');
    status = await call('/api/state').then(r => r.json());
    if (!status.replay.ready) await new Promise(resolve => setTimeout(resolve, 30));
  } while (!status.replay.ready);
  const data = await call('/api/replay').then(r => r.json());
  assert.equal(data.changedCustWithAlarm, 1);
  assert.equal(data.update, 'Service Update');
  assert.equal(data.items[0].status, 'addressed');
});

test('IFS design plan produces a bounded, offline graph under a local token', async t => {
  const setup = await app(t);
  const { call, state } = await setup.launch();
  const payload = { title: 'Custom workflow', steps: [{ name: 'Order handler', component: 'DEMO', kind: 'plsql' }] };
  const headers = { 'x-ifs-token': state.token, 'content-type': 'application/json' };
  assert.equal((await call('/api/blueprint', { method: 'POST', body: JSON.stringify(payload) })).status, 403);
  const plan = await call('/api/blueprint', { method: 'POST', headers, body: JSON.stringify(payload) }).then(r => r.json());
  assert.equal(plan.issues.length, 1);
  const graph = await call(plan.url).then(r => r.text());
  assert.match(graph, /Custom workflow/);
  assert.match(graph, /connect-src 'none'/);
});

test('app can restore saved graph and checks fresh evidence before reusing it', async t => {
  const setup = await app(t, true);
  await setup.launch();
  const current = await setup.launch();
  assert.equal(current.state.snapshot, 'current');
  const check = await current.call('/api/snapshot-status').then(r => r.json());
  assert.equal(check.fresh, true);
  await fs.appendFile(path.join(setup.root, 'new', 'demo', 'Order.plsql'), '\n-- Test rescan');
  const refreshed = await setup.launch();
  assert.equal(refreshed.state.snapshot, 'current');
  assert.equal((await refreshed.call('/api/snapshot-status').then(r => r.json())).fresh, true);
});

test('consultant notes and reversible dismissals stay outside the index', async t => {
  const setup = await app(t, true);
  const { call, state } = await setup.launch();
  const params = 'release=1&generation=' + state.generation;
  const search = await call('/api/search?' + params + '&q=Order.plsql').then(r => r.json());
  const f = search.items.find(item => item.layer === 'Core');
  const detailRoute = '/api/artifact?' + params + '&id=' + f.id;
  const reviewRoute = '/api/review?' + params + '&id=' + f.id;
  const before = await call(detailRoute).then(r => r.json());
  const finding = before.issues.items[0];
  assert.ok(finding);
  const send = body => call(reviewRoute, { method:'POST', headers: { 'x-ifs-token': state.token, 'content-type': 'application/json' },
    body: JSON.stringify(body) });
  assert.equal((await send({ note: 'Checked locally' })).status, 200);
  assert.equal((await send({ note: '', finding })).status, 200);
  const dismissed = await call(detailRoute).then(r => r.json());
  assert.equal(dismissed.reviewNote, 'Checked locally');
  assert.equal(dismissed.issues.items[0].dismissed, true);
  assert.equal((await send({ note: null, finding })).status, 200);
  const restored = await call(detailRoute).then(r => r.json());
  assert.equal(restored.issues.items[0].dismissed, undefined);
});
