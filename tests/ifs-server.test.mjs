import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';
import { loadReleases } from '../ifs/lib/config.mjs';
import { createStudioHandoff } from '../ifs/lib/studio-handoff.mjs';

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

test('the reveal action opens only the configured cache and requires the session token', async t => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'ifs-reveal-cache-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const opened = [];
  const { state, origin } = await launch(t, undefined, { cacheDir, revealCache: folder => opened.push(folder) });
  assert.equal(state.hasCache, true);
  assert.equal((await fetch(origin + '/api/reveal-cache', { method: 'POST' })).status, 403);
  assert.equal((await fetch(origin + '/api/reveal-cache?folder=another-folder', {
    method: 'POST', headers: { 'x-ifs-token': state.token },
  })).status, 202);
  assert.deepEqual(opened, [await realpath(cacheDir)]);
});

test('cancelling an index discards the partial scan and permits a fresh scan', async t => {
  let discovery = Promise.resolve({});
  const { app, state, origin } = await launch(t, undefined, { discoverStudio: () => discovery });
  let resumeDiscovery;
  discovery = new Promise(resolve => { resumeDiscovery = resolve; });
  const scanning = app.refresh();
  const auth = { method: 'POST', headers: { 'x-ifs-token': state.token } };
  assert.equal((await fetch(origin + '/api/cancel-scan', { method: 'POST' })).status, 403);
  assert.equal((await fetch(origin + '/api/cancel-scan', auth)).status, 202);
  resumeDiscovery({});
  await scanning;
  const stopped = await fetch(origin + '/api/state').then(res => res.json());
  assert.equal(stopped.snapshot, 'cancelled');
  assert.equal(stopped.canCancel, false);
  assert.equal(stopped.releases.length, 0);
  assert.equal((await fetch(origin + '/api/cancel-scan', auth)).status, 409);
  await app.refresh();
  const ready = await fetch(origin + '/api/state').then(res => res.json());
  assert.equal(ready.releases[0].stats.files, 1);
  assert.ok(ready.generation > stopped.generation);
});

test('IFS HTTP serves a bounded map, evidence, and safe local routes', async t => {
  const { origin, state, file } = await launch(t);
  const query = '?release=0&generation=' + state.generation + '&id=0';
  const html = await fetch(origin + '/map' + query).then(r => r.text());
  assert.match(html, /Floorplan for IFS Cloud/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /data-ifs-detail/);
  const canvas = '?release=0&component=DEMO&level=files&mode=continuous&generation=' + state.generation;
  const shell = await fetch(origin + '/map' + canvas);
  assert.match(shell.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(await shell.text(), /continuous-map\.js/);
  const data = await fetch(origin + '/api/component-file-graph' + canvas).then(r => r.json());
  assert.deepEqual([data.generation, data.scope.total, data.files.length], [state.generation, 1, 1]);
  assert.equal((await fetch(origin + '/api/component-file-graph' + canvas + '&generation=0')).status, 409);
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

test('stages an authenticated current review and launches only a separate source-free Studio guide', async t => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'floorplan-studio-open-test-')));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const executable = path.join(scratch, 'test-studio.exe');
  const pe = Buffer.alloc(68);
  pe.writeUInt16LE(0x5a4d);
  pe.writeUInt32LE(64, 60);
  pe.writeUInt32LE(0x00004550, 64);
  await writeFile(executable, pe);
  const launcher = { file: executable, digest: createHash('sha256').update(pe).digest('hex') };
  const calls = [];
  let runningGuide;
  let driveResult = { text: 'Fixed\r\n' };
  const openStudioReview = createStudioHandoff({
    execProcess(file, args, options, callback) {
      assert.equal(path.basename(file).toLowerCase(), 'powershell.exe');
      assert.equal(options.env.FLOORPLAN_REVIEW_DRIVE, path.parse(scratch).root);
      assert.ok(options.timeout >= 15000);
      queueMicrotask(() => callback(driveResult.error, driveResult.text));
    },
    spawnProcess(file, args, options) {
      calls.push({ file, args, options });
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      runningGuide = child;
      return child;
    },
  });
  const directory = path.join(scratch, 'exports');
  const { origin, state, file } = await launch(t, undefined, {
    discoverDesktopStudio: async () => ({ name: 'IFS Developer Studio', edition: 18, launcher }),
    openStudioReview, studioReviewDir: directory,
  }, '23.2.7');
  const query = '?release=0&id=0&generation=' + state.generation;
  const url = origin + '/api/studio/open' + query;
  const post = { method: 'POST', headers: { 'x-ifs-token': state.token } };
  assert.equal(state.releases[0].studioDesktop.launchAvailable, true);
  assert.doesNotMatch(JSON.stringify(state.releases[0]), /test-studio\.exe/);
  assert.equal((await fetch(url, { method: 'POST' })).status, 403);
  assert.equal((await fetch(url, { ...post, headers: { ...post.headers, Origin: 'https://example.com' } })).status, 403);
  assert.equal((await fetch(origin + '/api/studio/open?release=0&id=0&generation=0', post)).status, 409);
  assert.equal(calls.length, 0);
  if (process.platform === 'win32') {
    driveResult = { error: { killed: true, code: null } };
    const timedOut = await fetch(url, post);
    assert.equal(timedOut.status, 503);
    assert.equal((await timedOut.json()).code, 'STUDIO_REVIEW_DRIVE_TIMEOUT');
    driveResult = { text: 'Network\r\n' };
    const nonLocal = await fetch(url, post);
    assert.equal(nonLocal.status, 409);
    assert.equal((await nonLocal.json()).code, 'STUDIO_REVIEW_LOCATION');
    await assert.rejects(readdir(directory), { code: 'ENOENT' });
    driveResult = { text: 'Fixed\r\n' };
  }
  const responses = await Promise.all([fetch(url, post), fetch(url, post)]);
  const [first, second] = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(responses.map(response => response.status), [200, 200], JSON.stringify([first, second]));
  assert.deepEqual(first, second);
  assert.equal(first.target, '23R2-GA');
  assert.equal(first.entry, 'workspace/Work.client');
  assert.equal(first.folder.startsWith(directory + path.sep), true);
  assert.equal(first.files, 1);
  assert.equal(first.launchStatus, 'opened');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, executable);
  assert.equal(calls[0].options.shell, false);
  const passed = JSON.stringify(calls[0]);
  assert.equal(passed.includes('Work.client'), false);
  assert.equal(passed.includes(path.basename(first.folder)), false);
  const guide = await readFile(calls[0].args.at(-1), 'utf8');
  assert.match(guide, /Return to Floorplan/);
  assert.doesNotMatch(guide, /23R2|Work\.client|<script>/);
  assert.equal(await readFile(path.join(first.folder, first.entry), 'utf8'), await readFile(file, 'utf8'));
  assert.match(await readFile(path.join(first.folder, 'README.txt'), 'utf8'), /This folder contains the local review copy/);
  assert.equal((await readdir(directory)).filter(name => name.startsWith('review-')).length, 1);
  const later = await fetch(url, post).then(response => response.json());
  assert.notEqual(later.folder, first.folder);
  assert.equal(later.launchStatus, 'already-open');
  assert.equal(calls.length, 1);

  runningGuide.emit('exit', 0);
  const project = await fetch(url + '&offlineProject=1', post).then(response => response.json());
  assert.equal(project.launchStatus, 'project-opened');
  assert.deepEqual(calls[1].args.slice(-3), ['--open', project.folder, path.join(project.folder, project.entry)]);
  assert.match(await readFile(path.join(project.folder, 'nbproject/project.xml'), 'utf8'), /ifs\.dev\.nb\.project\.basic/);
  runningGuide.emit('exit', 0);
  await writeFile(executable, Buffer.concat([pe, Buffer.from('changed')]));
  const changedLauncher = await fetch(url, post).then(response => response.json());
  assert.equal(changedLauncher.launchStatus, 'not-opened');
  assert.equal(await readFile(path.join(changedLauncher.folder, first.entry), 'utf8'), await readFile(file, 'utf8'));
  assert.equal(calls.length, 2);

  await writeFile(file, 'client Changed;\n');
  assert.equal((await fetch(url, post)).status, 409);
});

