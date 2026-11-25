import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeDependencies } from '../ifs/lib/diagnostics.mjs';
import { indexRelease } from '../ifs/lib/index.mjs';

function graph() {
  const files = [], out = [], incoming = [];
  const add = (kind, name, component, layer, members = [], refs) => {
    const id = files.length;
    files.push({ id, kind, name, component, layer, members, refs, line: 1, path: component.toLowerCase() + '/' + name + '.' + kind });
    out.push([]);
    incoming.push([]);
    return id;
  };
  const connect = (source, target, kind, line, extra = {}) => {
    const edge = { source, target, kind, line, name: files[target].name, ...extra };
    out[source].push(edge);
    incoming[target].push(edge);
  };
  const deploy = (component, layer, dependencies) => add('component', component, component, layer, [],
    Object.entries(dependencies).map(([name, qualifier], i) => ({ kind: 'component', name, qualifier, line: i + 2 })));
  const run = scope => analyzeDependencies({ files, out, incoming }, { scope });
  return { add, connect, deploy, run };
}

const member = (kind, name, line, extra = {}) => ({ kind, name, line, ...extra });
const codes = items => items.map(item => [item.code, item.line]);

test('merges deployment profiles and walks transitive STATIC links even when a connection has no graph edge', () => {
  const { add, connect, deploy, run } = graph();
  deploy('SALES', 'Core', { MissingIntermediate: 'STATIC' });
  deploy('MISSINGINTERMEDIATE', 'Core', { Inventory: 'STATIC' });
  deploy('SALES', 'Cust', { Document: 'DYNAMIC', Finance: 'STATIC' });
  const source = add('client', 'Order', 'SALES', 'Cust');
  const inventory = add('fragment', 'InventoryLists', 'INVENTORY', 'Core');
  const finance = add('fragment', 'FinanceLists', 'FINANCE', 'Core');
  const document = add('fragment', 'DocumentLists', 'DOCUMENT', 'Core');
  const project = add('fragment', 'ProjectLists', 'PROJECT', 'Core');
  connect(source, inventory, 'include', 4);
  connect(source, finance, 'include', 5);
  connect(source, document, 'include', 6, { qualifier: 'DOCUMENT' });
  connect(source, project, 'include', 7);
  const issues = run();
  assert.deepEqual(codes(issues[source]), [['CONNECTION_MISSING', 7]]);
  assert.equal(issues[source][0].severity, 'warning');
  assert.deepEqual(issues[source][0].candidates, [project]);
  assert.ok(issues[source][0].evidence.some(e => e.id === project));
});

test('recognizes optional targets through one DYNAMIC edge and a STATIC chain', () => {
  const { add, connect, deploy, run } = graph();
  const profile = deploy('SALES', 'Core', { Inventory: 'DYNAMIC', Finance: 'STATIC' });
  const inventoryProfile = deploy('INVENTORY', 'Core', { Stock: 'STATIC' });
  deploy('FINANCE', 'Core', { Document: 'DYNAMIC' });
  deploy('OTHER', 'Core', { Stock: 'DYNAMIC' });
  const source = add('plsql', 'Order', 'SALES', 'Cust');
  const target = add('plsql', 'Stock', 'STOCK', 'Core');
  const document = add('plsql', 'Document', 'DOCUMENT', 'Core');
  const call = 'Stock_API.Get_Id';
  connect(source, target, 'call', 4, { name: call, guards: ['inventory'] });
  connect(source, target, 'call', 5, { name: call, guards: ['STOCK'] });
  connect(source, target, 'call', 6, { name: call, guards: ['OTHER'] });
  connect(source, target, 'call', 7, { name: call });
  connect(source, document, 'call', 8, { name: 'Document_API.Get_Id', guards: ['DOCUMENT'] });
  const issues = run();
  assert.deepEqual(codes(issues[source]), [
    ['DYNAMIC_NOT_GUARDED', 6], ['DYNAMIC_NOT_GUARDED', 7], ['CONNECTION_MISSING', 8],
  ]);
  assert.deepEqual(issues[source][0].evidence.slice(-2).map(({ id, line }) => [id, line]), [[profile, 2], [inventoryProfile, 2]]);
});

