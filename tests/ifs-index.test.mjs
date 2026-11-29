import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, writeFile, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexRelease } from '../ifs/lib/index.mjs';
import { compareReleases, impact, searchArtifacts, shortestPath } from '../ifs/lib/queries.mjs';
import { cacheDirectory } from '../ifs/lib/cache.mjs';

async function fixture(t, files) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'floorplan-ifs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return root;
}

const model = (type, name, component, contents, layer = 'Core') =>
  [type + ' ' + name + ';', 'component ' + component + ';', 'layer ' + layer + ';', contents].join('\n');

test('cache overlap is rejected before creating directories through a source alias', async t => {
  const workspace = await fixture(t, { 'sources/deploy.ini': '[Connections]\n' });
  const source = path.join(workspace, 'sources');
  const alias = path.join(workspace, 'short');
  await symlink(source, alias, 'junction');
  await assert.rejects(cacheDirectory(path.join(alias, 'cache', 'nested'), [alias]), { code: 'CACHE_OVERLAP' });
  assert.deepEqual(await readdir(source), ['deploy.ini']);
});

test('IFS graph preserves Core/Cust visibility, qualified evidence and unresolved names', async (t) => {
  const core = await fixture(t, {
    'sales/deploy.ini': '[Connections]\nINV=STATIC\n',
    'sales/model/sales/Orders.client': model('client', 'Orders', 'SALES', 'projection OrderHandling;\n-- include fragment Fake;\npage Orders using OrderSet;'),
    'sales/model/sales/OrderHandling.projection': model('projection', 'OrderHandling', 'SALES', 'entityset OrderSet for StockItem;\ninclude fragment OnlyCust;\ninclude fragment Shared;\naction ReleaseOrder;'),
    'sales/source/sales/OrderHandling.plsvc': 'layer Core;\nPROCEDURE Release_Order___ IS\nBEGIN\n Stock_Item_API.Do_Work(1);\nEND;',
    'inv/model/inv/StockItem.entity': '<ENTITY><NAME>StockItem</NAME><COMPONENT>INV</COMPONENT></ENTITY>',
    'inv/source/inv/database/StockItem.plsql': "layer Core;\nPROCEDURE Do_Work(id_ IN NUMBER) IS\nBEGIN\n log(q'[Fake_API.Run(1);]');\nEND;",
    'inv/model/inv/Shared.fragment': model('fragment', 'Shared', 'INV', ''),
    'fin/model/fin/Shared.fragment': model('fragment', 'Shared', 'FIN', ''),
  });
  const cust = await fixture(t, {
    'sales/model/sales/OnlyCust-Cust.fragment': model('fragment', 'OnlyCust', 'SALES', '', 'Cust'),
    'sales/model/sales/Orders-Cust.client': model('client', 'Orders', 'SALES', '@DynamicComponentDependency INV\ninclude fragment Shared;', 'Cust'),
  });
  const index = await indexRelease({ label: 'new', core, cust });
  const find = (q, layer) => searchArtifacts(index, { q, layer }).items[0];
  const client = find('Orders.client', 'Core');
  const projection = find('OrderHandling.projection', 'Core');
  const service = find('OrderHandling.plsvc', 'Core');
  const api = find('StockItem.plsql', 'Core');
  const custom = find('Orders-Cust.client', 'Cust');
  assert.deepEqual(shortestPath(index, client.id, api.id).nodes, [client.id, projection.id, service.id, api.id]);
  assert.ok(index.out[client.id].some(e => e.kind === 'binding' && e.line === 6 && e.name === 'OrderSet'));
  assert.ok(index.out[service.id].some(e => e.kind === 'call' && e.target === api.id && e.line === 4));
  assert.ok(index.out[custom.id].some(e => e.kind === 'layers' && e.target === client.id));
  assert.ok(index.out[custom.id].some(e => e.name === 'Shared' && index.files[e.target].component === 'INV'));
  assert.ok(index.issues[projection.id].some(i => i.name === 'OnlyCust' && i.code === 'UNRESOLVED'));
  assert.ok(index.issues[projection.id].some(i => i.name === 'Shared' && i.code === 'AMBIGUOUS'));
  assert.deepEqual(index.issues[api.id], []);
  assert.ok(impact(index, api.id, { direction: 'incoming', depth: 5 }).nodes.some(n => n.id === client.id));
});

