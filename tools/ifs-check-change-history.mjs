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
  const inherited = '-- 241215 CoreFixture QA-345 Updated source history\n';
  await writeFile(path.join(core, 'Second.plsql'), 'layer Core;\ncomponent SECOND;\n' + inherited);
  await writeFile(path.join(cust, 'Second-Cust.plsql'), 'layer Cust;\ncomponent SECOND;\n' + inherited + '-- 241215 SecondFixture Updated file\n');
  await writeFile(path.join(cust, filename), ['layer Cust;', 'component DEMO;', '-- (+) 241212 Z QA-123',
    ...Array.from({ length: 631 }, (_, i) => '-- (+) 251212 Other' + (i % 40) + ' QA-234'),
    '-- (+) 251212 Other0 QA-1234', '-- ticket: QA-111'].join('\n'));
  await Promise.all(Array.from({ length: 52 }, (_, i) => writeFile(path.join(cust, 'Extra' + i + '-Cust.plsql'),
    'layer Cust;\ncomponent EXTRA;\n' + (i === 51 ? '-- (+) 251212 Other0 QA-234' : ''))));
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
  const tab = page.getByRole('button', { name: 'Change history', exact: true });
  const scanned = [], resume = Promise.withResolvers();
  await page.route('**/api/change-directory?**', async route => {
    const url = new URL(route.request().url());
    scanned.push(url.search);
    if (scanned.length === 1) await resume.promise;
    await route.continue();
  });
  await page.goto(origin + '/?view=contributors');
  const results = page.locator('#results');
  const ticketsTab = results.getByRole('tab', { name: 'Tickets' });
  const authorsTab = results.getByRole('tab', { name: 'Comment authors' });
  const gitTab = results.getByRole('tab', { name: 'Git commits' });
  const findTab = results.getByRole('tab', { name: 'Find a comment' });
  await page.getByRole('heading', { name: 'Change history', exact: true }).waitFor();
  assert.equal(await ticketsTab.getAttribute('aria-selected'), 'true');
  await results.getByRole('button', { name: 'Pause scan' }).click();
  resume.resolve();
  await results.getByRole('button', { name: 'Resume scan' }).click();
  await results.getByText(/54 of 54 files checked.*Scan complete/).waitFor();
  assert.equal(await page.locator('#view-count').textContent(), '4 tickets');
  assert.equal(await results.getByRole('button', { name: 'QA-345', exact: true }).count(), 0);
  if (process.env.FLOORPLAN_TICKETS_SCREENSHOT) await page.screenshot({ path: process.env.FLOORPLAN_TICKETS_SCREENSHOT, animations: 'disabled' });
  const initialBatches = scanned.length;
  assert.ok(initialBatches >= 2);
  assert.equal(new Set(scanned).size, initialBatches);
  let interrupt = true;
  const breakOnce = async route => {
    const params = new URL(route.request().url()).searchParams;
    if (interrupt && params.get('ticket') === 'QA-234' && params.has('cursor')) {
      interrupt = false;
      return route.fulfill({ status: 503, json: { error: 'Synthetic interruption' } });
    }
    return route.continue();
  };
  await page.route('**/api/change-annotations?**', breakOnce);
  await results.getByRole('button', { name: 'QA-234', exact: true }).click();
  await results.getByText(/Search interrupted.*Synthetic interruption/).waitFor();
  await results.getByRole('button', { name: 'Retry interrupted search' }).click();
  await results.getByText(/632 matching comments for QA-234.*54 of 54 files checked.*Scan complete/).waitFor();
  await page.unroute('**/api/change-annotations?**', breakOnce);
  assert.equal(await results.locator('.history-match').count(), 25);
  await results.getByRole('button', { name: 'Next matches' }).click();
  await results.getByRole('button', { name: /Sample-Cust\.plsql · L29$/ }).waitFor();
  await results.getByRole('button', { name: 'Previous matches' }).click();
  await results.getByRole('button', { name: /Sample-Cust\.plsql · L4$/ }).waitFor();
  await results.getByRole('button', { name: 'Copy context for AI' }).click();
  const drawer = page.getByRole('dialog', { name: 'Copy context for AI' });
  await drawer.getByRole('button', { name: 'Copy to clipboard', exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('#ac-text')?.value.includes('QA-234'));
  assert.match(await drawer.getByLabel('Clipboard preview').inputValue(), /QA-234/);
  assert.equal(await tab.getAttribute('aria-pressed'), 'true');
  if (process.env.FLOORPLAN_TICKET_CONTEXT_SCREENSHOT) {
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: process.env.FLOORPLAN_TICKET_CONTEXT_SCREENSHOT, animations: 'disabled' });
  }
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await ticketsTab.click();
  await results.getByRole('button', { name: 'QA-123', exact: true }).click();
  await results.getByText(/1 matching comment for QA-123.*Scan complete/).waitFor();
  assert.equal(await page.locator('#view-count').textContent(), '1 matching comment');
  assert.equal(await results.getByText(/Other0 QA-1234/).count(), 0);
  await results.getByRole('button', { name: 'Copy context for AI' }).click();
  await page.waitForFunction(() => document.querySelector('#ac-text')?.value.includes('QA-123'));
  assert.match(await drawer.getByLabel('Clipboard preview').inputValue(), /Sample-Cust\.plsql:3/);
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await results.getByText(/1 matching comment for QA-123.*Scan complete/).waitFor();
  assert.equal(await results.getByLabel('History layer').inputValue(), 'Cust');
  assert.equal(await results.getByLabel('Ticket or author').inputValue(), 'QA-123');
  const inputBox = await results.getByLabel('Ticket or author').boundingBox();
  const buttonBox = await results.getByRole('button', { name: 'Search comments' }).boundingBox();
  assert.ok(Math.abs(inputBox.y + inputBox.height - buttonBox.y - buttonBox.height) <= 1, 'Search field and button align.');
  for (const [theme, screenshot] of [['dark', process.env.FLOORPLAN_DARK_COMMENT_SCREENSHOT], ['light', process.env.FLOORPLAN_COMMENT_SCREENSHOT]]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.locator('html[data-theme="' + theme + '"]').waitFor({ state: 'attached' });
    const contrast = await results.locator('.history-match').evaluate(card => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      function rgba(color) {
        context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].map(channel => channel / 255);
      }
      function luminance(rgb) {
        const linear = rgb.slice(0, 3).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      }
      function background(node) {
        const colors = [];
        for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) colors.unshift(rgba(getComputedStyle(ancestor).backgroundColor));
        return colors.reduce((under, over) => under.map((value, i) => value * (1 - over[3]) + over[i] * over[3]), [1, 1, 1]);
      }
      return [...card.querySelectorAll('.history-comment-text, dt, dd, .history-ticket, .history-source-location .link, .layer')].map(node => {
        const text = luminance(rgba(getComputedStyle(node).color)), backdrop = luminance(background(node));
        return (Math.max(text, backdrop) + 0.05) / (Math.min(text, backdrop) + 0.05);
      });
    });
    assert.ok(Math.min(...contrast) >= 4.5, theme + ' theme minimum text contrast is ' + Math.min(...contrast));
    if (screenshot) await page.screenshot({ path: screenshot, animations: 'disabled' });
  }
  await results.getByRole('button', { name: /Sample-Cust\.plsql · L3$/ }).click();
  await page.locator('#source-path').getByText(/Sample-Cust\.plsql · L3/).waitFor();
  await page.getByRole('button', { name: 'Close source' }).click();
  await authorsTab.focus();
  await authorsTab.press('ArrowRight');
  assert.equal(await gitTab.getAttribute('aria-selected'), 'true');
  await gitTab.press('End');
  assert.equal(await findTab.getAttribute('aria-selected'), 'true');
  await findTab.press('Home');
  assert.equal(await ticketsTab.getAttribute('aria-selected'), 'true');
  await authorsTab.click();
  assert.equal(await results.getByLabel('History layer').inputValue(), 'Cust');
  await results.getByText(/1 comment without a named author/).waitFor();
  const authorRows = results.getByRole('tabpanel', { name: 'Comment authors' }).locator('tbody tr');
  assert.equal(await authorRows.count(), 25);
  assert.equal(scanned.length, initialBatches);
  if (process.env.FLOORPLAN_CONTRIBUTORS_SCREENSHOT) {
    await page.evaluate(() => { scrollTo(0, 0); return document.fonts.ready; });
    await page.screenshot({ path: process.env.FLOORPLAN_CONTRIBUTORS_SCREENSHOT, animations: 'disabled' });
  }
  const tabsBox = await gitTab.boundingBox();
  assert.ok(tabsBox.y >= 0 && tabsBox.y + tabsBox.height < 650, 'History tabs should be visible on the first desktop screen.');
  await results.getByRole('button', { name: 'Next authors' }).click();
  assert.ok(await authorRows.count() < 25);
  await results.getByLabel('Find a listed author').fill('Z');
  await results.getByRole('button', { name: 'Z', exact: true }).click();
  assert.equal(await findTab.getAttribute('aria-selected'), 'true');
  assert.equal(await results.getByLabel('History layer').inputValue(), 'Cust');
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
  await results.getByLabel('History layer').selectOption('Core');
  await authorsTab.click();
  await results.getByRole('button', { name: 'CoreFixture' }).waitFor();
  await gitTab.click();
  await results.getByText(/No self-contained Git repository/).waitFor();
  assert.equal(retries, 2);
  await results.getByLabel('History layer').selectOption('all');
  await results.getByLabel('History component').selectOption('SECOND');
  assert.equal(await gitTab.getAttribute('aria-selected'), 'true');
  await authorsTab.click();
  await results.getByRole('button', { name: 'CoreFixture' }).waitFor();
  await results.getByRole('button', { name: 'SecondFixture' }).waitFor();
  assert.match(await results.getByRole('row').filter({ hasText: 'CoreFixture' }).innerText(), /Core, Cust/);
  await gitTab.click();
  await results.getByLabel('Find a Git author').fill('Fixture');
  await results.getByRole('button', { name: 'Git Fixture', exact: true }).click();
  await results.getByText('Changed folders (1)', { exact: true }).click();
  await results.getByText('(Source root)', { exact: true }).waitFor();
  assert.equal(await page.locator('#view-count').textContent(), '1 commit');
  await results.getByText(/Second component change/).waitFor();
  assert.equal(await results.getByText(/Add synthetic change comments/).count(), 0);
  if (process.env.FLOORPLAN_GIT_HISTORY_SCREENSHOT) await page.screenshot({ path: process.env.FLOORPLAN_GIT_HISTORY_SCREENSHOT, animations: 'disabled' });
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
  await results.getByText(/2 matching comments.*Scan complete/).waitFor();
  await results.getByLabel('Include comments also found in the matching Core file').uncheck();
  await results.getByText(/1 matching comment.*Scan complete/).waitFor();
  assert.equal(await results.locator('.history-match').getByText('CoreFixture', { exact: true }).count(), 0);
  await results.getByRole('button', { name: 'Back to change history' }).click();
  await results.getByLabel('History component').selectOption('DEMO');
  await results.getByText('Look up a file', { exact: true }).click();
  await results.getByRole('button', { name: 'Browse files' }).click();
  await results.getByLabel('File history', { exact: true }).fill('Sample');
  await results.locator('.index-picker-rows').getByRole('button', { name: /Sample-Cust/ }).click();
  await results.getByRole('heading', { name: 'Git commits for this file' }).waitFor();
  await results.getByText(/This view follows the current path only/).waitFor();
  await results.getByRole('button', { name: 'Back to change history' }).click();
  assert.equal(await tab.getAttribute('aria-pressed'), 'true');
  await findTab.click();
  await results.getByLabel('Ticket or author').fill('QA-111');
  await results.getByRole('button', { name: 'Search comments' }).click();
  await results.getByText('ticket: QA-111', { exact: true }).waitFor();
  await results.getByRole('button', { name: 'Open ticket QA-111' }).click();
  await results.getByText(/1 matching comment for QA-111.*Scan complete/).waitFor();
  await results.getByRole('button', { name: 'Copy context for AI' }).waitFor();
  await page.getByRole('button', { name: 'Explore', exact: true }).click();
  await page.locator('#search').fill('Sample');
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
  console.log('Change history passed for exact tickets, one scan across tabs, Core/Cust inheritance, scope controls, pause/resume, Git authors and folders, artifact history and mobile navigation.');
} finally {
  await browser?.close();
  app.server.closeAllConnections(); app.server.close();
  await rm(root, { recursive: true, force: true });
}
