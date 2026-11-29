// Browser smoke test with local synthetic sources. Use Edge or Chromium through Playwright.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkbench } from '../ifs/lib/server.mjs';

const { chromium } = await import(process.env.FLOORPLAN_PLAYWRIGHT ?
  pathToFileURL(process.env.FLOORPLAN_PLAYWRIGHT).href : 'playwright');
const root = await mkdtemp(path.join(tmpdir(), 'ifs-copy-context-ui-'));
const core = path.join(root, 'core');
const cust = path.join(root, 'cust');
const app = createWorkbench([{ label: 'Fixture', core, cust }], {
  discoverStudio: () => ({}), discoverDesktopStudio: () => undefined
});
let browser;
try {
  await Promise.all([mkdir(core), mkdir(cust)]);
  const marker = 'PRIVATE_SOURCE_EXCERPT_IN_FIXTURE';
  const routines = Array.from({ length: 62 }, (_, i) => 'Verify_' + i + '__');
  const occurrences = routines.map(name => '  ' + name + '();');
  const lines = ['layer Core;', 'PROCEDURE Verify___ IS BEGIN NULL; END Verify___;',
    'PROCEDURE Release__ IS', 'BEGIN', ...occurrences, 'END Release__;',
    'PROCEDURE Finish__ IS BEGIN Release__(); END Finish__;',
    ...routines.map(name => 'PROCEDURE ' + name + ' IS BEGIN NULL; END ' + name + ';'), '-- ' + marker];
  await writeFile(path.join(core, 'Orders.plsql'), lines.join('\n'));
  await writeFile(path.join(cust, 'Orders-Cust.plsql'), 'layer Cust;\n@Override\nPROCEDURE Verify___ IS BEGIN super(); END Verify___;');
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  await app.refresh();
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const { generation } = await fetch(origin + '/api/state').then(r => r.json());
  const address = (route, options = {}) => origin + route + '?' + new URLSearchParams({ release: 0, generation, ...options });
  const { items } = await fetch(address('/api/symbols', { q: 'Release__' })).then(r => r.json());
  const selected = items.find(item => item.layer === 'Core' && item.name === 'Release__');
  assert.ok(selected);
  browser = await chromium.launch({ executablePath: process.env.FLOORPLAN_BROWSER });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const external = [], errors = [];
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.fixtureClipboard = text; } } });
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const dialog = page.getByRole('dialog', { name: 'Copy context for AI' });
  const preview = dialog.getByLabel('Clipboard preview');
  const copy = dialog.getByRole('button', { name: 'Copy to clipboard', exact: true });
  async function ready() {
    await dialog.waitFor();
    await page.waitForFunction(() => document.querySelector('#ac-text')?.value.length > 0);
  }

  await page.goto(address('/', { view: 'objects', object: selected.ref, execution: 'effective' }));
  const opener = page.locator('#detail').getByRole('button', { name: 'Copy context for AI', exact: true });
  await opener.click();
  await ready();
  const initial = await preview.inputValue();
  assert.match(initial, /Orders\.plsql:3/);
  assert.match(initial, /Indexed incoming references/);
  assert.match(initial, /Indexed outgoing references/);
  assert.match(initial, /8 of 62 included/);
  assert.equal(initial.split('\n').filter(line => /^- Core · .* → /.test(line)).length, 9);
  assert.equal(await dialog.getByRole('button', { name: /Load more|Include all/ }).count(), 0);
  await dialog.getByText('9 of 63 indexed references in the preview.', { exact: true }).waitFor();
  assert.ok(initial.includes(core) && initial.includes(cust));
  assert.ok(!initial.includes(marker) && !initial.includes('\nQuestion\n'));
  if (process.env.FLOORPLAN_CONTEXT_SCREENSHOT) await page.screenshot({ path: process.env.FLOORPLAN_CONTEXT_SCREENSHOT });
  await dialog.getByRole('checkbox', { name: 'Cust', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: 'Incoming references' }).uncheck();
  await dialog.getByText('8 of 62 indexed references in the preview.', { exact: true }).waitFor();
  await dialog.getByRole('checkbox', { name: 'Explore selected repositories' }).uncheck();
  await dialog.getByLabel('Question (optional)').fill('Review the effective routine.');
  const tailored = await preview.inputValue();
  assert.match(tailored, /Question\nReview the effective routine\./);
  assert.match(tailored, /focused on the listed references/);
  assert.doesNotMatch(tailored, /Indexed incoming references/);
  assert.ok(tailored.includes(core) && !tailored.includes(cust) && !tailored.includes(marker));
  await copy.click();
  await dialog.getByText('Context copied.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.fixtureClipboard), tailored);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await opener.evaluate(element => document.activeElement === element), true);

  await page.goto(address('/map', { ref: selected.ref, execution: 'effective' }) + '#s=n%3Aobject-0');
  assert.equal(await page.locator('#ask-form').isVisible(), false);
  await page.getByRole('button', { name: 'Copy context for AI', exact: true }).first().click();
  await ready();
  assert.match(await preview.inputValue(), /Orders\.plsql:3/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(address('/map', { id: selected.id, level: 'objects', mode: 'continuous' }));
  await page.getByRole('button', { name: 'Copy context for AI', exact: true }).click();
  await ready();
  assert.match(await preview.inputValue(), /Orders\.plsql/);
  assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth), true);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log('Concise context, coverage, layer choices, scope, clipboard, and both IFS maps passed.');
} finally {
  await browser?.close();
  app.server.closeAllConnections(); app.server.close();
  await rm(root, { recursive: true, force: true });
}