test('restricts Core checks to Core profiles and requires an indexed source profile before drawing conclusions', () => {
  const { add, connect, deploy, run } = graph();
  deploy('SALES', 'Core', {});
  deploy('SALES', 'Cust', { Stock: 'STATIC' });
  const core = add('client', 'Order', 'SALES', 'Core');
  const cust = add('client', 'Order', 'SALES', 'Cust');
  const unknown = add('client', 'Order', 'ARCHIVE', 'Cust');
  const target = add('fragment', 'Stock', 'STOCK', 'Core');
  for (const source of [core, cust, unknown]) connect(source, target, 'include', 3);
  assert.deepEqual(run().flat(), []);
  const all = run('all');
  assert.deepEqual(codes(all[core]), [['CONNECTION_MISSING', 3]]);
  assert.deepEqual(all[cust], []);
  assert.deepEqual(all[unknown], []);
});

test('reports a duplicated definition across distinct units while de-duplicating diamond paths', () => {
  const { add, connect, run } = graph();
  const origin = add('client', 'Order', 'SALES', 'Cust');
  const left = add('fragment', 'Left', 'SALES', 'Core', [
    member('list', 'Items', 12, { depth: 0, section: 'client' }),
    member('command', 'Confirm', 20, { depth: 1, scope: 'page LeftPage' }),
    member('singleton', 'Header', 30, { depth: 0, section: 'projection' }),
    member('command', 'Edit', 40, { depth: 0, definition: false }),
  ]);
  const right = add('fragment', 'Right', 'SALES', 'Core', [
    member('list', 'items', 17, { depth: 0, section: 'client' }),
    member('command', 'Confirm', 27, { depth: 1, scope: 'page RightPage' }),
    member('singleton', 'Header', 37, { depth: 0, section: 'client' }),
    member('command', 'Edit', 47, { depth: 0 }),
  ]);
  const shared = add('fragment', 'Shared', 'SALES', 'Core', [member('list', 'Common', 3)]);
  connect(origin, left, 'include', 4);
  connect(origin, right, 'include', 5);
  connect(left, shared, 'include', 4);
  connect(right, shared, 'include', 4);
  const issues = run();
  assert.equal(issues.flat().length, 1);
  assert.equal(issues[origin][0].code, 'DUPLICATE_DEFINITION');
  assert.equal(issues[origin][0].name.toUpperCase(), 'ITEMS');
  assert.ok(issues[origin][0].evidence.some(e => e.id === left && e.line === 12));
  assert.ok(issues[origin][0].evidence.some(e => e.id === right && e.line === 17));
});

test('finds duplicates introduced under a Core consumer by a Cust fragment layer', () => {
  const { add, connect, run } = graph();
  const origin = add('projection', 'Order', 'SALES', 'Core');
  const left = add('fragment', 'Left', 'SALES', 'Core');
  const leftCust = add('fragment', 'Left', 'SALES', 'Cust');
  const right = add('fragment', 'Right', 'SALES', 'Core', [member('structure', 'Summary', 8)]);
  const added = add('fragment', 'Added', 'SALES', 'Core', [member('structure', 'Summary', 10)]);
  connect(origin, left, 'include', 4);
  connect(origin, right, 'include', 5);
  connect(leftCust, left, 'layers', 1);
  connect(leftCust, added, 'include', 6);
  const issues = run();
  assert.deepEqual(codes(issues[leftCust]), [['DUPLICATE_DEFINITION', 6]]);
  assert.equal(issues[leftCust][0].consumer, origin);
  assert.ok(issues[leftCust][0].evidence.some(e => e.id === added && e.line === 10));
  assert.deepEqual(issues[origin], []);
});