test('IFS release comparison distinguishes changed override signatures and newly unresolved dependencies', async (t) => {
  const core = (type, target) => ({
    'sales/source/sales/Order.plsql': 'layer Core;\nPROCEDURE Post(id_ IN ' + type + ') IS\nBEGIN NULL; END;',
    ...(target ? { 'sales/model/sales/Extra.fragment': model('fragment', 'Extra', 'SALES', '') } : {}),
  });
  const oldCore = await fixture(t, core('NUMBER', true));
  const newCore = await fixture(t, core('VARCHAR2', false));
  const cust = await fixture(t, {
    'sales/source/sales/Order-Cust.plsql': 'layer Cust;\n@Override\nPROCEDURE Post(id_ IN NUMBER) IS\nBEGIN super(id_); END;',
    'sales/model/sales/ExtraView-Cust.client': model('client', 'ExtraView', 'SALES', 'include fragment Extra;', 'Cust'),
  });
  const before = await indexRelease({ label: 'old', core: oldCore, cust });
  const after = await indexRelease({ label: 'new', core: newCore, cust });
  const changes = compareReleases(before, after);
  assert.ok(changes.items.some(c => c.status === 'removed' && c.kind === 'fragment'));
  assert.ok(changes.items.some(c => c.status === 'modified' && c.layer === 'Core'));
  assert.ok(changes.risks.some(r => r.code === 'OVERRIDE_SIGNATURE_CHANGED' && r.member === 'Post'));
  assert.ok(changes.risks.some(r => r.code === 'DEPENDENCY_LOST' && r.member === 'Extra'));
});

test('IFS traversal skips directory links and rejects overlapping inputs', async (t) => {
  const core = await fixture(t, { 'sales/model/sales/Root.fragment': model('fragment', 'Root', 'SALES', '') });
  const external = await fixture(t, { 'Other.fragment': model('fragment', 'Other', 'OTHER', '') });
  await symlink(external, path.join(core, 'linked'), 'junction');
  await assert.rejects(indexRelease({ label: 'x', core, cust: path.join(core, 'sales') }), /overlap/i);
  const index = await indexRelease({ label: 'x', core });
  assert.equal(index.files.length, 1);
  assert.equal(index.stats.skippedLinks, 1);
});

test('IFS indexes XML enumeration names, mobile clients, test projections and SQL CTE scope', async t => {
  const root = await fixture(t, {
    'demo/model/demo/Items.client': model('client', 'Items', 'DEMO', 'projection ItemHandling;'),
    'demo/model/demo/ItemHandling.projection': model('projection', 'ItemHandling', 'DEMO', 'entity Alias using Item { }'),
    'demo/model/demo/Item.entity': '<ENTITY><NAME>Item</NAME><COMPONENT>DEMO</COMPONENT><ATTRIBUTE><NAME>Status</NAME><ENUMERATION_NAME>ItemStatus</ENUMERATION_NAME></ATTRIBUTE></ENTITY>',
    'demo/model/demo/ItemStatus.enumeration': '<ENUMERATION><NAME>ItemStatus</NAME><COMPONENT>DEMO</COMPONENT></ENUMERATION>',
    'demo/model/demo/Mobile.app': 'appname Mobile;\ncomponent DEMO;\nlayer Core;\nclientmodel Items;',
    'demo/inttst/Demo.mkd': '# Test\nGet ItemHandling.svc/ItemSet INTO result',
    'demo/source/demo/Query.sql': 'WITH Item AS (SELECT * FROM Item_TAB) SELECT * FROM Item;',
  });
  const index = await indexRelease({ label: 'current', core: root });
  const links = name => index.out[index.files.find(f => f.name === name).id].map(e => [e.kind, e.name]);
  assert.deepEqual(links('Item'), [['enumeration', 'ItemStatus']]);
  assert.deepEqual(links('ItemHandling'), [['entity', 'Item']]);
  assert.deepEqual(links('Mobile'), [['client', 'Items']]);
  assert.deepEqual(links('Demo'), [['rest-test', 'ItemHandling']]);
  assert.deepEqual(links('Query'), [['read', 'Item_TAB']]);
});

test('IFS incremental cache is external, reuses stable files and invalidates changed ones', async t => {
  const root = await fixture(t, { 'Item.entity': '<ENTITY><NAME>Item</NAME></ENTITY>' });
  const cacheDir = await fixture(t, {});
  const opts = { label: 'current', core: root, cacheDir };
  await assert.rejects(indexRelease({ ...opts, cacheDir: path.join(root, 'Forbidden') }), /outside/i);
  assert.deepEqual(await readdir(root), ['Item.entity']);
  assert.equal((await indexRelease(opts)).stats.reused, 0);
  assert.equal((await indexRelease(opts)).stats.reused, 1);
  await writeFile(path.join(root, 'Item.entity'), '<ENTITY><NAME>AlteredItem</NAME></ENTITY>');
  const changed = await indexRelease(opts);
  assert.equal(changed.stats.reused, 0);
  assert.equal(changed.files[0].name, 'AlteredItem');
  await writeFile(path.join(cacheDir, (await readdir(cacheDir))[0]), 'incomplete');
  const recovery = await indexRelease(opts);
  assert.equal(recovery.stats.reused, 0);
  assert.equal(recovery.stats.cacheWriteFailed, undefined);
});

test('IFS annotation scan handles long stacks and stops at intervening syntax', async t => {
  const stack = '@UncheckedAccess\n'.repeat(24) + '@Override\n';
  const core = await fixture(t, { 'Stack.plsql': 'layer Core;\n' + stack +
    'PROCEDURE First IS BEGIN NULL; END;\nPROCEDURE Second IS BEGIN NULL; END;' });
  const result = await indexRelease({ label: 'current', core });
  assert.deepEqual(result.files[0].members.map(m => [m.name, m.annotation]), [['First', 'override'], ['Second', undefined]]);
});
