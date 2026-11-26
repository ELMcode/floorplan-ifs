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
  calls.push({ url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString() });
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/v1/models' ? { data: [{ id: 'fixture-listed' }] } :
    { choices: [{ message: { content: 'The artifact is indexed [E1].' } }] }));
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
  assert.deepEqual(await provider.locator('option').evaluateAll(items => items.map(item => item.value)), ['local', 'codex', 'claude', 'custom']);
  await page.getByText(/Indexed evidence ·/).waitFor();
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
  await page.getByLabel('Your question').fill('Explain the artifact.');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.getByText('The artifact is indexed [E1].', { exact: true }).waitFor();
  assert.deepEqual(calls.map(call => call.url), ['/v1/models', '/v1/chat/completions']);
  assert.ok(calls.every(call => call.auth === 'Bearer synthetic-test-key'));
  assert.equal(JSON.parse(calls[1].body).model, 'fixture-manual');
  const map = await context.newPage();
  await map.goto(origin + '/map' + artifact + '#s=n%3Aartifact-0');
  await map.getByText(/Ask sends.*fixture-manual/).waitFor();
  const exported = await fetch(origin + '/map' + artifact + '&export=1').then(r => r.text());
  for (const privateValue of [endpoint, 'fixture-manual', 'synthetic-test-key']) assert.equal(exported.includes(privateValue), false);
  await page.getByText('Change AI provider', { exact: true }).click();
  await provider.selectOption('local');
  await page.getByLabel('Local inference server port').fill(String(api.address().port));
  await page.getByRole('button', { name: 'Find models' }).click();
  await page.getByLabel('Discovered models').waitFor();
  await page.getByRole('button', { name: 'Use this provider' }).click();
  await page.getByText(/Session provider · fixture-listed at 127\.0\.0\.1/).waitFor();
  await map.locator('#ask-input').fill('Explain the artifact.');
  await map.locator('#ask-send').click();
  await map.getByText(/The session provider changed/).waitFor();
  await map.getByRole('link', { name: 'Reload map' }).waitFor();
  assert.equal(calls.filter(call => call.url === '/v1/chat/completions').length, 1);
  await page.getByText('Change AI provider', { exact: true }).click();
  await page.getByRole('button', { name: 'Disconnect provider' }).click();
  await page.getByText(/Using the local index/).waitFor();
  await page.getByText(/Indexed evidence ·/).waitFor();
  assert.equal(await page.getByLabel('Your question').count(), 0);
  console.log('Provider selection, discovery, custom model, evidence citations, export and stale map checks passed.');
} finally {
  await browser?.close();
  for (const server of [app.server, api]) { server.closeAllConnections(); server.close(); }
}
