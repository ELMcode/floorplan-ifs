// Local browser integration with synthetic source and no inference process.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkbench } from '../ifs/lib/server.mjs';

const { chromium } = await import(process.env.FLOORPLAN_PLAYWRIGHT ?
  pathToFileURL(process.env.FLOORPLAN_PLAYWRIGHT).href : 'playwright');
const root = await mkdtemp(path.join(tmpdir(), 'ifs-drawer-ui-'));
const core = path.join(root, 'Core');
const app = createWorkbench([{ label: 'Fixture release', core }], {
  aiLocalOnly: true, discoverStudio: () => ({}), discoverDesktopStudio: () => undefined
});
let browser;
try {
  await mkdir(path.join(core, 'demo'), { recursive: true });
  const file = 'InvestigateDemo.plsql';
  const privateText = 'SYNTHETIC_PRIVATE_SOURCE';
  await writeFile(path.join(core, 'demo', file), ['layer Core;', 'component DEMO;',
    '-- (+) 250607 Fixture QA-431 ' + privateText, 'PROCEDURE Explore_Fixture IS', 'BEGIN', '  NULL;', 'END Explore_Fixture;'].join('\n'));
  await app.refresh();
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({ executablePath: process.env.FLOORPLAN_BROWSER });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const errors = [], external = [], requests = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.origin); return route.abort(); }
    if (url.pathname === '/api/investigate') requests.push(route.request().postDataJSON());
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.fixtureClipboard = text; } } });
  });
  await page.goto(origin + '/?view=explore');
  const opener = page.getByRole('button', { name: 'Ask the repository' });
  await opener.click();
  const drawer = page.getByRole('dialog', { name: 'Repository investigation' });
  const question = drawer.getByLabel('Your question');
  const send = drawer.getByRole('button', { name: 'Ask', exact: true });
  const status = drawer.getByRole('status');
  await drawer.getByText('Local index · No AI provider connected').waitFor();
  assert.equal(await question.evaluate(el => el === document.activeElement), true);
  const bounds = await drawer.boundingBox();
  assert.equal(Math.round(bounds.x + bounds.width), 1280);
  assert.ok(bounds.x > 600);
  const handoffSection = drawer.getByText('Continue in Codex or Claude');
  const handoff = drawer.getByLabel('Handoff context');
  await handoffSection.click();
  await drawer.getByText(/local-only session supports manual copy/i).waitFor();
  await drawer.getByRole('button', { name: 'Prepare context' }).click();
  await handoff.waitFor();
  const initialHandoff = await handoff.inputValue();
  assert.match(initialHandoff, /Selection: Entire repository/);
  assert.ok(!initialHandoff.includes('Question:') && !initialHandoff.includes(privateText));
  await handoffSection.click();
  await question.fill('Investigate ticket QA-431');
  await send.click();
  const citations = drawer.locator('.inv-turn > a');
  await citations.first().click();
  const source = page.getByRole('dialog', { name: 'Source evidence' });
  await source.locator('[aria-current="location"]').waitFor();
  assert.ok((await source.locator('#source-path').innerText()).includes(file));
  await source.getByRole('button', { name: 'Close source' }).click();
  await question.fill('Which declaration is in this file?');
  await question.press('Control+Enter');
  await drawer.locator('.inv-turn').nth(1).waitFor();
  assert.deepEqual(requests[1].history.map(turn => turn.role), ['user', 'assistant']);
  assert.match(requests[1].history[0].content, /QA-431/);
  await drawer.getByText('Continue in Codex or Claude').click();
  await drawer.getByRole('button', { name: 'Prepare context' }).click();
  await handoff.waitFor();
  const draft = await handoff.inputValue();
  assert.match(draft, /QA-431/);
  assert.match(draft, /Fixture release/);
  assert.match(draft, /demo\/InvestigateDemo\.plsql:\d+/);
  assert.match(draft, /Which declaration is in this file/);
  assert.match(draft, /Previously investigated\n- Investigate ticket QA-431\n  Core · demo\/InvestigateDemo\.plsql:\d+/);
  assert.ok(requests[1].history.every(message => !('locations' in message)));
  assert.ok(!draft.includes(privateText) && !draft.includes(root));
  await handoff.fill(draft + '\nReviewed.');
  await drawer.getByRole('button', { name: 'Copy reviewed context' }).click();
  await status.getByText('Context copied.').waitFor();
  assert.equal(await page.evaluate(() => window.fixtureClipboard), draft + '\nReviewed.');
  await question.press('Escape');
  assert.equal(await drawer.count(), 0);
  assert.equal(await opener.evaluate(el => el === document.activeElement), true);

  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page.locator('#results').getByRole('button', { name: 'Explore_Fixture', exact: true }).click();
  const openObject = page.getByRole('button', { name: 'Ask about this object' });
  await openObject.click();
  await drawer.getByRole('heading', { name: /procedure Explore_Fixture/ }).waitFor();
  await drawer.getByText(/Fixture release · Effective with Cust/).waitFor();
  await drawer.getByRole('button', { name: 'Close investigation' }).click();
  await page.getByRole('button', { name: 'Trace routine' }).click();
  await page.getByRole('button', { name: 'Ask about this routine' }).click();
  await drawer.getByRole('heading', { name: /procedure Explore_Fixture/ }).waitFor();
  await drawer.getByRole('button', { name: 'Close investigation' }).click();
  await page.getByRole('button', { name: 'Explore', exact: true }).click();

  // Opening the drawer from a file keeps that file inspector selected and starts a fresh conversation.
  await page.getByRole('button', { name: file, exact: true }).click();
  const inspect = page.getByRole('button', { name: 'Ask about this artifact' });
  await inspect.click();
  await drawer.getByRole('heading', { name: /InvestigateDemo\.plsql/ }).waitFor();
  assert.equal(await drawer.locator('.inv-turn').count(), 0);
  await page.setViewportSize({ width: 360, height: 640 });
  assert.equal(Math.round((await drawer.boundingBox()).width), 360);
  assert.equal(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await question.fill('Explore_Fixture');
  await page.route('**/api/investigate?**', route => route.fulfill({ status: 503, json: { error: 'Fixture timeout' } }), { times: 1 });
  await send.click();
  await status.getByText('Fixture timeout').waitFor();
  assert.equal(await question.inputValue(), 'Explore_Fixture');
  const pending = Promise.withResolvers();
  await page.route('**/api/investigate?**', async route => {
    await pending.promise;
    await route.abort().catch(() => {});
  }, { times: 1 });
  await send.click();
  await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
  pending.resolve();
  await status.getByText('Request cancelled.').waitFor();
  assert.equal(await question.inputValue(), 'Explore_Fixture');
  await send.click();
  await status.getByText('Answer ready.').waitFor();
  // A stale generation cannot retain old answers or submit the next question.
  const staleRequests = requests.length;
  await page.route('**/api/state', async route => {
    const response = await route.fetch();
    const state = await response.json();
    await route.fulfill({ json: { ...state, generation: state.generation + 1 } });
  });
  await question.fill('Follow up');
  await send.click();
  await status.getByText(/release index changed/).waitFor();
  assert.equal(await drawer.locator('.inv-turn').count(), 0);
  assert.equal(await send.isDisabled(), true);
  assert.equal(requests.length, staleRequests);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log('Repository and artifact drawer, follow-ups, local citations, reviewed clipboard, mobile, cancellation and stale context passed.');
} finally {
  await browser?.close();
  app.server.closeAllConnections(); app.server.close();
  await rm(root, { recursive: true, force: true });
}
