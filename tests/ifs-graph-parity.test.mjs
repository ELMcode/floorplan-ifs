import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexRelease, readSource } from '../ifs/lib/index.mjs';
import { inspectObject, objectImpact, searchSymbols } from '../ifs/lib/symbols.mjs';
import { indexedTrace } from '../ifs/lib/indexed-trace.mjs';

async function release(t, source, custom) {
  const root = await mkdtemp(path.join(tmpdir(), 'floorplan-object-graph-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function write(folder, files) {
    const base = path.join(root, folder);
    await mkdir(base);
    for (const [name, text] of Object.entries(files)) {
      const full = path.join(base, 'stock', name);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, text);
    }
    return base;
  }
  const core = await write('core', source);
  const cust = custom && await write('cust', custom);
  return indexRelease({ label: 'synthetic', core, cust, workers: 0 });
}

const source = (...lines) => lines.join('\n');
const symbol = (index, q, layer, kind) => searchSymbols(index, { q, layer, kind }).items.find(
  item => item.name.toUpperCase() === q.split('.').at(-1).toUpperCase());

test('projects effective Cust invocation while keeping the physical Core dependency and its reverse edge', async t => {
  const index = await release(t, {
    'source/stock/StockTask.plsql': source(
      'layer Core;',
      'PROCEDURE Validate___ IS',
      'BEGIN',
      ' NULL;',
      'END Validate___;',
      'PROCEDURE Release__ IS',
      'BEGIN',
      ' Validate___();',
      'END Release__;',
    ),
  }, {
    'source/stock/StockTask-Cust.plsql': source(
      'layer Cust;',
      '@Override',
      'PROCEDURE Validate___ IS',
      'BEGIN',
      ' super();',
      'END Validate___;',
    ),
  });
  const releaseMethod = symbol(index, 'StockTask.Release__', 'Core');
  const lower = symbol(index, 'StockTask.Validate___', 'Core');
  const overlay = symbol(index, 'StockTask.Validate___', 'Cust');
  const body = (await readSource(index, releaseMethod.id)).toString('utf8');
  const resolved = execution => indexedTrace(index, releaseMethod.id, body, { line: releaseMethod.line, execution })
    .rows.find(row => row.kind === 'call').targets;
  assert.deepEqual(resolved('source').map(target => target.id), [lower.id]);
  assert.deepEqual(resolved('effective').map(target => [target.id, target.baselineTarget]), [[overlay.id, lower.ref]]);
  assert.ok(searchSymbols(index, { q: 'STOCK_TASK_API', routines: '1' }).items.some(m => m.ref === releaseMethod.ref));
  const physical = index.out[releaseMethod.id].find(edge => edge.kind === 'local-call');
  assert.equal(physical.target, lower.id);
  assert.equal(physical.targetMember, lower.member);
  assert.equal(inspectObject(index, releaseMethod.ref, { direction: 'outgoing' }).items[0].to, lower.ref);

  const graph = objectImpact(index, releaseMethod.ref, { direction: 'outgoing', depth: 5, execution: 'effective' });
  assert.ok(graph.links.some(edge => edge.from === releaseMethod.ref && edge.to === overlay.ref &&
    edge.baselineTarget === lower.ref && edge.line === 8));
  assert.ok(graph.links.some(edge => edge.from === overlay.ref && edge.to === lower.ref && edge.kind === 'overrides'));
  assert.ok(!graph.links.some(edge => edge.from === lower.ref && edge.to === overlay.ref));
  assert.ok(inspectObject(index, overlay.ref, { direction: 'incoming', execution: 'effective' }).items
    .some(edge => edge.from === releaseMethod.ref));
  assert.ok(!inspectObject(index, lower.ref, { direction: 'incoming', execution: 'effective' }).items
    .some(edge => edge.from === releaseMethod.ref));
});

