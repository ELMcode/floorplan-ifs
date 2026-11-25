import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../skills/floorplan/scripts/lib/ifs/server.mjs';

async function launch(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'floorplan-ifs-http-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'Work.client');
  await writeFile(file, 'client Work;\ncomponent DEMO;\nlayer Core;\n-- <script>demo</script>\n');
  const app = createWorkbench([{ label: 'demo', core: dir }]);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  await app.refresh();
  const state = await fetch(origin + '/api/state').then(r => r.json());
  return { app, state, origin, file };
}

test('IFS HTTP serves a bounded map, evidence, and safe local routes', async t => {
  const { origin, state, file } = await launch(t);
  const query = '?release=0&generation=' + state.generation + '&id=0';
  const html = await fetch(origin + '/map' + query).then(r => r.text());
  assert.match(html, /Floorplan for IFS Cloud/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /data-ifs-detail/);
  assert.equal((await fetch(origin + '/api/artifact' + query).then(r => r.json())).file.name, 'Work');
  const source = await fetch(origin + '/api/source' + query + '&line=4').then(r => r.json());
  assert.equal(source.lines[3], '-- <script>demo</script>');
  assert.ok(source.editor.startsWith('vscode://file/'));
  await writeFile(file, 'client Changed;\n');
  assert.equal((await fetch(origin + '/api/source' + query)).status, 409);
  assert.equal((await fetch(origin + '/api/source?release=0&id=0&generation=0')).status, 409);
  assert.equal((await fetch(origin + '/api/source?file=../../.env')).status, 404);
});

test('IFS HTTP rejects off-origin requests and authenticates reindex', async t => {
  const { origin, state, app } = await launch(t);
  assert.equal((await fetch(origin + '/api/state', { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal((await fetch(origin + '/api/state', { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  const status = await new Promise((resolve, reject) => {
    http.get(origin + '/api/state', { headers: { Host: 'example.com' } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 403);
  assert.equal((await fetch(origin + '/api/refresh', { method: 'POST' })).status, 403);
  assert.equal((await fetch(origin + '/api/refresh', { method: 'POST', headers: { 'x-ifs-token': state.token } })).status, 202);
  await app.refresh();
  assert.equal((await fetch(origin + '/api/state').then(r => r.json())).generation, state.generation + 1);
});
