// Optional browser smoke test. Point FLOORPLAN_PLAYWRIGHT at a local Playwright ESM entry if needed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorkbench } from '../ifs/lib/server.mjs';

const { chromium } = await import(process.env.FLOORPLAN_PLAYWRIGHT ?
  pathToFileURL(process.env.FLOORPLAN_PLAYWRIGHT).href : 'playwright');
const fixture = new URL('../tests/fixtures/ifs-metadata/', import.meta.url);
const xml = await readFile(new URL('AuditHandling.edmx', fixture), 'utf8');
const app = createWorkbench([{ label: 'Demo', core: fileURLToPath(fixture) }], {
  discoverStudio: () => ({}), discoverDesktopStudio: () => undefined,
});
let browser;
try {
  await app.refresh();
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({ executablePath: process.env.FLOORPLAN_BROWSER });
  const page = await browser.newPage();
  const requests = [], external = [];
  await page.route('**/*', route => {
    const address = new URL(route.request().url());
    requests.push([route.request().method(), address.pathname]);
    if (address.origin !== origin) { external.push(address.origin); return route.abort(); }
    return route.continue();
  });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Explore', exact: true }).click();
  await page.getByRole('button', { name: 'AuditHandling.projection', exact: true }).click();
  await page.getByRole('tab', { name: 'Tools' }).click();
  await page.getByText('Compare projection with OData metadata', { exact: true }).click();
  const panel = page.locator('details').filter({ has: page.getByLabel('Saved OData metadata XML') });
  const picker = panel.getByLabel('Saved OData metadata XML');
  const result = panel.locator('[aria-live]');
  let imports = 0, statePolls = 0;
  async function check(document, expected) {
    requests.length = 0;
    await picker.setInputFiles({ name: 'export.xml', mimeType: 'application/xml', buffer: Buffer.from(document) });
    await result.getByText(expected, { exact: false }).first().waitFor();
    assert.deepEqual(requests.filter(([method, route]) => method !== 'GET' || route !== '/api/state'), []);
    imports++;
    statePolls += requests.length;
  }
  await check(xml, 'Set and type match');
  const rows = panel.locator('tbody tr');
  assert.equal(await rows.count(), 5);
  for (const [index, expected] of ['Set and type match', 'Set and type match', 'Set present · type differs',
    'Set present · type unverified', 'Absent from this export'].entries()) {
    assert.equal(await rows.nth(index).locator('td').nth(3).textContent(), expected);
  }
  if (process.env.FLOORPLAN_METADATA_SCREENSHOT) await panel.screenshot({ path: process.env.FLOORPLAN_METADATA_SCREENSHOT });
  await check(xml.replaceAll('IfsApp.AuditHandling', 'IfsApp.OtherHandling'), 'Different service');
  await check(xml.replaceAll('IfsApp.AuditHandling', 'Example.Tenant'), 'Service identity is unverified');
  await check(xml.replace('<EntityType Name="ExternalItem">', '<EntityContainer Name="Other"/><EntityType Name="ExternalItem">'),
    'exactly one entity container');
  await check(xml.replace('Alias="Shared"', 'Alias="Self"'), 'overlapping namespaces');
  await check(xml.replace('Alias="Example"', 'Alias="Self"'), 'conflicting schema alias');
  await check(xml.replace('<EntitySet Name="Audits"', '<EntitySet xmlns="urn:other" Name="Audits"'), 'unexpected XML namespace');
  await check(xml.replace('Name="Archives"', 'Name="Audits"'), 'same entity set');
  await check(xml.replace('Version="4.0"', 'Version="3.0"'), 'OData v4 EDMX');
  await check(xml.slice(0, -30), 'XML is malformed');
  await check('<!DOCTYPE root SYSTEM "https://example.invalid/test"><root/>', 'without a DTD');
  assert.equal(await rows.count(), 0);
  await check(xml, 'Set and type match');
  const source = page.waitForResponse(r => r.url().includes('/api/source?') && new URL(r.url()).searchParams.get('line') === '7');
  await rows.nth(2).getByRole('button', { name: 'L7' }).click();
  const excerpt = await (await source).json();
  assert.equal(excerpt.lines[excerpt.line - excerpt.start], 'entityset Cases for CaseRecord;');
  assert.deepEqual(external, []);
  console.log(imports + ' local EDMX imports, zero import or external requests, ' + statePolls +
    ' independent workbench state polls during import. Source link opened line 7.');
} finally {
  await browser?.close();
  app.server.close();
  app.server.closeAllConnections();
}