test('distinguishes redeclarations in the same unit from duplicates in included fragments', () => {
  const { add, connect, run } = graph();
  const base = add('client', 'Order', 'SALES', 'Core', [member('list', 'Orders', 5)]);
  const fragment = add('fragment', 'Additional', 'SALES', 'Core', [
    member('list', 'Customer', 10), member('command', 'Purchase', 12),
  ]);
  const custom = add('client', 'Order', 'SALES', 'Cust', [
    member('list', 'Orders', 9), member('list', 'Customer', 15),
    member('command', 'Purchase', 18, { annotation: 'overtake' }),
    member('command', 'Gone', 23, { annotation: 'override' }),
  ]);
  connect(base, fragment, 'include', 3);
  connect(custom, base, 'layers', 1);
  const issues = run();
  assert.deepEqual(codes(issues[custom]).sort((a, b) => a[1] - b[1]), [
    ['MISSING_OVERRIDE', 9], ['DUPLICATE_DEFINITION', 15], ['OVERRIDE_NO_BASE', 23],
  ]);
  assert.equal(issues[custom].find(issue => issue.code === 'MISSING_OVERRIDE').evidence.at(-1).id, base);
  const duplicate = issues[custom].find(issue => issue.code === 'DUPLICATE_DEFINITION');
  assert.ok(duplicate.evidence.some(step => step.id === base && step.line === 3));
  assert.ok(duplicate.evidence.some(step => step.id === fragment && step.line === 10));
});

test('keeps distinct SQL overloads separate and recognizes model-generated methods', () => {
  const { add, connect, run } = graph();
  const entity = add('entity', 'Order', 'SALES', 'Core', [member('attribute', 'CustomerNo', 13)]);
  const base = add('plsql', 'Order', 'SALES', 'Core', [
    member('procedure', 'Update_Order', 5, { signature: 'ID_ IN NUMBER' }),
    member('procedure', 'Update_Order', 8, { signature: 'ID_ IN NUMBER', declaration: true }),
  ]);
  const custom = add('plsql', 'Order', 'SALES', 'Cust', [
    member('procedure', 'Update_Order', 10, { signature: 'ID_ IN VARCHAR2' }),
    member('procedure', 'Update_Order', 16, { signature: 'ID_ IN NUMBER' }),
    member('procedure', 'Insert___', 20, { annotation: 'override' }),
    member('function', 'Get_Customer_No', 25, { annotation: 'override' }),
    member('procedure', 'Gone', 29, { annotation: 'overtake' }),
  ]);
  connect(custom, base, 'layers', 1);
  connect(entity, base, 'implementation', 1);
  const issues = run();
  assert.deepEqual(codes(issues[custom]), [['MISSING_OVERRIDE', 16], ['OVERRIDE_NO_BASE', 29]]);
  assert.equal(issues[custom][0].evidence.at(-1).line, 5);
  assert.equal(issues[custom][1].severity, 'warning');
});

test('allows a pure Cust base and treats a possibly generated projection entity as informational', () => {
  const { add, connect, run } = graph();
  const fragment = add('fragment', 'Shared', 'SALES', 'Cust', [member('action', 'Release', 4)]);
  const pureCust = add('projection', 'Order', 'SALES', 'Cust', [
    member('action', 'Release', 5, { annotation: 'override' }),
    member('entity', 'PossiblyGenerated', 7, { annotation: 'override' }),
  ]);
  connect(pureCust, fragment, 'include', 3);
  const issues = run();
  assert.deepEqual(codes(issues[pureCust]), [['OVERRIDE_NO_BASE', 7]]);
  assert.equal(issues[pureCust][0].severity, 'info');
});