test('does not stage a Studio review when a supported launcher is unavailable', async t => {
  const { origin, state } = await launch(t, undefined, { discoverDesktopStudio: async () => null,
    openStudioReview: async () => assert.fail('No desktop handoff should be invoked') }, '23.2.7');
  const response = await fetch(origin + '/api/studio/open?release=0&id=0&generation=' + state.generation,
    { method: 'POST', headers: { 'x-ifs-token': state.token } });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'STUDIO_DESKTOP_UNAVAILABLE');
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

test('a session build choice reaches validation and rejects stale, foreign and unauthorized choices', async t => {
  const target = '25R2-GA';
  const copies = ['1', '2'].map((build, i) => ({ target, build, location: 'Workspace archive', source: 'configured',
    jar: 'private-build-' + build, id: String(i).repeat(24) }));
  const foreign = { ...copies[0], id: 'b'.repeat(24), target: '23R2-GA' };
  const discoverStudio = async () => ({ inventory: { copies: [...copies, foreign], java: 'private-java', verifier: {},
    offers: [], evidence: { basis: 'Release label', value: '25.2.7', targets: [target] }, hasCatalog: false,
    preferred: copies[1], fallback: target, source: 'configured' } });
  let used;
  const validateStudio = async engine => { used = engine.jar; return { target, diagnostics: [] }; };
  const { origin, state } = await launch(t, undefined, { discoverStudio, validateStudio }, '25.2.7');
  const choose = (id, generation = state.generation, token = state.token) => fetch(origin + '/api/studio/select?' +
    new URLSearchParams({ build: id, release: 0, generation }), { method: 'POST', headers: { 'x-ifs-token': token } });
  assert.equal((await choose(copies[0].id, state.generation, '')).status, 403);
  assert.equal((await choose(copies[0].id, state.generation - 1)).status, 409);
  assert.equal((await choose(foreign.id)).status, 400);
  const result = await (await choose(copies[0].id)).json();
  assert.equal(result.studioEngine.build, '1');
  assert.doesNotMatch(JSON.stringify(result), /private/);
  const diagnostics = await fetch(origin + '/api/studio?release=0&id=0&generation=' + state.generation,
    { method: 'POST', headers: { 'x-ifs-token': state.token } });
  assert.equal(diagnostics.status, 200);
  assert.equal((await diagnostics.json()).build, '1');
  assert.equal(used, copies[0].jar);
  assert.equal((await (await choose('auto')).json()).studioEngine.build, '2');
});
