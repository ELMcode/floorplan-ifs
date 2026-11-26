import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { askHttp, listHttpModels, normalizeEndpoint } from '../ifs/lib/ask-http.mjs';

const messages = [{ role: 'user', content: 'What is the indexed entity?' }];
const apiKey = 'test-only-token';

async function mockProvider(t, handle) {
  const server = http.createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

test('provider base URLs support LAN hosts, HTTPS, IPv6, and deployment-specific paths', () => {
  assert.equal(normalizeEndpoint(' http://192.168.0.27:8080/ '), 'http://192.168.0.27:8080/v1');
  assert.equal(normalizeEndpoint('https://Lab.Example.Org:443/models/proxy/v1///'), 'https://lab.example.org/models/proxy/v1');
  assert.equal(normalizeEndpoint('http://[fd00::1234]:11434'), 'http://[fd00::1234]:11434/v1');
  assert.equal(normalizeEndpoint('https://llm.example/api'), 'https://llm.example/api');
  for (const input of [null, 'missing-host', 'file:///tmp/', 'http://', 'http:///example.org', 'http://bad:99999',
    'http://@host', 'http://user@host', 'http://user:private@host', 'http://host/path?token=a', 'http://host/?',
    'http://host/#fragment', 'http://host/#', 'http://one\\two', 'http://host\nname']) {
    assert.throws(() => normalizeEndpoint(input), error => /URL/.test(error.message) && !error.message.includes('private'));
  }
});

test('discovery requests standard model IDs, optionally with a bearer key', async t => {
  const requests = [];
  const baseUrl = await mockProvider(t, (req, res) => {
    requests.push({ path: req.url, method: req.method, authorization: req.headers.authorization });
    res.end(JSON.stringify({ data: [{ id: 'llama3:8b' }, { id: 'vendor/model' }, { id: 'llama3:8b' },
      {}, { id: '\nbad' }, { id: 1 }] }));
  }) + '/api/v1';
  assert.deepEqual(await listHttpModels({ baseUrl }), ['llama3:8b', 'vendor/model']);
  await listHttpModels({ baseUrl, apiKey });
  assert.deepEqual(requests, [
    { path: '/api/v1/models', method: 'GET', authorization: undefined },
    { path: '/api/v1/models', method: 'GET', authorization: 'Bearer ' + apiKey },
  ]);
});

test('a manual model can answer directly even when discovery is unavailable', async t => {
  const requests = [];
  const baseUrl = await mockProvider(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, body: Buffer.concat(chunks).toString(), headers: req.headers, method: req.method });
    if (req.url.endsWith('/models')) { res.writeHead(405).end(); return; }
    const content = requests.length === 1 ? '  Entity [E1].  ' : [{ type: 'text', text: 'Entity ' }, { type: 'text', text: '[E1].' }];
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  }) + '/gateway/v1/';
  const settings = { baseUrl, apiKey, model: 'org/model:tag' };
  assert.equal(await askHttp(settings, messages), 'Entity [E1].');
  const [request] = requests;
  assert.equal(requests.length, 1);
  assert.equal(request.path, '/gateway/v1/chat/completions');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, 'Bearer ' + apiKey);
  assert.deepEqual(JSON.parse(request.body), { model: settings.model, messages, stream: false });
  await assert.rejects(listHttpModels(settings), /enter a model ID manually/i);
  assert.equal(await askHttp(settings, messages), 'Entity [E1].');
});

test('provider errors omit private keys, error pages and redirect destinations', async t => {
  let forwarded = 0;
  const destination = await mockProvider(t, (_req, res) => { forwarded++; res.end(); });
  let status = 307;
  const baseUrl = await mockProvider(t, (_req, res) => {
    res.writeHead(status, { Location: destination + '/private-destination' }).end('Rejected key ' + apiKey);
  });
  for (const [code, expected] of [[307, /redirect/i], [401, /API key/], [403, /permission/], [429, /rate limit/i]]) {
    status = code;
    await assert.rejects(askHttp({ baseUrl, apiKey, model: 'manual' }, messages),
      error => expected.test(error.message) && !error.message.includes(apiKey) && !error.message.includes(destination));
  }
  assert.equal(forwarded, 0);
});

test('requests reject invalid credentials and oversized messages before sending', async t => {
  let received = 0;
  const baseUrl = await mockProvider(t, (_req, res) => { received++; res.end(); });
  await assert.rejects(listHttpModels({ baseUrl, apiKey: apiKey + '\r\nInjected: a' }),
    error => /single-line/.test(error.message) && !error.message.includes(apiKey));
  await assert.rejects(askHttp({ baseUrl, model: 'manual' }, [{ role: 'user', content: 'é'.repeat(140000) }]), /request size/);
  assert.equal(received, 0);
});

test('response reading is bounded and malformed provider output gives an actionable error', async t => {
  let payload = Buffer.alloc(300000, 'a');
  const baseUrl = await mockProvider(t, (_req, res) => res.end(payload));
  await assert.rejects(listHttpModels({ baseUrl }), /response exceeds the size limit/);
  payload = apiKey;
  await assert.rejects(listHttpModels({ baseUrl }), error => /JSON/.test(error.message) && !error.message.includes(apiKey));
  payload = '{}';
  await assert.rejects(listHttpModels({ baseUrl }), /model list/);
  await assert.rejects(askHttp({ baseUrl, model: 'inert' }, messages), /no answer text/);
});

test('canceling a request during a partial response closes the provider connection', async t => {
  const controller = new AbortController();
  let closed;
  const disconnected = new Promise(resolve => { closed = resolve; });
  const baseUrl = await mockProvider(t, (_req, res) => {
    res.once('close', closed);
    res.write('{"data":[', () => controller.abort());
  });
  await assert.rejects(listHttpModels({ baseUrl }, controller.signal), /canceled/);
  await disconnected;
});