test('finds an include cycle that joins Core and Cust file layers and skips unchanged Core cycles', () => {
  const { add, connect, run } = graph();
  const a = add('fragment', 'A', 'SALES', 'Core');
  const b = add('fragment', 'B', 'SALES', 'Core');
  const c = add('fragment', 'C', 'SALES', 'Core');
  const aCust = add('fragment', 'A', 'SALES', 'Cust');
  const bCust = add('fragment', 'B', 'SALES', 'Cust');
  connect(a, b, 'include', 4);
  connect(b, a, 'include', 4);
  connect(aCust, a, 'layers', 1);
  connect(bCust, b, 'layers', 1);
  connect(aCust, bCust, 'include', 5);
  connect(bCust, c, 'include', 6);
  connect(c, a, 'include', 7);
  const issues = run();
  assert.deepEqual(codes(issues[aCust]), []);
  assert.deepEqual(codes(issues[bCust]), [['CUST_INCLUDE_CYCLE', 6]]);
  assert.deepEqual(issues[bCust][0].evidence.map(({ id, line }) => [id, line]), [[bCust, 6], [c, 7], [a, 4]]);
});

async function writeFixture(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const destination = path.join(root, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
}

test('indexRelease reports the unguarded occurrences in real source while respecting guard branches and annotations', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'floorplan-diagnostics-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const core = path.join(root, 'core'), cust = path.join(root, 'cust');
  await writeFixture(core, {
    'sales/deploy.ini': '[Connections]\nInventory=DYNAMIC\n',
    'inventory/deploy.ini': '[Connections]\nStock=STATIC\n',
    'stock/source/stock/database/StockRules.plsql': 'layer Core;\n\nPROCEDURE Check_Id(id_ IN NUMBER) IS\nBEGIN\n NULL;\nEND Check_Id;\n',
    'stock/model/stock/StockCommon.fragment': 'fragment StockCommon;\ncomponent STOCK;\nlayer Core;\n',
  });
  await writeFixture(cust, {
    'sales/source/sales/database/SalesRules-Cust.plsql': [
      'layer Cust;',
      'PROCEDURE Check_Id(id_ IN NUMBER) IS',
      'BEGIN',
      ' $IF Component_Inventory_SYS.INSTALLED $THEN',
      '  Stock_Rules_API.Check_Id(id_);',
      ' $ELSE',
      '  Stock_Rules_API.Check_Id(id_);',
      ' $END',
      'END Check_Id;',
      '',
      '@DynamicComponentDependency Inventory',
      'PROCEDURE Guarded___(id_ IN NUMBER) IS',
      'BEGIN',
      ' Stock_Rules_API.Check_Id(id_);',
      'END Guarded___;',
      '',
      'PROCEDURE Next_Method___(id_ IN NUMBER) IS',
      'BEGIN',
      ' Stock_Rules_API.Check_Id(id_);',
      'END Next_Method___;',
    ].join('\n'),
    'sales/model/sales/Sale-Cust.client': [
      'client Sale;',
      'component SALES;',
      'layer Cust;',
      '@DynamicComponentDependency Inventory',
      'include fragment StockCommon;',
    ].join('\n'),
  });
  const index = await indexRelease({ label: 'synthetic', core, cust });
  const source = index.files.find(file => file.name === 'SalesRules');
  const target = index.files.find(file => file.name === 'StockRules');
  const client = index.files.find(file => file.name === 'Sale');
  assert.deepEqual(codes(index.issues[source.id]), [['DYNAMIC_NOT_GUARDED', 7], ['DYNAMIC_NOT_GUARDED', 19]]);
  assert.ok(index.issues[source.id][0].evidence.some(e => e.id === target.id && e.line === 3));
  assert.deepEqual(index.issues[client.id], []);
  assert.ok(index.out[client.id].some(edge => edge.kind === 'include'));
});