test('links named views, generated tables and usage-only relations with their evidence lines', async t => {
  const index = await release(t, {
    'model/stock/StockItem.entity': source(
      '<ENTITY><NAME>StockItem</NAME><COMPONENT>STOCK</COMPONENT>',
      '<DB_VIEW_NAME>ITEM_INFO</DB_VIEW_NAME>',
      '<DB_TABLE_NAME>STOCK_ITEM_TAB</DB_TABLE_NAME>',
      '</ENTITY>',
    ),
    'source/stock/StockItem.views': source('layer Core;', 'VIEW ITEM_SUMMARY AS', ' SELECT item_no FROM item_info;'),
    'source/stock/StockItem.plsql': source(
      'layer Core;',
      'PROCEDURE Refresh__ IS',
      '  saved_ NUMBER;',
      'BEGIN',
      ' SELECT item_no INTO saved_ FROM item_summary;',
      ' SELECT item_no INTO saved_ FROM archive_item_tab;',
      'END Refresh__;',
    ),
  });
  const method = symbol(index, 'StockItem.Refresh__', 'Core');
  const graph = objectImpact(index, method.ref, { direction: 'outgoing', depth: 5 });
  const nodes = new Map(graph.nodes.map(item => [item.name, item]));
  assert.deepEqual(['ITEM_SUMMARY', 'ITEM_INFO', 'STOCK_ITEM_TAB', 'ARCHIVE_ITEM_TAB']
    .map(name => [nodes.get(name)?.kind, nodes.get(name)?.line, nodes.get(name)?.usageOnly]), [
    ['view', 2, undefined], ['view', 2, undefined], ['table', 3, undefined], ['table', 6, true],
  ]);
  assert.ok(graph.links.some(edge => edge.from === nodes.get('ITEM_SUMMARY').ref && edge.to === nodes.get('ITEM_INFO').ref));
  assert.ok(graph.links.some(edge => edge.from === nodes.get('ITEM_INFO').ref && edge.to === nodes.get('STOCK_ITEM_TAB').ref &&
    edge.line === 3));
  assert.equal(symbol(index, 'ITEM_INFO', 'Core', 'view')?.ref, nodes.get('ITEM_INFO').ref);
});

test('links a pure Cust override to its included entity and inherited bound operation', async t => {
  const index = await release(t, {}, {
    'model/stock/SharedData-Cust.fragment': source(
      'fragment SharedData;', 'component STOCK;', 'layer Cust;',
      '---------------------- PROJECTION FRAGMENTS ----------------------',
      'entity StockData {', ' action Recount;', '}',
    ),
    'model/stock/StockHandling-Cust.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Cust;', 'include fragment SharedData;',
      '@Override', 'entity StockData {', ' action Recount;', ' action Export;', '}',
    ),
  });
  const projection = symbol(index, 'StockHandling.StockData', 'Cust', 'entity');
  const graph = objectImpact(index, projection.ref, { direction: 'outgoing', depth: 3 });
  const layerEdges = graph.links.filter(edge => edge.kind === 'overrides');
  assert.deepEqual(layerEdges.map(edge => [edge.name, edge.other.artifact, edge.other.line]), [
    ['StockData', 'SharedData', 5], ['Recount', 'SharedData', 6],
  ]);
  assert.ok(graph.links.some(edge => edge.kind === 'contains' && edge.other.name === 'Export'));
  const operation = symbol(index, 'StockHandling.Recount', 'Cust', 'action');
  assert.ok(inspectObject(index, operation.ref, { direction: 'outgoing' }).items.some(
    edge => edge.kind === 'binding' && edge.to === projection.ref));
});

test('resolves a generated getter and an authored overload by known argument count', async t => {
  const index = await release(t, {
    'model/stock/Item.entity': source(
      '<ENTITY><NAME>Item</NAME><COMPONENT>STOCK</COMPONENT>',
      '<ATTRIBUTE><NAME>PartNo</NAME><DATATYPE>TEXT</DATATYPE><IS_PRIMARY_KEY>TRUE</IS_PRIMARY_KEY></ATTRIBUTE>',
      '<ATTRIBUTE><NAME>VendorNo</NAME><DATATYPE>TEXT</DATATYPE><IS_PUBLIC>TRUE</IS_PUBLIC></ATTRIBUTE>',
      '</ENTITY>',
    ),
    'source/stock/Item.plsql': source(
      'layer Core;',
      'FUNCTION Get_Vendor_No(part_ IN VARCHAR2, site_ IN VARCHAR2) RETURN VARCHAR2 IS',
      'BEGIN RETURN NULL; END Get_Vendor_No;',
    ),
    'source/stock/Source.plsql': source(
      'layer Core;',
      'PROCEDURE Audit__ IS', 'BEGIN',
      " Log_API.Record(Item_API.Get_Vendor_No('P1'));",
      " Log_API.Record(Item_API.Get_Vendor_No('P1', 'S1'));",
      " Log_API.Record(Item_API.Get_Vendor_No('P1', 'S1', 'excess'));",
      'END Audit__;',
    ),
  });
  const method = symbol(index, 'Source.Audit__', 'Core');
  const calls = inspectObject(index, method.ref, { direction: 'outgoing' }).items.filter(edge => /get_vendor_no/i.test(edge.name));
  assert.deepEqual(calls.map(edge => [edge.line, edge.other.kind]), [[4, 'generated-method'], [5, 'function']]);
  const mismatch = index.issues[method.id].find(issue => issue.code === 'CALL_ARITY_MISMATCH');
  assert.deepEqual([mismatch?.line, mismatch?.arity], [6, 3]);
});

