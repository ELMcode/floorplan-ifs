import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';
import { buildInvestigation } from '../ifs/lib/investigate.mjs';
import { findTicket, rememberTicketDirectory } from '../ifs/lib/investigate-ticket.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function workspace(t, localOnly = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'ifs-investigate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    'core/LOGIC/Dispatch.plsql': '-- ticket: TASK-15 copied verbatim\nPROCEDURE Apply_ IS BEGIN NULL; END;',
    'cust/LOGIC/Dispatch-Cust.plsql': '-- ticket: TASK-15 copied verbatim\n-- ticket: TASK-15 private-annotation-body\n' +
      "PROCEDURE Apply_ IS BEGIN Verify_API.RemotePolicy(); note_ := 'private-implementation-value'; END;",
    'core/AUDIT/Verify.plsql': 'PROCEDURE RemotePolicy IS BEGIN NULL; END;',
    'cust/LOGIC/New-Cust.plsql': '-- ticket: TASK-15 private-new-file-marker\nPROCEDURE Other_ IS BEGIN NULL; END;',
  };
  for (const [name, source] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), source);
  }
  const app = createWorkbench([{ label: 'Fixture', core: path.join(root,'core'), cust: path.join(root,'cust') }],
    { aiLocalOnly: localOnly, discoverStudio: async () => ({}), discoverDesktopStudio: async () => null });
  const base = await listen(t, app.server);
  await app.refresh();
  const state = await fetch(base + '/api/state').then(r => r.json());
  const query = '?release=0&generation=' + state.generation;
  const headers = { 'content-type': 'application/json', 'x-ifs-token': state.token };
  const post = (route, body, custom = headers) => fetch(base + route, { method: 'POST', headers: custom, body: JSON.stringify(body) });
  return { app, base, query, headers, post };
}

test('ticket investigation verifies Core/Cust origins without selected locations and finds symbols across components', async t => {
  const { base, query, headers, post } = await workspace(t);
  const ticket = '&ticket=TASK-15&component=LOGIC&layer=Cust';
  const preview = await fetch(base + '/api/investigation' + query + ticket + '&q=RemotePolicy').then(r => r.json());
  assert.equal(preview.scope.kind, 'ticket');
  assert.equal(preview.metadataOnly, false);
  assert.equal(preview.coverage.ticketFiles, 2);
  const matches = preview.evidence.filter(e => e.kind === 'ticket');
  assert.deepEqual(matches.map(e => e.line).sort(), [1, 2]);
  assert.match(matches.map(e => e.text).join(' '), /cust-difference.*private-annotation-body/);
  assert.ok(preview.evidence.some(e => e.kind === 'declaration' && e.component === 'AUDIT' && e.text.includes('RemotePolicy')));
  assert.ok(preview.evidence.some(e => e.kind === 'comparison' && e.layer === 'Cust'));
  assert.ok(preview.evidence.every(e => e.ref && e.path && !path.isAbsolute(e.path)));
  const handoff = await fetch(base + '/api/investigation' + query + ticket + '&handoff=1', { headers }).then(r => r.json());
  assert.equal(handoff.metadataOnly, true);
  assert.doesNotMatch(JSON.stringify(handoff), /private-|copied verbatim/);
  assert.equal((await fetch(base + '/api/investigation' + query + '&handoff=1')).status, 403);
  const result = await post('/api/investigate' + query, { question: 'Where is RemotePolicy?' }).then(r => r.json());
  assert.equal(result.responseKind, 'index-fallback');
  assert.equal(result.scope.kind, 'release');
  assert.ok(result.citations.cited.length);
  const verify = preview.evidence.find(e => e.kind === 'declaration' && e.component === 'AUDIT');
  const object = await fetch(base + '/api/investigation' + query + '&id=' + verify.artifact +
    '&ref=' + encodeURIComponent(verify.artifact + '/1:procedure:REMOTEPOLICY') + '&execution=effective').then(r => r.json());
  assert.equal(object.scope.kind, 'object');
  assert.ok(object.evidence.some(e => e.kind === 'relationship' && e.file.includes('Dispatch')));
});

test('external provider gets metadata for both planning and answering, with generation, revision and workspace checks', async t => {
  const { app, base, query, headers, post } = await workspace(t);
  const calls = [];
  const dest = await listen(t, createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString()).messages);
    res.end(JSON.stringify({ choices: [{ message: { content: calls.length === 1 ? '{"ready":true}' : 'Dispatch is indexed [E1].' } }] }));
  }));
  const settings = await post('/api/ai-provider', { revision: 0, kind: 'custom', action: 'connect', baseUrl: dest, model: 'fixture' }).then(r => r.json());
  const route = '/api/investigate' + query + '&ticket=TASK-15&layer=Cust&component=LOGIC';
  const body = { question: 'Explain RemotePolicy', history: [{ role: 'user', content: 'Trace Dispatch' },
    { role: 'assistant', content: 'private-earlier-local-response' }], providerRevision: settings.aiRevision };
  assert.equal((await post(route, body, { 'content-type': 'application/json' })).status, 403);
  assert.equal((await post(route, { ...body, providerRevision: 0 })).status, 409);
  assert.equal((await post(route, { ...body, history: [{ role: 'system', content: 'invalid' }] })).status, 400);
  const result = await post(route, body).then(r => r.json());
  assert.equal(result.responseKind, 'model');
  assert.equal(result.metadataOnly, true);
  assert.ok(result.evidence.some(e => e.component === 'AUDIT' && e.kind === 'declaration'));
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(calls), /Trace Dispatch/);
  assert.doesNotMatch(JSON.stringify([calls, result]), /private-|copied verbatim|note_ :=/);
  calls.length = 0;
  await post(route, { ...body, question: 'Which file mentions the ticket and calls RemotePolicy?' });
  assert.match(calls.at(-1).at(-1).content, /RemotePolicy in Verify/i);
  assert.equal((await fetch(base + '/api/investigation' + query + '&ref=9999/missing')).status, 404);
  await app.refresh();
  assert.equal((await fetch(base + '/api/investigation' + query, { headers })).status, 409);
  const locked = await workspace(t, true);
  assert.equal((await fetch(locked.base + '/api/investigation' + locked.query + '&handoff=1', { headers: locked.headers })).status, 403);
});

