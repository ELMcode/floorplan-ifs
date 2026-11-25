import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';
import { loadReleases } from '../ifs/lib/config.mjs';

async function launch(t, studio, workbenchOptions, label = 'demo') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'floorplan-ifs-http-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'Work.client');
  await writeFile(file, 'client Work;\ncomponent DEMO;\nlayer Core;\n-- <script>demo</script>\n');
  const app = createWorkbench([{ label, core: dir, studio }], workbenchOptions);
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

test('IFS engine diagnostics validate the indexed copy and return only mapped sources', async t => {
  let call;
  const engine = { java: 'java', jar: 'tool.jar', expectedTarget: '25R2-GA' };
  const validateStudio = async options => {
    call = options;
    return { target: engine.expectedTarget, version: '1.0', diagnostics: [
      { path: options.entry, line: 3, severity: 'error', message: 'Example diagnostic' },
      { path: 'another/Secret.client', line: 1, severity: 'error', message: 'Outside the supplied snapshot' },
    ] };
  };
  const { origin, state, file } = await launch(t, engine, { validateStudio, discoverStudio: async () => ({
    status: { status: 'ready', target: engine.expectedTarget, source: 'configured', catalog: 'listed' }, engine,
  }) });
  const route = origin + '/api/studio?release=0&id=0&generation=' + state.generation;
  const before = await readFile(file, 'utf8');
  const post = { method: 'POST', headers: { 'x-ifs-token': state.token } };
  assert.equal(state.releases[0].studio, '25R2-GA');
  assert.equal((await fetch(route, { method: 'POST' })).status, 403);
  const data = await (await fetch(route, post)).json();
  assert.equal(call.expectedTarget, '25R2-GA');
  assert.deepEqual(call.documents, [{ path: 'Work.client', text: before }]);
  assert.deepEqual(data.diagnostics.map(d => [d.id, d.line, d.severity]), [[0, 3, 'error']]);
  assert.equal(data.truncated, true);
  assert.equal(await readFile(file, 'utf8'), before);
  await writeFile(file, 'client Changed;\n');
  assert.equal((await fetch(route, post)).status, 409);
});

test('a dated release can export a local Studio copy without a standalone generator', async t => {
  const { origin, state, file } = await launch(t, undefined, { discoverStudio: async () => ({
    status: { status: 'missing-engine', target: '23R2-GA' },
  }) }, '23.2.7');
  const query = '?release=0&id=0&generation=' + state.generation;
  const artifact = await fetch(origin + '/api/artifact' + query).then(r => r.json());
  assert.equal(artifact.studio, undefined);
  assert.equal(artifact.studioReviewTarget, '23R2-GA');
  const route = origin + '/api/studio/review' + query;
  const post = { method: 'POST', headers: { 'x-ifs-token': state.token } };
  assert.equal((await fetch(route, { method: 'POST' })).status, 403);
  const download = await fetch(route, post);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/zip');
  assert.equal(download.headers.get('x-ifs-context-limited'), '0');
  assert.match(download.headers.get('content-disposition'), /23R2-GA\.zip/);
  assert.equal(Buffer.from(await download.arrayBuffer()).readUInt32LE(0), 0x04034b50);
  await writeFile(file, 'client Changed;\n');
  assert.equal((await fetch(route, post)).status, 409);
});

test('release configuration rejects a different IFS engine release', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'floorplan-ifs-engine-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const write = target => writeFile(file, JSON.stringify({ releases: [{ label: '25.2.6', core: 'source',
    studio: { target, java: 'java.exe', jar: 'tool.jar' },
  }] }));
  await write('26R1-EA');
  await assert.rejects(loadReleases(file), /target matching the release/);
  await write('25R2-GA');
  const [release] = await loadReleases(file);
  assert.equal(release.studio.expectedTarget, '25R2-GA');
  assert.equal(release.studio.jar, path.join(dir, 'tool.jar'));
});

test('an explicit IFS target can enable automatic engine detection for a custom release label', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'floorplan-ifs-engine-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  await writeFile(file, JSON.stringify({ releases: [{ label: 'Delivery B', core: 'source', studio: { target: '25R2-SU7' } }] }));
  const [release] = await loadReleases(file);
  assert.deepEqual(release.studio, { expectedTarget: '25R2-SU7' });
});

test('refreshes installed engine status with authorization and without rebuilding the index', async t => {
  let installed = false;
  const statusFor = () => ({ status: installed ? 'ready' : 'missing-engine', target: '25R2-GA',
    source: 'development-kit', catalog: 'listed' });
  const discoverStudio = async () => installed ? { status: statusFor(), engine: {
    expectedTarget: '25R2-GA', java: 'private-java.exe', jar: 'private-kit.jar',
  } } : { status: statusFor() };
  const { origin, state } = await launch(t, undefined, { discoverStudio });
  const route = origin + '/api/studio/refresh';
  const post = { method: 'POST', headers: { 'x-ifs-token': state.token } };
  assert.deepEqual(state.releases[0].studioEngine, statusFor());
  assert.equal((await fetch(route, { method: 'POST' })).status, 403);
  installed = true;
  const result = await (await fetch(route, post)).json();
  assert.equal(result.releases[0].studio, '25R2-GA');
  assert.deepEqual(result.releases[0].studioEngine, statusFor());
  assert.doesNotMatch(JSON.stringify(result), /private/);
  const after = await fetch(origin + '/api/state').then(response => response.json());
  assert.equal(after.generation, state.generation);
  assert.equal(after.releases[0].studio, '25R2-GA');
  const artifact = await fetch(origin + '/api/artifact?release=0&id=0&generation=' + state.generation).then(response => response.json());
  assert.deepEqual(artifact.studioEngine, statusFor());
});