test('deduplicates case and folded spelling aliases for the same package artifact', async t => {
  const index = await release(t, {
    'source/stock/Declared.plsql': source(
      'layer Core;', 'PACKAGE BODY Declared_API IS',
      'FUNCTION Read_Note RETURN VARCHAR2 IS', 'BEGIN RETURN NULL; END Read_Note;', 'END Declared_API;',
    ),
    'source/stock/StockItem.plsql': source(
      'layer Core;', 'PACKAGE BODY StockItem_API IS',
      'FUNCTION Read_Note RETURN VARCHAR2 IS', 'BEGIN RETURN NULL; END Read_Note;', 'END StockItem_API;',
    ),
    'source/stock/Reader.plsql': source(
      'layer Core;', 'PROCEDURE Read_Notes IS', 'BEGIN',
      ' Log_API.Record(Declared_API.Read_Note());',
      ' Log_API.Record(Stock__Item_API.Read_Note());',
      'END Read_Notes;',
    ),
  });
  const reader = symbol(index, 'Reader.Read_Notes', 'Core');
  const calls = inspectObject(index, reader.ref, { direction: 'outgoing' }).items;
  assert.deepEqual(calls.map(call => [call.other.artifact, call.other.name]), [
    ['Declared', 'Read_Note'], ['StockItem', 'Read_Note'],
  ]);
  assert.ok(!index.issues[reader.id].some(issue => issue.code === 'AMBIGUOUS'));
});

test('resolves client calls against the command datasource with same-name bound operations in scope', async t => {
  const index = await release(t, {
    'model/stock/StockDashboard.client': source(
      'client StockDashboard;', 'component STOCK;', 'layer Core;', 'projection StockHandling;',
      'command PublishStock for StockItem {', ' execute {', '  call Publish();', ' }', '}',
    ),
    'model/stock/StockHandling.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Core;', 'include fragment StockHelpers;',
      'entity StockItem {', ' action Publish;', '}',
    ),
    'model/stock/StockHelpers.fragment': source(
      'fragment StockHelpers;', 'component STOCK;', 'layer Core;',
      'entity Warehouse {', ' action Publish;', '}',
    ),
  });
  const command = symbol(index, 'StockDashboard.PublishStock', 'Core');
  const calls = inspectObject(index, command.ref, { direction: 'outgoing' }).items.filter(edge => edge.kind === 'action');
  assert.deepEqual(calls.map(edge => [edge.other.artifact, edge.other.scope, edge.other.line]), [
    ['StockHandling', 'entity:StockItem', 6],
  ]);
});

test('binds the entityset and datasource alias to the projection declaration when its LU has the same name', async t => {
  const index = await release(t, {
    'model/stock/StockItem.entity': '<ENTITY><NAME>StockItem</NAME><COMPONENT>STOCK</COMPONENT></ENTITY>',
    'model/stock/StockHandling.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Core;',
      'entityset Items for StockItem;', 'entity StockItem {', ' crud = Read;', '}',
      'entity ItemLookup using entity StockItem {', ' crud = Read;', '}',
    ),
  });
  const entity = symbol(index, 'StockHandling.StockItem', 'Core', 'entity');
  for (const name of ['Items', 'ItemLookup']) {
    const owner = symbol(index, 'StockHandling.' + name, 'Core');
    const edge = inspectObject(index, owner.ref, { direction: 'outgoing' }).items.find(link => link.kind === 'entity');
    assert.deepEqual([edge?.to, edge?.other.artifactKind, edge?.other.line], [entity.ref, 'projection', 5]);
  }
  const underlying = inspectObject(index, entity.ref, { direction: 'outgoing' }).items.find(edge => edge.kind === 'entity');
  assert.equal(underlying?.other.artifactKind, 'entity');
  assert.match(underlying?.other.path, /\/StockItem\.entity$/);
});

