import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';
import { searchSymbols } from '../ifs/lib/symbols.mjs';

test('a session can review indexed facts, choose an advertised loopback model and disconnect it', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ifs-ask-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'demo'));
  await writeFile(path.join(root, 'demo', 'Sample.plsql'), 'layer Core;\nPROCEDURE Sample IS BEGIN NULL; END Sample;\n-- PRIVATE_SOURCE_MARKER');
  const received = [];
  const model = createServer(async (req, res) => {
    const body = []; for await (const chunk of req) body.push(chunk);
    received.push({ path: req.url, body: Buffer.concat(body).toString() });
    res.end(JSON.stringify(req.url === '/v1/models' ? { data: [{ id: 'Example' }, { id: 'Example' }] } :
      { choices: [{ message: { content: 'Indexed procedure [E1]' } }] }));
  });
  const app = createWorkbench([{ label: 'Demo', core: root }], { discoverStudio: async () => ({}), discoverDesktopStudio: async () => null });
  for (const server of [app.server, model]) {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
  }
  await app.refresh();
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const { token, generation } = await fetch(origin + '/api/state').then(r => r.json());
  const configure = (action, params, auth = token) => fetch(origin + '/api/local-model?' + new URLSearchParams({ action, ...params }),
    { method: 'POST', headers: { 'x-ifs-token': auth } });
  const port = model.address().port, artifact = '?release=0&id=0&generation=' + generation;
  const facts = await fetch(origin + '/api/artifact-evidence' + artifact).then(r => r.json());
  assert.equal(facts.evidence[0].ref, 'E1'); assert.equal(received.length, 0);
  assert.equal((await configure('list', { port }, '')).status, 403);
  assert.equal((await configure('list', { port: app.server.address().port })).status, 400);
  assert.deepEqual((await (await configure('list', { port })).json()).models, ['Example']);
  assert.equal((await configure('connect', { port, model: 'missing' })).status, 409);
  assert.equal((await configure('connect', { port, model: 'Example' })).status, 200);
  const ask = () => fetch(origin + '/api/ask' + artifact, { method: 'POST', headers: {
    'x-ifs-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ question: 'Explain the procedure.' }) });
  assert.match((await (await ask()).json()).answer, /\[E1\]/);
  assert.equal(received.filter(r => r.path === '/v1/chat/completions').length, 1);
  assert.ok(received.every(r => !r.body.includes(root) && !r.body.includes('PRIVATE_SOURCE_MARKER')));
  assert.equal((await configure('disconnect', {})).status, 200);
  assert.equal((await ask()).status, 409);
  assert.equal((await fetch(origin + '/api/state').then(r => r.json())).localAi, false);
});

test('routine browsing pages through executable declarations in component and layer scope', () => {
  const file = { id: 0, component: 'A', path: 'A.plsql', name: 'Example', kind: 'plsql', layer: 'Core', members:
    ['Test', 'Test_More', 'MyTest', 'Later'].map((name, i) => ({ kind: 'procedure', name, line: i + 1 })) };
  const index = { files: [file], ordered: [file], components: new Map([['A', [0]]]) };
  const options = { routines: '1', preview: '1', limit: '2', component: 'A' };
  const first = searchSymbols(index, options);
  assert.equal(first.hasMore, true); assert.equal(first.items.length, 2);
  const second = searchSymbols(index, { ...options, offset: 2 });
  assert.deepEqual(second.items.map(m => m.name), ['MyTest', 'Later']);
  assert.equal(searchSymbols(index, { ...options, layer: 'Cust' }).total, 0);
  const ranked = searchSymbols(index, { ...options, q: 'test', offset: 1 });
  assert.equal(ranked.total, 3); assert.deepEqual(ranked.items.map(m => m.name), ['Test_More', 'MyTest']);
});

test('Ask verifies selected declaration and ticket evidence before sending to the shared session provider', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'ifs-ask-context-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = path.join(root, 'Sample.plsql');
  await writeFile(first, [
    'layer Core;', '-- (+) 251103 Example DEMO-47 private-description', 'PROCEDURE First_ IS',
    'BEGIN', '   NULL;', 'END First_;', 'PROCEDURE Second_ IS', 'BEGIN', '   NULL;', 'END Second_;'
  ].join('\n'));
  await writeFile(path.join(root, 'Other.plsql'), 'layer Core;\n-- (+) 251111 Tester DEMO-47 private-description\n');
  const app = createWorkbench([{ label: 'Demo', core: root }], {
    discoverStudio: async () => ({}), discoverDesktopStudio: async () => null
  });
  const calls = [];
  const model = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    calls.push(Buffer.concat(body).toString());
    res.end(JSON.stringify({ choices: [{ message: { content: 'Selected facts [E1].' } }] }));
  });
  for (const server of [app.server, model]) {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
  }
  await app.refresh();
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const { token, generation } = await fetch(origin + '/api/state').then(r => r.json());
  const query = (route, params) => origin + route + '?' + new URLSearchParams({ generation, release: 0, ...params });
  const headers = { 'content-type': 'application/json', 'x-ifs-token': token };
  const { items: [object] } = await fetch(query('/api/symbols', { q: 'First_', routines: 1 })).then(r => r.json());
  const { hits } = await fetch(query('/api/change-annotations', { layer: 'Core', ticket: 'DEMO-47' })).then(r => r.json());
  assert.equal(hits.length, 2);
  const history = { id: hits[0].id, ticket: 'DEMO-47', locations: hits.map(h => h.id + ':' + h.line).join(',') };
  const symbol = { id: object.id, ref: object.ref, execution: 'effective' };
  const preview = params => fetch(query('/api/artifact-evidence', params)).then(r => r.json());
  const facts = (await preview(history)).evidence;
  assert.deepEqual(facts.map(e => [e.artifact, e.line]), hits.map(h => [h.id, h.line]));
  assert.ok(facts.every(f => f.text.includes('DEMO-47') && f.text.includes('as written')));
  const objectFacts = (await preview(symbol)).evidence;
  assert.match(objectFacts[0].text, /First_.*Effective with Cust/);
  assert.doesNotMatch(JSON.stringify(objectFacts), /Second_/);
  const connected = await fetch(origin + '/api/ai-provider', { method: 'POST', headers,
    body: JSON.stringify({ kind: 'custom', action: 'connect', model: 'mock', revision: 0,
      baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1' }) }).then(r => r.json());
  const ask = (params, providerRevision = connected.aiRevision) => fetch(query('/api/ask', params), {
    method: 'POST', headers, body: JSON.stringify({ question: 'Explain these selected facts.', providerRevision }) });
  assert.equal((await ask({ ...symbol, release: 'missing' })).status, 400);
  assert.equal((await ask({ ...history, ticket: 'DEMO-470' })).status, 409);
  assert.equal((await ask({ ...history, generation: generation + 1 })).status, 409);
  assert.equal((await ask(history, 0)).status, 409);
  assert.equal((await ask({ ...history, locations: Array(13).fill(history.id + ':2').join(',') })).status, 400);
  assert.equal((await ask({ ...symbol, id: hits.find(hit => hit.id !== object.id).id })).status, 404);
  assert.equal(calls.length, 0);
  for (const params of [symbol, history]) {
    const result = await (await ask(params)).json();
    assert.equal(result.responseKind, 'model');
    assert.deepEqual(result.evidence, params === symbol ? objectFacts : facts);
    assert.deepEqual(result.citations.cited, ['E1']);
  }
  assert.equal(calls.length, 2);
  assert.ok(calls.every(body => !body.includes('private-description') && !body.includes(root)));
  await writeFile(first, '-- 251103 Changed DEMO-47');
  assert.equal((await ask(history)).status, 409);
  assert.equal(calls.length, 2);
});
