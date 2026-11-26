import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';
import { loadReleases } from '../ifs/lib/config.mjs';

async function start(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function workspace(t, localOnly = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'ifs-ask-providers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'core', 'demo'), { recursive: true });
  await writeFile(path.join(root, 'core', 'demo', 'Example.plsql'), 'PROCEDURE Check_ IS BEGIN NULL; END;\n-- unpublished source marker');
  const config = path.join(root, 'workspace.json');
  await writeFile(config, JSON.stringify({ releases: [{ label: 'Demo', core: 'core' }], aiLocalOnly: localOnly }));
  let discoveries = 0;
  const app = createWorkbench(await loadReleases(config), {
    discoverStudio: async () => ({}), discoverDesktopStudio: async () => null,
    discoverAskClis: async () => { discoveries++; return { codex: true, claude: false, codexGlobalInstructions: true }; },
  });
  const base = await start(app.server, t);
  await app.refresh();
  const state = () => fetch(base + '/api/state').then(r => r.json());
  const info = await state();
  const post = (route, data, token = info.token) => fetch(base + route, { method: 'POST', headers: {
    'content-type': 'application/json', 'x-ifs-token': token }, body: JSON.stringify(data) });
  return { root, base, info, state, post, discoveries: () => discoveries,
    configure: data => post('/api/ai-provider', data),
    ask: revision => post('/api/ask?release=0&id=0&generation=' + info.generation,
      { question: 'Explain this artifact.', providerRevision: revision }) };
}

test('custom Ask pins the destination, sends bounded facts and keeps credentials out of state and exports', async t => {
  const calls = [], key = 'fixture-session-credential';
  const dest = await start(createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString() });
    res.end(JSON.stringify(req.url.endsWith('/models') ? { data: [{ id: 'demo' }] } :
      { choices: [{ message: { content: 'Example [E1].' } }] }));
  }), t);
  const app = await workspace(t);
  const settings = { kind: 'custom', baseUrl: dest + '/team/v1', apiKey: key, model: 'demo', revision: 0 };
  assert.equal(app.discoveries(), 0);
  assert.equal((await app.post('/api/ai-provider', { ...settings, action: 'list' }, '')).status, 403);
  assert.deepEqual((await (await app.configure({ ...settings, action: 'list' })).json()).models, ['demo']);
  const selected = await (await app.configure({ ...settings, action: 'connect' })).json();
  assert.deepEqual(selected.aiProvider, { kind: 'custom', model: 'demo', baseUrl: dest + '/team/v1' });
  assert.ok(!JSON.stringify(await app.state()).includes(key));
  assert.equal((await app.ask(undefined)).status, 409);
  assert.equal((await app.ask(0)).status, 409);
  assert.equal(calls.length, 1);
  const answer = await (await app.ask(selected.aiRevision)).json();
  assert.equal(answer.responseKind, 'model');
  assert.deepEqual(answer.citations.cited, ['E1']);
  assert.deepEqual(calls.map(c => c.path), ['/team/v1/models', '/team/v1/chat/completions']);
  assert.ok(calls.every(c => c.auth === 'Bearer ' + key && !c.body.includes(key) &&
    !c.body.includes(app.root) && !c.body.includes('unpublished source marker')));
  const map = await fetch(app.base + '/map?release=0&export=1').then(r => r.text());
  assert.match(map, /<!doctype/i);
  assert.ok(!map.includes(dest) && !map.includes(key));
  assert.equal((await app.configure({ action: 'disconnect', revision: 0 })).status, 409);
  const off = await (await app.configure({ action: 'disconnect', revision: selected.aiRevision })).json();
  assert.equal(off.aiProvider, null);
  assert.equal((await app.ask(selected.aiRevision)).status, 409);
});

test('local-only workspace policy is enforced before provider discovery or outbound requests', async t => {
  const app = await workspace(t, true);
  assert.equal(app.info.aiLocalOnly, true);
  assert.deepEqual(await fetch(app.base + '/api/ai-providers', { headers: { 'x-ifs-token': app.info.token } }).then(r => r.json()),
    { codex: false, claude: false });
  for (const kind of ['custom', 'codex', 'claude']) {
    assert.equal((await app.configure({ kind, action: 'connect', model: 'demo', baseUrl: 'http://127.0.0.1:1/v1', revision: 0 })).status, 403);
  }
  assert.equal(app.discoveries(), 0);
});

test('disconnecting while a custom provider is answering cancels the request and discards the reply', async t => {
  let onReceive, onDisconnect;
  const received = new Promise(resolve => { onReceive = resolve; });
  const disconnected = new Promise(resolve => { onDisconnect = resolve; });
  const provider = createServer((req, res) => {
    req.resume();
    res.on('close', onDisconnect);
    onReceive();
  });
  const baseUrl = await start(provider, t);
  const app = await workspace(t);
  const selected = await (await app.configure({ action: 'connect', kind: 'custom', revision: 0, baseUrl, model: 'demo' })).json();
  const answer = app.ask(selected.aiRevision);
  await received;
  assert.equal((await app.configure({ action: 'disconnect', revision: selected.aiRevision })).status, 200);
  assert.equal((await answer).status, 409);
  await disconnected;
  assert.equal((await app.state()).aiProvider, null);
});

test('Codex needs an explicit choice when global instructions are present', async t => {
  const app = await workspace(t);
  const settings = { action: 'connect', revision: 0, kind: 'codex' };
  assert.equal((await app.configure(settings)).status, 409);
  assert.equal((await app.state()).aiProvider, null);
  assert.equal((await app.configure({ ...settings, allowGlobalInstructions: true })).status, 200);
  assert.deepEqual((await app.state()).aiProvider, { kind: 'codex' });
});