test('completed directory narrows ticket reads to verified candidates and stale receipts are discarded', async () => {
  const files = Array.from({ length: 100 }, (_, id) => ({ id, path: 'demo/Example' + id + '.plsql', name: 'Example' + id,
    layer: 'Core', component: 'DEMO', kind: 'plsql', bytes: 20, line: 1, members: [] }));
  const index = { files, components: new Map([['DEMO',files.map(f => f.id)]]) };
  const filter = { layer: 'Core', component: 'DEMO' };
  rememberTicketDirectory(index, filter, 0, { completedFiles: 100, unavailable: 0, oversized: 0, comparisonUnavailable: 0,
    tickets: [{ ticket: 'FIX-30', files: [82,99] }] });
  const reads = [];
  const data = await findTicket(index, { ...filter, ticket: 'FIX-30' }, [], async (_, id) => {
    reads.push(id); return id === 99 ? '-- ticket: FIX-30' : null;
  }, new AbortController().signal);
  assert.deepEqual(reads, [82,99]);
  assert.deepEqual([...data.matched], [99]);
  assert.match(data.notes.join(' '), /unavailable/);
  await assert.rejects(buildInvestigation(index, {}, { signal: AbortSignal.abort() }), /abort/i);
});

test('investigation holds one provider request and aborts it when the destination changes', async t => {
  const { post, query } = await workspace(t);
  const received = Promise.withResolvers(), closed = Promise.withResolvers();
  const dest = await listen(t, createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    res.on('close', () => closed.resolve());
    received.resolve();
  }));
  const config = await post('/api/ai-provider', { revision: 0, kind: 'custom', action: 'connect', baseUrl: dest, model: 'fixture' }).then(r => r.json());
  const invoke = () => post('/api/investigate' + query, { question: 'Trace RemotePolicy', providerRevision: config.aiRevision });
  const pending = invoke();
  await received.promise;
  assert.equal((await invoke()).status, 429);
  assert.equal((await post('/api/ai-provider', { action: 'disconnect', revision: config.aiRevision })).status, 200);
  assert.equal((await pending).status, 409);
  await closed.promise;
});

test('citation repair requires a reference explicitly returned by the provider', async t => {
  const { post, query } = await workspace(t);
  let count = 0;
  const dest = await listen(t, createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    const reply = ['{"ready":true}', 'A file is present.', '{"answer":"A source annotation identifies the file.","refs":["E1"]}'][count++];
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  }));
  const config = await post('/api/ai-provider', { revision: 0, kind: 'custom', action: 'connect', baseUrl: dest, model: 'fixture' }).then(r => r.json());
  const result = await post('/api/investigate' + query + '&ticket=TASK-15', {
    question: 'Which file mentions this ticket?', providerRevision: config.aiRevision }).then(r => r.json());
  assert.equal(count, 3);
  assert.deepEqual(result.citations.cited, ['E1']);
  assert.equal(result.responseKind, 'model');
});

test('chat attachments seed the evidence while the search still reaches other components', async t => {
  const { base, query, post } = await workspace(t);
  const { items } = await fetch(base + '/api/search' + query + '&q=Dispatch-Cust.plsql').then(r => r.json());
  const file = items[0];
  const found = await fetch(base + '/api/search' + query + '&q=logic&folders=1&limit=1').then(r => r.json());
  assert.deepEqual(found.folders, ['LOGIC']);
  const route = '/api/investigate' + query + '&files=' + file.id + '&folder=LOGIC';
  const response = await post(route, { question: 'Where is RemotePolicy?' });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(result.evidence.some(e => e.kind === 'attachment' && e.artifact === file.id));
  assert.ok(result.evidence.some(e => e.kind === 'declaration' && e.component === 'AUDIT' && e.text.includes('RemotePolicy')));
  const ask = extra => post('/api/investigate' + query + extra, { question: 'What is here?' });
  assert.equal((await ask('&folder=LOGIC%2F..%2FAUDIT')).status, 400);
  assert.equal((await ask('&folder=NOT_FOUND')).status, 404);
  assert.equal((await ask('&files=9999999')).status, 400);
});