test('handles cycles in static deployment metadata and suppresses optional checks when a STATIC path also exists', () => {
  const { add, connect, deploy, run } = graph();
  deploy('SALES', 'Core', { Warehouse: 'DYNAMIC', Inventory: 'STATIC' });
  deploy('INVENTORY', 'Core', { Sales: 'STATIC', Warehouse: 'STATIC' });
  const source = add('plsql', 'SalesRules', 'SALES', 'Cust');
  const target = add('plsql', 'WarehouseRules', 'WAREHOUSE', 'Core');
  connect(source, target, 'call', 7, { name: 'Warehouse_Rules_API.Check' });
  assert.deepEqual(run()[source], []);
});

test('reports baseline collisions only in the Core scope if a Cust consumer preserves them unchanged', () => {
  const { add, connect, run } = graph();
  const origin = add('projection', 'Order', 'SALES', 'Core');
  const custom = add('projection', 'Order', 'SALES', 'Cust');
  const left = add('fragment', 'Left', 'SALES', 'Core', [member('action', 'Release', 10)]);
  const right = add('fragment', 'Right', 'SALES', 'Core', [member('action', 'Release', 9)]);
  connect(origin, left, 'include', 3);
  connect(origin, right, 'include', 4);
  assert.deepEqual(run().flat(), []);
  assert.deepEqual(codes(run('core')[origin]), [['DUPLICATE_DEFINITION', 1]]);
  assert.deepEqual(run('all')[custom], []);
});

test('bound projection operations collide only if both fragments extend the same parent scope', () => {
  const { add, connect, run } = graph();
  const origin = add('projection', 'OrderHandling', 'SALES', 'Cust', [member('action', 'Release', 6)]);
  const left = add('fragment', 'Left', 'SALES', 'Core', [
    member('action', 'Release', 8, { depth: 1, scope: 'entity:Order' }),
    member('action', 'Process', 9, { depth: 1, scope: 'entity:Order' }),
  ]);
  const right = add('fragment', 'Right', 'SALES', 'Core', [
    member('action', 'Release', 10, { depth: 1, scope: 'entity:ORDER' }),
    member('action', 'Process', 12, { depth: 1, scope: 'entity:Other' }),
  ]);
  connect(origin, left, 'include', 3);
  connect(origin, right, 'include', 4);
  const issues = run()[origin];
  assert.deepEqual(issues.map(issue => [issue.code, issue.name]), [['DUPLICATE_DEFINITION', 'Release']]);
  assert.ok(issues[0].evidence.some(e => e.id === left && e.line === 8));
  assert.ok(issues[0].evidence.some(e => e.id === right && e.line === 10));
});

test('indexRelease uses parsed nesting for bound projection operations', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'floorplan-diagnostics-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const core = path.join(root, 'core'), cust = path.join(root, 'cust');
  const fragment = (name, entity) => [
    'fragment ' + name + ';', 'component SALES;', 'layer Core;',
    '--------------------- PROJECTION FRAGMENTS ---------------------', '@Override',
    'entity ' + entity + ' {', '  action Release;', '}',
  ].join('\n');
  await writeFixture(core, {
    'sales/model/sales/Left.fragment': fragment('Left', 'SalesOrder'),
    'sales/model/sales/Right.fragment': fragment('Right', 'SalesOrder'),
    'sales/model/sales/Unrelated.fragment': fragment('Unrelated', 'ReturnOrder'),
  });
  await writeFixture(cust, {
    'sales/model/sales/OrderHandling-Cust.projection': [
      'projection OrderHandling;', 'component SALES;', 'layer Cust;',
      'include fragment Left;', 'include fragment Right;', 'include fragment Unrelated;', 'action Release;',
    ].join('\n'),
  });
  const index = await indexRelease({ label: 'scoped', core, cust });
  const projection = index.files.find(file => file.name === 'OrderHandling');
  const collisions = index.issues[projection.id].filter(issue => issue.code === 'DUPLICATE_DEFINITION');
  assert.equal(collisions.length, 1);
  assert.deepEqual(collisions[0].candidates.map(id => index.files[id].name).sort(), ['Left', 'Right']);
  assert.match(collisions[0].reason, /under entity SalesOrder/);
});

