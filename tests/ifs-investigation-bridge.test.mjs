import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runInvestigation } from '../ifs/lib/investigation-loop.mjs';

test('the stdio bridge negotiates read-only tools, pins the session and respects a local-only workspace', async t => {
  let localOnly = false, token = 'fixture-token', metadataOnly = true, lookups = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    assert.equal(req.method, 'GET');
    let value;
    if (url.pathname === '/api/state') value = { generation: 4, token, aiLocalOnly: localOnly,
      releases: [{ label: 'Example', layers: ['Core'], ignored: 'private fixture config' }] };
    else {
      assert.equal(url.pathname, '/api/investigation');
      assert.equal(url.searchParams.get('metadata'), '1'); assert.equal(url.searchParams.get('handoff'), '1');
      assert.equal(req.headers['x-ifs-token'], token);
      lookups++; value = { metadataOnly, evidence: [{ artifact: 11, line: 2, text: 'Declaration', secret: 'private fixture config' }] };
    }
    res.end(JSON.stringify(value));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../ifs/assistant-mcp.mjs', import.meta.url)), '--port', String(server.address().port)],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(async () => {
    const exited = once(child, 'exit'); child.stdin.end(); await exited;
    server.closeAllConnections(); server.close();
  });
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function send(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id: ++id, params }) + '\n');
    const reply = JSON.parse((await output.next()).value);
    assert.equal(reply.id, id);
    assert.ok(!JSON.stringify(reply).includes('private fixture config') && !JSON.stringify(reply).includes('fixture-token'));
    return reply;
  }
  const invoke = (name, args = {}) => send('tools/call', { name, arguments: args });
  assert.equal((await send('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18');
  assert.ok((await send('tools/list')).result.tools.every(tool => tool.annotations.readOnlyHint));
  assert.match((await invoke('ifs_releases')).result.content[0].text, /Example/);
  const query = { release: 0, generation: 4, q: 'Order' };
  assert.match((await invoke('ifs_investigate', query)).result.content[0].text, /Declaration/);
  assert.ok((await invoke('ifs_investigate', { ...query, metadata: '0' })).error);
  metadataOnly = false;
  assert.ok((await invoke('ifs_investigate', query)).result.isError);
  localOnly = true;
  assert.ok((await invoke('ifs_releases')).result.isError);
  localOnly = false; token = 'new-session';
  assert.ok((await invoke('ifs_investigate', query)).result.isError);
  assert.equal(lookups, 2);
});

test('a model can follow a new repository search with re-numbered citations and a bounded tool budget', async () => {
  const row = id => ({ artifact: id, line: 5, file: 'File' + id, layer: 'Core', text: 'Declaration ' + id, ref: 'E1' });
  const initial = { coverage: { notes: [] }, evidence: Array.from({ length: 30 }, (_, i) => row(i)) };
  const choices = ['{"search":"Order_API"}', '{"search":"Customer_API"}'];
  const result = await runInvestigation({ provider: { kind: 'local' }, history: [], question: 'Investigate shipment', initial,
    signal: new AbortController().signal, plan: async () => choices.shift(),
    search: async q => ({ coverage: { notes: [] }, evidence: [row(q === 'Order_API' ? 32 : 33)] }),
    answer: async packet => ({ example: packet.evidence[2].ref }) });
  assert.deepEqual(result.research.queries, ['Order_API', 'Customer_API']);
  assert.deepEqual(result.evidence.slice(0, 3).map(e => e.artifact), [0, 32, 33]);
  assert.equal(result.example, 'E3');
  for (const reply of ['plain text', '{"search":"Order; DELETE"}', '{"ready":true}']) {
    const fallback = await runInvestigation({ provider: { kind: 'custom' }, history: [], question: 'Review', initial,
      signal: new AbortController().signal, plan: async () => reply, search: () => assert.fail(),
      answer: async packet => { assert.equal(packet, initial); return {}; } });
    assert.equal(fallback.research.rounds, 0);
  }
});
