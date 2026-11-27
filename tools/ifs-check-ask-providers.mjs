// Optional Edge/Chromium smoke test using a synthetic fixture and a loopback provider.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorkbench } from '../ifs/lib/server.mjs';

const { chromium } = await import(process.env.FLOORPLAN_PLAYWRIGHT ?
  pathToFileURL(process.env.FLOORPLAN_PLAYWRIGHT).href : 'playwright');
const fixture = new URL('../tests/fixtures/ifs-metadata/', import.meta.url);
const app = createWorkbench([{ label: 'Demo', core: fileURLToPath(fixture) }], {
  discoverStudio: () => ({}), discoverDesktopStudio: () => undefined,
  discoverAskClis: () => ({ codex: true, claude: false, codexGlobalInstructions: true })
});
const calls = [];
const api = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString();
  const planning = body && JSON.parse(body).messages?.[0]?.content.includes('next read-only search');
  calls.push({ url: req.url, auth: req.headers.authorization, body, planning });
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/v1/models' ? { data: [{ id: 'fixture-listed' }] } :
    { choices: [{ message: { content: planning ? '{"ready":true}' : 'The artifact is indexed [E1].' } }] }));
});
let browser;
try {
  for (const server of [app.server, api]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  await app.refresh();
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const endpoint = 'http://127.0.0.1:' + api.address().port + '/v1';
  const { generation } = await fetch(origin + '/api/state').then(r => r.json());
  const artifact = '?release=0&id=0&generation=' + generation;
  browser = await chromium.launch({ executablePath: process.env.FLOORPLAN_BROWSER });
  const context = await browser.newContext();
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(origin + '/' + artifact + '&view=assistant&settings=provider');
  const provider = page.getByLabel('Provider', { exact: true });
  await page.getByRole('button', { name: /^Ask about Core/ }).waitFor();
  const map = await context.newPage();
  await map.goto(origin + '/map' + artifact + '#s=n%3Aartifact-0');
  const mapState = () => map.evaluate(() => ({ loaded: performance.timeOrigin, selected: window.Floorplan.state.selected }));
  const original = await mapState();
  const draft = 'Explain the selected artifact.';
  await map.locator('#ask-input').fill(draft);
  await map.locator('#ask-send').click();
  const drawer = map.getByRole('dialog', { name: 'Repository investigation' });
  const composer = drawer.getByLabel('Your question');
  const send = drawer.getByRole('button', { name: 'Ask', exact: true });
  await drawer.getByText('Local index · No AI provider connected').waitFor();
  await drawer.getByText('Continue in Codex or Claude').click();
  await drawer.getByText(/ifs\/assistant-mcp\.mjs.*--port/).waitFor();
  await drawer.getByText('Continue in Codex or Claude').click();
  assert.equal(await composer.inputValue(), draft);
  assert.deepEqual(await provider.locator('option').evaluateAll(items => items.map(item => item.value)), ['local', 'codex', 'claude', 'custom']);
  assert.equal(calls.length, 0);
  await provider.selectOption('claude');
  await page.getByText(/Claude Code CLI was not found/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Use this provider' }).isDisabled(), true);
  await provider.selectOption('codex');
  assert.equal(await page.getByRole('button', { name: 'Use this provider' }).isDisabled(), true);
  await page.getByLabel('Include my global Codex instructions', { exact: false }).check();
  assert.equal(await page.getByRole('button', { name: 'Use this provider' }).isDisabled(), false);
  await provider.selectOption('custom');
  await page.getByLabel('API base URL').fill(endpoint);
  const key = page.getByLabel('API key', { exact: false });
  assert.equal(await key.getAttribute('type'), 'password');
  await key.fill('synthetic-test-key');
  await page.getByRole('button', { name: 'Find models' }).click();
  await page.getByLabel('Discovered models').waitFor();
  assert.equal(await page.getByLabel('Model ID', { exact: true }).inputValue(), 'fixture-listed');
  await page.getByLabel('Model ID', { exact: true }).fill('fixture-manual');
  await page.getByRole('button', { name: 'Use this provider' }).click();
  await page.getByText('Session provider · fixture-manual at ' + endpoint, { exact: true }).waitFor();
  await map.getByText(/Ask sends.*fixture-manual/).waitFor();
  assert.equal(await composer.inputValue(), draft);
  assert.deepEqual(await mapState(), original);
  await page.getByRole('button', { name: /^Ask about Core/ }).click();
  await page.getByLabel('Your question').fill('Explain the artifact.');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.getByText('The artifact is indexed [E1].', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Close investigation' }).click();
  assert.deepEqual(calls.filter(call => !call.planning).map(call => call.url), ['/v1/models', '/v1/chat/completions']);
  assert.ok(calls.every(call => call.auth === 'Bearer synthetic-test-key'));
  assert.equal(JSON.parse(calls[1].body).model, 'fixture-manual');
  const exported = await fetch(origin + '/map' + artifact + '&export=1').then(r => r.text());
  for (const privateValue of [endpoint, 'fixture-manual', 'synthetic-test-key', 'investigation-drawer', '/api/investigate']) assert.equal(exported.includes(privateValue), false);
  await page.getByText('Change AI provider', { exact: true }).click();
  await provider.selectOption('local');
  await page.getByLabel('Local inference server port').fill(String(api.address().port));
  await page.getByRole('button', { name: 'Find models' }).click();
  await page.getByLabel('Discovered models').waitFor();
  await page.getByRole('button', { name: 'Use this provider' }).click();
  await page.getByText(/Session provider · fixture-listed at 127\.0\.0\.1/).waitFor();
  await map.getByText(/Ask sends.*fixture-listed at 127\.0\.0\.1/).waitFor();
  assert.equal(calls.filter(call => call.url === '/v1/chat/completions' && !call.planning).length, 1);
  assert.equal(await composer.inputValue(), draft);
  assert.deepEqual(await mapState(), original);
  await send.click();
  await map.getByText(/The artifact is indexed \[E1\]/).waitFor();
  assert.equal(calls.filter(call => call.url === '/v1/chat/completions' && !call.planning).length, 2);
  await page.getByText('Change AI provider', { exact: true }).click();
  await page.getByRole('button', { name: 'Disconnect provider' }).click();
  await page.getByText(/Using the local index/).waitFor();
  await page.getByRole('button', { name: /^Ask about Core/ }).waitFor();
  assert.equal(await page.getByLabel('Your question').count(), 0);
  await drawer.getByText('Local index · No AI provider connected').waitFor();
  await composer.fill(draft);
  // A different client changes the server without notifying this tab. The first submit must stop at the destination check.
  const configure = async data => {
    const { token, aiRevision } = await fetch(origin + '/api/state').then(r => r.json());
    const response = await fetch(origin + '/api/ai-provider', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-ifs-token': token }, body: JSON.stringify({ ...data, revision: aiRevision }) });
    assert.equal(response.status, 200);
  };
  await map.route('**/api/state', async route => {
    await configure({ action: 'connect', kind: 'custom', model: 'fixture-final', baseUrl: endpoint });
    await route.continue();
  }, { times: 1 });
  await send.evaluate(node => node.click());
  await map.getByText(/The session provider changed/).waitFor();
  await map.getByText(/Ask sends.*fixture-final/).waitFor();
  assert.equal(await composer.inputValue(), draft);
  assert.equal(calls.filter(call => call.url === '/v1/chat/completions' && !call.planning).length, 2);
  const completed = map.waitForResponse(r => new URL(r.url()).pathname === '/api/investigate' && r.status() === 200);
  await send.click();
  await completed;
  assert.equal(calls.filter(call => call.url === '/v1/chat/completions' && !call.planning).length, 3);
  await configure({ action: 'disconnect' });
  await map.evaluate(() => window.dispatchEvent(new Event('focus')));
  await drawer.getByText('Local index · No AI provider connected').waitFor();
  console.log('Provider setup, disclosure, draft-preserving synchronization, stale submission, evidence citations and export passed.');
} finally {
  await browser?.close();
  for (const server of [app.server, api]) { server.closeAllConnections(); server.close(); }
}
