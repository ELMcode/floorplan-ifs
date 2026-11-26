// Optional Edge/Chromium smoke test. All comments and commits belong to a temporary fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkbench } from '../ifs/lib/server.mjs';

const { chromium } = await import(process.env.FLOORPLAN_PLAYWRIGHT ?
  pathToFileURL(process.env.FLOORPLAN_PLAYWRIGHT).href : 'playwright');
const root = await mkdtemp(path.join(tmpdir(), 'ifs-history-ui-'));
const cust = path.join(root, 'cust'), core = path.join(root, 'core');
const filename = 'Sample-Cust.plsql';
const git = (...args) => execFileSync('git', ['-c', 'user.name=Git Fixture', '-c', 'user.email=test@example.invalid',
  '-c', 'core.hooksPath=' + path.join(root, 'unused-hooks'), '-c', 'commit.gpgSign=false', ...args],
{ cwd: cust, stdio: 'pipe' });
const app = createWorkbench([{ label: 'Demo', cust, core }], { discoverStudio: () => ({}), discoverDesktopStudio: () => undefined });
let browser;
try {
  await Promise.all([mkdir(cust), mkdir(core)]);
  git('init', '-q');
  await writeFile(path.join(core, 'Base.plsql'), 'layer Core;\ncomponent SECOND;\n-- 241215 CoreFixture Updated source history\n');
  await writeFile(path.join(cust, 'Second-Cust.plsql'), 'layer Cust;\ncomponent SECOND;\n-- 241215 SecondFixture Updated file\n');
  await writeFile(path.join(cust, filename), ['layer Cust;', 'component DEMO;', '-- (+) 241212 Z QA-123',
    ...Array.from({ length: 181 }, (_, i) => '-- (+) 251212 Other' + (i % 40) + ' QA-234'), '-- ticket: QA-111'].join('\n'));
  git('add', '--', filename); git('commit', '-qm', 'Add synthetic change comments');
  git('add', '--', 'Second-Cust.plsql'); git('commit', '-qm', 'Second component change');
  await app.refresh(); app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({ executablePath: process.env.FLOORPLAN_BROWSER });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [], external = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url().startsWith(origin + '/')) return route.continue();
    external.push(new URL(route.request().url()).origin); return route.abort();
  });
  await page.goto(origin);
  const tab = page.getByRole('button', { name: 'Contributors', exact: true });
  await tab.click();
  const results = page.locator('#results');
  const authorsTab = results.getByRole('tab', { name: 'Comment authors' });
  const gitTab = results.getByRole('tab', { name: 'Git commits' });
  const findTab = results.getByRole('tab', { name: 'Find a comment' });
  await page.getByRole('heading', { name: 'Contributors', exact: true }).waitFor();
  await authorsTab.focus();
  await authorsTab.press('ArrowRight');
  assert.equal(await gitTab.getAttribute('aria-selected'), 'true');
  await gitTab.press('End');
  assert.equal(await findTab.getAttribute('aria-selected'), 'true');
  await findTab.press('Home');
  assert.equal(await authorsTab.getAttribute('aria-selected'), 'true');
  await results.getByText(/Partial results/).waitFor();
  assert.equal(await results.getByLabel('Contributor layer').inputValue(), 'Cust');
  const resume = Promise.withResolvers();
  let hold = true;
  await page.route('**/api/contributors?**', async route => {
    if (hold) { hold = false; await resume.promise; }
    await route.continue();
  });
  const continued = page.waitForRequest(request => new URL(request.url()).pathname === '/api/contributors');
  await results.getByRole('button', { name: 'Scan remaining files' }).click();
  await continued;
  await results.getByRole('button', { name: 'Pause scan' }).click(); resume.resolve();
  await results.getByRole('button', { name: 'Resume scan' }).click();
  await results.getByText(/1 comment without a named author/).waitFor();
  assert.equal(await results.locator('.history-authors tbody tr').count(), 25);
  if (process.env.FLOORPLAN_CONTRIBUTORS_SCREENSHOT) {
    await page.evaluate(() => { scrollTo(0, 0); return document.fonts.ready; });
    await page.screenshot({ path: process.env.FLOORPLAN_CONTRIBUTORS_SCREENSHOT, animations: 'disabled' });
  }
  const tabsBox = await gitTab.boundingBox();
  assert.ok(tabsBox.y >= 0 && tabsBox.y + tabsBox.height < 650, 'Contributor tabs should be visible on the first desktop screen.');
  await results.getByRole('button', { name: 'Next authors' }).click();
  assert.ok(await results.locator('.history-authors tbody tr').count() < 25);
  await results.getByLabel('Find a listed author').fill('Z');
  await results.getByRole('button', { name: 'Z', exact: true }).click();
  assert.equal(await findTab.getAttribute('aria-selected'), 'true');
  assert.equal(await results.getByLabel('Contributor layer').inputValue(), 'Cust');
  await results.getByRole('button', { name: /Sample-Cust\.plsql · L3$/ }).click();
  await page.locator('#source-path').getByText(/Sample-Cust\.plsql · L3/).waitFor();
  await page.getByRole('button', { name: 'Close source' }).click();
  let retries = 0;
  await page.route('**/api/release-history?**', async route => {
    if (new URL(route.request().url()).searchParams.get('layer') === 'Core' && retries < 2) {
      retries++;
      return route.fulfill({ status: 429, json: { error: 'Fixture busy' } });
    }
    return route.continue();
  });
  await results.getByLabel('Contributor layer').selectOption('Core');
  await authorsTab.click();
  await results.getByRole('button', { name: 'CoreFixture' }).waitFor();
  await gitTab.click();
  await results.getByText(/No self-contained Git repository/).waitFor();
  assert.equal(retries, 2);
  await results.getByLabel('Contributor layer').selectOption('all');
  await results.getByLabel('Contributor component').selectOption('SECOND');
  assert.equal(await gitTab.getAttribute('aria-selected'), 'true');
  await authorsTab.click();
  await results.getByRole('button', { name: 'CoreFixture' }).waitFor();
  await results.getByRole('button', { name: 'SecondFixture' }).waitFor();
  await gitTab.click();
  await results.getByLabel('Git author', { exact: true }).selectOption('Git Fixture');
  await results.getByText(/Second component change/).waitFor();
  assert.equal(await results.getByText(/Add synthetic change comments/).count(), 0);
  await results.getByText('Changed paths (1)', { exact: true }).click();
  await results.getByRole('button', { name: 'View current source' }).click();
  await page.locator('#source-path').getByText(/Second-Cust\.plsql · L1/).waitFor();
  await page.getByRole('button', { name: 'Close source' }).click();
  await results.getByRole('button', { name: 'Second-Cust.plsql', exact: true }).click();
  await results.getByRole('heading', { name: 'Git commits for this file' }).waitFor();
  const fileComments = results.getByRole('tab', { name: 'File comments' });
  await gitTab.press('ArrowRight');
  assert.equal(await fileComments.getAttribute('aria-selected'), 'true');
  await results.getByRole('heading', { name: 'Change comments in this file' }).waitFor();
  await results.getByRole('button', { name: 'Back to contributors' }).click();
  await results.getByLabel('Contributor component').selectOption('DEMO');
  await results.getByText('Look up a file', { exact: true }).click();
  await results.getByRole('button', { name: 'Browse files' }).click();
  await results.locator('.index-picker-rows').getByRole('button', { name: /Sample-Cust/ }).click();
  await results.getByRole('heading', { name: 'Git commits for this file' }).waitFor();
  await results.getByText(/Earlier names of this path/).waitFor();
  await results.getByRole('button', { name: 'Back to contributors' }).click();
  assert.equal(await tab.getAttribute('aria-pressed'), 'true');
  await findTab.click();
  await results.getByLabel('Ticket or author').fill('QA-111');
  await results.getByRole('button', { name: 'Search comments' }).click();
  await results.getByText('ticket: QA-111', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Explore', exact: true }).click();
  await page.getByRole('button', { name: filename, exact: true }).click();
  await page.getByRole('tab', { name: 'Tools' }).click();
  await page.getByRole('button', { name: 'File history and change comments' }).click();
  await results.getByRole('heading', { name: 'Git commits for this file' }).waitFor();
  assert.equal(await tab.getAttribute('aria-pressed'), 'true');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#mobile-view').selectOption('explore');
  await page.locator('#mobile-view').selectOption('contributors');
  await results.getByText('Look up a file', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  console.log('Contributors passed for Core/Cust, two components, pause/resume, author pagination/search, transient 429s, Git files and mobile navigation.');
} finally {
  await browser?.close();
  app.server.closeAllConnections(); app.server.close();
  await rm(root, { recursive: true, force: true });
}