test('exposes local enumeration references under the consuming projection entity', async t => {
  const index = await release(t, {
    'model/stock/StockHandling.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Core;',
      'entity StockItem {', ' attribute Status Enumeration(StockStatus);', '}',
      'enumeration StockStatus {', ' value = "Active";', '}',
    ),
  });
  const entity = symbol(index, 'StockHandling.StockItem', 'Core', 'entity');
  const graph = objectImpact(index, entity.ref, { direction: 'outgoing', depth: 3 });
  const declaration = graph.nodes.find(item => item.name === 'StockStatus');
  assert.deepEqual([declaration?.kind, declaration?.line], ['enumeration', 7]);
  assert.ok(graph.links.some(edge => edge.from === entity.ref && edge.to === declaration.ref && edge.line === 5 && edge.viaMember));
});

test('resolves a fragment reference through the sibling includes of its projection consumer', async t => {
  const index = await release(t, {
    'model/stock/StockLine.fragment': source(
      'fragment StockLine;', 'component STOCK;', 'layer Core;',
      'entity LineItem {', ' reference Supply(SupplyNo) to Supplier(SupplierNo);', '}',
    ),
    'model/stock/WarehouseSupplier.fragment': source(
      'fragment WarehouseSupplier;', 'component STOCK;', 'layer Core;',
      'entity Supplier {', ' attribute SupplierNo Text;', '}',
    ),
    'model/stock/StockHandling.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Core;',
      'include fragment StockLine;', 'include fragment WarehouseSupplier;',
    ),
  });
  const entity = symbol(index, 'StockLine.LineItem', 'Core', 'entity');
  const graph = objectImpact(index, entity.ref, { direction: 'outgoing', depth: 3 });
  const candidate = graph.links.find(edge => edge.other.name === 'Supplier');
  assert.deepEqual([candidate?.other.artifact, candidate?.other.line, candidate?.line, candidate?.inferred],
    ['WarehouseSupplier', 4, 5, true]);
  assert.equal(candidate.from, entity.ref);
});

test('keeps an unresolved projection FROM as an inferred relation with usage evidence', async t => {
  const index = await release(t, {
    'model/stock/StockHandling.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Core;',
      'query ArchiveItem {', ' from = "archived_stock";', '}',
    ),
  });
  const query = symbol(index, 'StockHandling.ArchiveItem', 'Core', 'query');
  const read = inspectObject(index, query.ref, { direction: 'outgoing' }).items.find(edge => edge.kind === 'read');
  assert.deepEqual([read?.other.name, read?.other.kind, read?.line, read?.other.usageOnly], ['ARCHIVED_STOCK', 'view', 5, true]);
});

test('finds the Core service implementation of an operation declared by a Cust projection overlay', async t => {
  const index = await release(t, {
    'model/stock/StockHandling.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Core;', 'action CountStock;',
    ),
    'source/stock/StockHandling.plsvc': source(
      'layer Core;', 'PROCEDURE Count_Stock___ IS', 'BEGIN NULL; END Count_Stock___;',
    ),
  }, {
    'model/stock/StockHandling-Cust.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Cust;', '@Override', 'action CountStock;',
    ),
  });
  const operation = symbol(index, 'StockHandling.CountStock', 'Cust', 'action');
  const implementation = inspectObject(index, operation.ref, { direction: 'outgoing' }).items.find(edge =>
    edge.kind === 'action-implementation');
  assert.deepEqual([implementation?.other.name, implementation?.other.layer], ['Count_Stock___', 'Core']);
});

test('retains dependencies on comma-separated SQL relations and body ownership', async t => {
  const index = await release(t, {
    'source/stock/Counts.views': source(
      'layer Core;', 'VIEW WAREHOUSE_STOCK AS SELECT 1 part_no FROM dual;',
      'VIEW ARCHIVED_STOCK AS SELECT 1 retired_no FROM dual;',
    ),
    'source/stock/Query.plsql': source(
      'layer Core;', 'PROCEDURE Check__ IS', ' saved_ NUMBER;', 'BEGIN',
      ' SELECT part_no INTO saved_ FROM warehouse_stock ws, archived_stock ars;', 'END Check__;',
    ),
  });
  const routine = symbol(index, 'Query.Check__', 'Core');
  const graph = objectImpact(index, routine.ref, { direction: 'outgoing', depth: 1 });
  assert.deepEqual(graph.links.filter(edge => edge.kind === 'read').map(edge => [edge.other.name, edge.line]).sort(), [
    ['ARCHIVED_STOCK', 5], ['WAREHOUSE_STOCK', 5],
  ]);
});

