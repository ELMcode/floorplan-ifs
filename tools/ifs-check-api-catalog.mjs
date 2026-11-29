// Browser smoke test for the source catalog and observed IFS service links.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkbench } from '../ifs/lib/server.mjs';

const { chromium } = await import(process.env.FLOORPLAN_PLAYWRIGHT ?
  pathToFileURL(process.env.FLOORPLAN_PLAYWRIGHT).href : 'playwright');
const folder = await mkdtemp(path.join(tmpdir(), 'ifs-api-catalog-'));
const core = path.join(folder, 'core');
const cust = path.join(folder, 'cust');
const app = createWorkbench([{ label: '25.2.6', core, cust }], {
  discoverStudio: async () => ({}), discoverDesktopStudio: async () => undefined,
});
let browser;
try {
  await Promise.all([mkdir(core), mkdir(cust)]);
  await Promise.all([
    writeFile(path.join(core, 'Orders.projection'), 'projection Orders;\ncomponent DEMO;\nlayer Core;\ncategory Integration, Users;\napiclass Premium;\nfunction Resolve Text;'),
    writeFile(path.join(core, 'OrdersExtra.projection'), 'projection OrdersExtra;\ncomponent DEMO;\nlayer Core;\ncategory Users;'),
    writeFile(path.join(cust, 'Orders-Cust.projection'), 'projection Orders;\ncomponent DEMO;\nlayer Cust;'),
    writeFile(path.join(core, 'Orders.client'), 'client Orders;\ncomponent DEMO;\nlayer Core;\nprojection Orders;\npage OrderMain using Orders;'),
    writeFile(path.join(core, 'Orders.plsql'), 'FUNCTION Resolve RETURN VARCHAR2 IS BEGIN RETURN NULL; END Resolve;'),
    writeFile(path.join(core, 'Order.entity'), '<ENTITY><NAME>Order</NAME><COMPONENT>DEMO</COMPONENT></ENTITY>'),
    writeFile(path.join(core, 'OutboundOrders.outbound'), 'outbound OutboundOrders;\ncomponent DEMO;\nlayer Core;\nmethod SendOrder {\n}'),
  ]);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  await app.refresh();
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({ executablePath: process.env.FLOORPLAN_BROWSER });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const external = [], errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const address = route.request().url();
    if (new URL(address).origin === origin) { requests.push(address); return route.continue(); }
    external.push(address);
    return route.abort();
  });
  await page.goto(origin + '/?view=screens');
  const results = page.locator('#results');
  const orders = results.getByRole('button', { name: 'Orders', exact: true });
  const browse = results.getByRole('combobox', { name: 'Browse' });
  await orders.last().waitFor();
  assert.equal(await orders.count(), 2);
  await results.getByRole('combobox', { name: 'Source category' }).selectOption('Integration');
  await results.getByText('1–1 of 1', { exact: true }).waitFor();
  assert.equal(await orders.count(), 1);
  await results.getByText('IFS documentation and browser tools', { exact: true }).click();
  assert.match(await results.getByRole('link', { name: 'OpenAPI guide', exact: true }).getAttribute('href'), /\/25r2\//);
  await results.getByText('Find source from an IFS request URL', { exact: true }).click();
  const field = results.getByRole('textbox', { name: 'IFS service or request URL' });
  const service = 'https://cfg.example.test/int/ifsapplications/projection/v1/Orders.svc';
  await field.fill(service + '/OrderSet(42)?token=private-token');
  await results.getByRole('button', { name: 'Find indexed source' }).click();
  await results.getByText('1–2 of 2', { exact: true }).waitFor();
  assert.equal(await orders.count(), 2);
  assert.equal(await results.getByRole('button', { name: 'OrdersExtra', exact: true }).count(), 0);
  assert.ok(requests.some(address => new URL(address).searchParams.get('q') === 'Orders.svc'));
  assert.ok(requests.every(address => !/private-token|cfg\.example\.test/.test(address)));
  await results.getByRole('row').filter({ hasText: 'Premium' }).getByRole('button', { name: 'Orders' }).click();
  const detail = page.locator('#detail');
  assert.equal(await detail.getByRole('link', { name: 'OpenAPI v3 JSON' }).getAttribute('href'), service + '/$openapi');
  assert.equal(await detail.getByRole('link', { name: 'OpenAPI v2 JSON' }).getAttribute('href'), service + '/$openapi?V2');
  assert.equal(await detail.getByRole('link', { name: 'OData metadata XML' }).getAttribute('href'), service + '/$metadata');
  await detail.getByRole('textbox', { name: 'IFS service or request URL' }).fill(service.replace('Orders.svc', 'Other.svc'));
  await detail.getByText(/This URL identifies a different service/).waitFor();
  assert.equal(await detail.getByRole('link', { name: 'OpenAPI v3 JSON' }).count(), 0);
  await detail.getByRole('button', { name: 'Back to screens & api' }).click();
  await page.locator('#search').fill('Resolve');
  await browse.selectOption('function');
  await results.getByRole('button', { name: 'Resolve', exact: true }).waitFor();
  assert.equal(await results.getByRole('button', { name: 'Resolve', exact: true }).count(), 1);
  await page.locator('#search').fill('');
  await browse.selectOption('page');
  await results.getByRole('button', { name: 'OrderMain', exact: true }).waitFor();
  await browse.selectOption('entity');
  await results.getByRole('button', { name: 'Order', exact: true }).waitFor();
  await browse.selectOption('outbound');
  await results.getByRole('button', { name: 'OutboundOrders', exact: true }).click();
  await detail.getByRole('tab', { name: /Declarations/ }).click();
  await detail.getByRole('button', { name: 'SendOrder', exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('Projection catalog, source filters, observed URL lookup, contract links, declaration scoping, outbound methods, and mobile layout passed.');
} finally {
  await browser?.close();
  app.server.closeAllConnections();
  app.server.close();
  await rm(folder, { recursive: true, force: true });
}