test('accepts a bound operation that extends a declaration under an overridden entity', () => {
  const { add, connect, run } = graph();
  const origin = add('projection', 'OrderHandling', 'SALES', 'Cust', [
    member('entity', 'Order', 6, { depth: 0, endLine: 9, annotation: 'override' }),
    member('action', 'Release', 7, { depth: 1, scope: 'entity:Order' }),
  ]);
  const fragment = add('fragment', 'SharedOrders', 'SALES', 'Cust', [
    member('entity', 'Order', 11, { depth: 0, endLine: 16 }),
    member('action', 'Release', 13, { depth: 1, scope: 'entity:Order' }),
  ]);
  connect(origin, fragment, 'include', 3);
  assert.deepEqual(run().flat(), []);
});

test('checks named commands within their datasource and ignores command references', () => {
  const { add, connect, run } = graph();
  const origin = add('client', 'Orders', 'SALES', 'Cust');
  const left = add('fragment', 'OrderCommands', 'SALES', 'Core', [
    member('command', 'Apply', 7, { signature: 'FOR ORDER' }),
    member('command', 'Confirm', 9, { signature: 'FOR ORDER' }),
    member('command', 'See', 11, { reference: true }),
  ]);
  const right = add('fragment', 'ReturnCommands', 'SALES', 'Core', [
    member('command', 'Apply', 7, { signature: 'FOR RETURNORDER' }),
    member('command', 'Confirm', 9, { signature: 'FOR ORDER' }),
    member('command', 'See', 11),
  ]);
  connect(origin, left, 'include', 3);
  connect(origin, right, 'include', 4);
  const issues = run()[origin];
  assert.deepEqual(issues.map(issue => [issue.code, issue.name]), [['DUPLICATE_DEFINITION', 'Confirm']]);
  assert.ok(issues[0].evidence.some(step => step.id === origin && step.line === 3));
  assert.ok(issues[0].evidence.some(step => step.id === origin && step.line === 4));
});

test('accepts an override of generated code for a pure Cust model even when the getter source is absent', () => {
  const { add, run } = graph();
  add('entity', 'CustOrder', 'SALES', 'Cust');
  const custom = add('plsql', 'CustOrder', 'SALES', 'Cust', [
    member('function', 'Get_External_Reference', 10, { annotation: 'override' }),
  ]);
  assert.deepEqual(run()[custom], []);
});

test('the ordinary fragment cycle finding includes the path and anchors the actionable Cust include', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'floorplan-diagnostics-cycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const core = path.join(root, 'core'), cust = path.join(root, 'cust');
  await writeFixture(core, { 'sales/model/sales/A.fragment': 'fragment A;\ncomponent SALES;\nlayer Core;' });
  await writeFixture(cust, {
    'sales/model/sales/A-Cust.fragment': 'fragment A;\ncomponent SALES;\nlayer Cust;\ninclude fragment B;',
    'sales/model/sales/B-Cust.fragment': 'fragment B;\ncomponent SALES;\nlayer Cust;\ninclude fragment A;',
  });
  const index = await indexRelease({ label: 'cycle', core, cust });
  const start = index.files.find(file => file.name === 'A' && file.layer === 'Cust');
  const other = index.files.find(file => file.name === 'B');
  const found = index.issues.flatMap((issues, id) => issues.filter(issue => issue.code.includes('INCLUDE_CYCLE'))
    .map(issue => ({ ...issue, id })));
  assert.equal(found.length, 1);
  assert.equal(found[0].id, start.id);
  assert.equal(found[0].severity, 'error');
  assert.equal(found[0].line, 4);
  assert.deepEqual(found[0].evidence.map(step => [step.id, step.line]), [[start.id, 4], [other.id, 4]]);
});