test('inherits the projection consumer of an included Core fragment overlaid in Cust', async t => {
  const index = await release(t, {
    'model/stock/Shared.fragment': source('fragment Shared;', 'component STOCK;', 'layer Core;'),
    'model/stock/StockHandling.projection': source(
      'projection StockHandling;', 'component STOCK;', 'layer Core;',
      'include fragment Shared;', 'entity StockItem {', ' attribute ItemNo Text;', '}',
    ),
  }, {
    'model/stock/Shared-Cust.fragment': source(
      'fragment Shared;', 'component STOCK;', 'layer Cust;', 'include fragment Actions;',
    ),
    'model/stock/Actions-Cust.fragment': source(
      'fragment Actions;', 'component STOCK;', 'layer Cust;',
      '---------------------- CLIENT FRAGMENTS ----------------------',
      'command PrintStock for StockItem {', ' label = "Print";', '}',
    ),
  });
  const command = symbol(index, 'Actions.PrintStock', 'Cust');
  const edge = inspectObject(index, command.ref, { direction: 'outgoing' }).items.find(link => link.kind === 'binding');
  assert.deepEqual([edge?.other.name, edge?.other.artifact, edge?.other.layer, edge?.inferred],
    ['StockItem', 'StockHandling', 'Core', true]);
});

test('the effective generated Get includes active Cust derived getter dependencies with separate source evidence', async t => {
  const index = await release(t, {
    'model/stock/StockItem.entity': source(
      '<ENTITY><NAME>StockItem</NAME><COMPONENT>STOCK</COMPONENT>',
      '<ATTRIBUTE><NAME>ItemNo</NAME><DATATYPE>TEXT</DATATYPE><IS_PRIMARY_KEY>TRUE</IS_PRIMARY_KEY></ATTRIBUTE>',
      '<ATTRIBUTE><NAME>Description</NAME><DATATYPE>TEXT</DATATYPE><IS_PUBLIC>TRUE</IS_PUBLIC></ATTRIBUTE>',
      '</ENTITY>',
    ),
    'source/stock/Shipping.plsql': source(
      'layer Core;', 'FUNCTION Get_Ship_Code(part_ IN VARCHAR2) RETURN VARCHAR2 IS',
      'BEGIN RETURN NULL; END Get_Ship_Code;',
    ),
  }, {
    'model/stock/StockItem-Cust.entity': source(
      '<ENTITY><NAME>StockItem</NAME><COMPONENT>STOCK</COMPONENT>',
      '<ATTRIBUTE><NAME>ShippingCode</NAME><DATATYPE>TEXT</DATATYPE><IS_PUBLIC>TRUE</IS_PUBLIC>',
      '<DB_SQL_IMPLEMENTATION>Shipping_API.Get_Ship_Code(item_no)</DB_SQL_IMPLEMENTATION></ATTRIBUTE>',
      '</ENTITY>',
    ),
  });
  const getter = symbol(index, 'Stock_Item_API.Get', 'Core', 'generated-method');
  assert.deepEqual(inspectObject(index, getter.ref, { direction: 'outgoing' }).items, []);
  const edge = inspectObject(index, getter.ref, { direction: 'outgoing', execution: 'effective' }).items.find(link =>
    link.other.name === 'Get_Ship_Code');
  assert.ok(edge?.effectiveOnly);
  assert.equal(index.files[edge.evidence.id].layer, 'Cust');
  assert.equal(edge.evidence.line, 3);
  const active = symbol(index, 'Stock_Item_API.Get', 'Cust', 'generated-method');
  const direct = inspectObject(index, active.ref, { direction: 'outgoing' }).items.find(link => link.other.name === 'Get_Ship_Code');
  assert.equal(direct.line, 3);
  assert.deepEqual(direct.evidence, { id: active.id, line: 3 });
});

test('qualifies a bare package reference as a call only when an indexed zero-argument routine fits', async t => {
  const index = await release(t, {
    'source/stock/Parameters.plsql': source(
      'layer Core;', 'FUNCTION Get_Limit RETURN NUMBER IS',
      'BEGIN RETURN 10; END Get_Limit;',
    ),
    'source/stock/Reader.plsql': source(
      'layer Core;', 'FUNCTION Get_Current RETURN NUMBER IS', 'BEGIN',
      ' RETURN Parameters_API.Get_Limit;', 'END Get_Current;',
      'FUNCTION Get_Fallback RETURN NUMBER IS', 'BEGIN',
      ' RETURN Parameters_API.Default_Value;', 'END Get_Fallback;',
    ),
  });
  const current = symbol(index, 'Reader.Get_Current', 'Core');
  const fallback = symbol(index, 'Reader.Get_Fallback', 'Core');
  const calls = inspectObject(index, current.ref, { direction: 'outgoing' }).items;
  assert.deepEqual(calls.map(edge => [edge.other.name, edge.arity, edge.line]), [['Get_Limit', 0, 4]]);
  assert.deepEqual(inspectObject(index, fallback.ref, { direction: 'outgoing' }).items, []);
  assert.ok(!index.issues[current.id].some(issue => issue.name === 'Parameters_API.Default_Value'));
});

test('generated getters retain the authored call lines of their own XML attribute', async t => {
  const index = await release(t, {
    'source/stock/Valuation.plsql': source(
      'layer Core;', 'FUNCTION Price(qty_ NUMBER, mode_ NUMBER DEFAULT 1) RETURN NUMBER IS',
      'BEGIN RETURN qty_; END Price;',
    ),
    'model/stock/Item.entity': [
      '<ENTITY><NAME>Item</NAME><COMPONENT>STOCK</COMPONENT>',
      '<ATTRIBUTE><DB_SQL_IMPLEMENTATION><![CDATA[',
      '  /* Valuation_API.Price(0) */',
      '  Valuation_API.Price(1)',
      ']]></DB_SQL_IMPLEMENTATION>',
      '<NAME>ListPrice</NAME><DATATYPE>NUMBER</DATATYPE><IS_PUBLIC>1</IS_PUBLIC></ATTRIBUTE><ATTRIBUTE>',
      '<NAME>NetPrice</NAME><DATATYPE>NUMBER</DATATYPE><IS_PUBLIC>1</IS_PUBLIC>',
      '<DB_SQL_IMPLEMENTATION>Valuation_API.Price(',
      '  Valuation_API.Price(2),',
      '  Valuation_API.Price(3))',
      '</DB_SQL_IMPLEMENTATION></ATTRIBUTE>',
      '<ATTRIBUTE><NAME>PrivatePrice</NAME><DATATYPE>NUMBER</DATATYPE>',
      '<DB_SQL_IMPLEMENTATION>Valuation_API.Price(4)</DB_SQL_IMPLEMENTATION></ATTRIBUTE></ENTITY>',
    ].join('\r\n'),
  });
  function proof(method) {
    const getter = symbol(index, 'Item_API.' + method, 'Core', 'generated-method');
    return inspectObject(index, getter.ref, { direction: 'outgoing' }).items.map(edge =>
      [edge.other.name, edge.line, edge.evidence?.line, edge.arity]).sort((a, b) => a[1] - b[1]);
  }
  const list = [['Price', 4, 4, 1]];
  const net = [['Price', 8, 8, 2], ['Price', 9, 9, 1], ['Price', 10, 10, 1]];
  assert.deepEqual(proof('Get_List_Price'), list);
  assert.deepEqual(proof('Get_Net_Price'), net);
  assert.deepEqual(proof('Get'), [...list, ...net]);
});

test('the effective view can infer an otherwise generated local call from a unique annotated Cust routine', async t => {
  const index = await release(t, {
    'source/stock/StockTask.plsql': source(
      'layer Core;', 'PROCEDURE Release__ IS', 'BEGIN',
      ' Close__();', 'END Release__;',
    ),
  }, {
    'source/stock/StockTask-Cust.plsql': source(
      'layer Cust;', '@Override', 'PROCEDURE Close__ IS', 'BEGIN NULL; END Close__;',
    ),
  });
  const routine = symbol(index, 'StockTask.Release__', 'Core');
  const close = symbol(index, 'StockTask.Close__', 'Cust');
  assert.deepEqual(inspectObject(index, routine.ref, { direction: 'outgoing' }).items, []);
  assert.ok(!index.out[routine.id].some(edge => edge.target === close.id));
  const effective = inspectObject(index, routine.ref, { direction: 'outgoing', execution: 'effective' }).items;
  assert.deepEqual(effective.map(edge => [edge.to, edge.line, edge.inferred]), [[close.ref, 4, true]]);
  assert.ok(inspectObject(index, close.ref, { direction: 'incoming', execution: 'effective' }).items.some(edge => edge.from === routine.ref));
});
