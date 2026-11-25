import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexRelease } from '../ifs/lib/index.mjs';
import { buildOracleModel, extractOracleModel, sqlCallArity, sqlParameterRange } from '../ifs/lib/oracle-model.mjs';

const attr = (name, type, options = '') => `<ATTRIBUTE><NAME>${name}</NAME><DATATYPE>${type}</DATATYPE>${options}</ATTRIBUTE>`;
const entity = (name, attrs, options = '') => `<ENTITY><NAME>${name}</NAME>${options}<ATTRIBUTES>${attrs}</ATTRIBUTES></ENTITY>`;
const expr = sql => `<IS_DERIVED>TRUE</IS_DERIVED><DB_SQL_IMPLEMENTATION><![CDATA[${sql}]]></DB_SQL_IMPLEMENTATION>`;
const xmlFlag = name => `<${name}>TRUE</${name}>`;

test('counts call arguments in masked SQL without retaining their contents', () => {
  const from = (masked, raw = masked) => sqlCallArity(masked, raw, masked.indexOf('('));
  const maskedArgument = text => from('API.Run(' + ' '.repeat(text.length) + ')', 'API.Run(' + text + ')');
  assert.equal(from('API.Run(one => nvl(1, 2), two => 3)'), 2);
  assert.equal(maskedArgument("'one,value'"), 1);
  assert.equal(maskedArgument("  /* 'not a value' */ "), 0);
  assert.equal(maskedArgument("q'[one,) ]'"), 1);
  assert.equal(from('API.Run()'), 0);
  assert.equal(from('API.Run(1,)'), null);
  assert.equal(from('API.Run(nvl(1,2)'), null);
  assert.equal(from('API.Run($IF test $THEN 1 $ELSE 1,2 $END)'), null);
});

test('extracts safe minimum and maximum parameter counts from SQL signatures', () => {
  assert.deepEqual(sqlParameterRange({ kind: 'function', signature: 'id_ IN NUMBER, label_ VARCHAR2 DEFAULT NVL(NULL, NULL) RETURN NUMBER' }), { min: 1, max: 2 });
  assert.deepEqual(sqlParameterRange({ kind: 'procedure', signature: 'label_ VARCHAR2 DEFAULT , count_ IN NUMBER' }), { min: 1, max: 2 });
  assert.deepEqual(sqlParameterRange({ kind: 'procedure', signature: '' }), { min: 0, max: 0 });
  assert.equal(sqlParameterRange({ kind: 'procedure', signature: 'args_ VARIADIC VARCHAR2' }), null);
  assert.equal(sqlParameterRange({ kind: 'procedure', signature: 'args_ VARCHAR2...' }), null);
  assert.equal(sqlParameterRange({ kind: 'function', signature: 'UNCERTAIN' }), null);
  assert.equal(sqlParameterRange({ kind: 'projection', signature: '' }), null);
});

function model(sources) {
  const files = sources.map(([kind, layer, name, text, members = []], id) => {
    const file = { id, kind, layer, name, line: 1, component: 'SAMPLE', members, packages: [] };
    file.oracle = extractOracleModel(text, file);
    return file;
  });
  return { ...buildOracleModel(files), files };
}

const relations = [
  ['entity', 'Core', 'Parcel', entity('Parcel', attr('ParcelId', 'NUMBER'))],
  ['entity', 'Core', 'Carrier', entity('Carrier', attr('CarrierCode', 'TEXT', '<LENGTH>20</LENGTH>'))],
  ['entity', 'Cust', 'Parcel', entity('Parcel', attr('CarrierCode', 'TEXT', '<LENGTH>20</LENGTH>'))],
];

test('reports a new ambiguity introduced by a Cust attribute in a delivered query', () => {
  const result = model([...relations, ['plsql', 'Core', 'Dispatch', `BEGIN
    SELECT carrier_code INTO code_ FROM parcel_tab p
      JOIN carrier_tab c ON p.parcel_id = c.carrier_code;
END;`]]);
  const issues = result.issues[3];
  assert.equal(issues.length, 1);
  assert.deepEqual([issues[0].code, issues[0].severity, issues[0].name, issues[0].line],
    ['COLUMN_AMBIGUOUS', 'error', 'CARRIER_CODE', 2]);
  assert.equal(issues[0].fromLine, 2);
  assert.deepEqual(issues[0].candidates.sort((a, b) => a - b), [1, 2]);
});

test('honors SQL scopes, qualifiers, USING, select aliases, comments and alternate quoting', () => {
  const input = `BEGIN
    SELECT p.carrier_code FROM parcel p, carrier c;
    SELECT p.parcel_id AS carrier_code FROM parcel p, carrier c ORDER BY carrier_code;
    SELECT carrier_code FROM parcel p JOIN carrier c USING (carrier_code);
    SELECT carrier_code FROM parcel p NATURAL JOIN carrier c;
    SELECT (SELECT carrier_code FROM carrier c) FROM parcel p, carrier cx;
    SELECT q'[SELECT carrier_code FROM parcel p, carrier c]' FROM dual;
    SELECT p.parcel_id FROM parcel p, carrier c /* carrier_code */;
    WITH dispatch AS (SELECT 1 AS carrier_code FROM dual),
         parcel AS (SELECT carrier_code FROM dispatch) SELECT carrier_code FROM parcel p, carrier c;
    SELECT carrier_code FROM external_owner.parcel p, carrier c;
    SELECT p.parcel_id INTO carrier_code FROM parcel p, carrier c;
END;`;
  const result = model([...relations, ['plsql', 'Cust', 'Dispatch', input]]);
  assert.deepEqual(result.issues[3], []);
});

test('distinguishes a datetime field name in EXTRACT from an unqualified table column', () => {
  const result = model([
    ['entity', 'Core', 'Depot', entity('Depot', attr('OpenedOn', 'DATE'))],
    ['entity', 'Core', 'Calendar', entity('Calendar', attr('Year', 'NUMBER'))],
    ['entity', 'Cust', 'Depot', entity('Depot', attr('Year', 'NUMBER'))],
    ['plsql', 'Core', 'Loader', `SELECT EXTRACT(YEAR FROM d.opened_on) FROM depot d, calendar c;
SELECT year FROM depot d, calendar c;`],
  ]);
  assert.deepEqual(result.issues[3].map(issue => issue.line), [2]);
});

test('analyzes CTE bodies, sibling UNION branches and nested queries independently', () => {
  const input = `WITH dispatch AS (
  SELECT carrier_code FROM parcel p, carrier c
) SELECT carrier_code FROM dispatch
UNION ALL SELECT p.carrier_code FROM parcel p, carrier c;
SELECT (SELECT carrier_code FROM parcel p, carrier c) item FROM dual;`;
  const result = model([...relations, ['plsvc', 'Cust', 'Dispatch', input]]);
  assert.deepEqual(result.issues[3].map(issue => issue.line), [2, 5]);
});

test('exposes exact physical relation offsets from each SELECT scope', () => {
  const input = `WITH active_units AS (SELECT id FROM unit_base),
  approved AS (SELECT unit_id FROM approve_base)
SELECT d.id, (SELECT value_ FROM checkpoints) checkpoint
FROM &AO..delivery_tab d, carrier_tab c
JOIN "SHIPMENT_TAB" p ON p.id = c.id
JOIN approved a ON a.unit_id = p.id
JOIN active_units u ON u.id = d.id
JOIN &AO..active_units own ON own.id = d.id
JOIN external_schema.inbound_tab v ON v.id = p.id
JOIN remote_tab@external_site r ON r.id = p.id
WHERE d.id IN (SELECT id FROM routing);
-- SELECT * FROM comment_tab;
Log(q'[SELECT * FROM quoted_tab]');
DELETE FROM deletion_target WHERE id IN (SELECT id FROM obsolete_tab);`;
  const result = model([['plsvc', 'Core', 'Dispatch', input]]);
  assert.deepEqual(result.files[0].oracle.relationRefs.map(ref => [ref.name, ref.offset]), [
    ['UNIT_BASE', input.indexOf('unit_base')], ['APPROVE_BASE', input.indexOf('approve_base')],
    ['CHECKPOINTS', input.indexOf('checkpoints')], ['DELIVERY_TAB', input.indexOf('delivery_tab')],
    ['CARRIER_TAB', input.indexOf('carrier_tab')], ['SHIPMENT_TAB', input.indexOf('"SHIPMENT_TAB"')],
    ['ACTIVE_UNITS', input.indexOf('active_units own')], ['ROUTING', input.indexOf('routing')],
    ['OBSOLETE_TAB', input.indexOf('obsolete_tab')],
  ]);
});

test('reports possible physical reads even when conditional SQL branches preclude column analysis', () => {
  const input = `SELECT code
$IF Component_Delivery_SYS.INSTALLED $THEN FROM delivery_tab
$ELSE FROM warehouse_tab $END;`;
  const result = model([['plsvc', 'Core', 'Dispatch', input]]);
  assert.deepEqual(result.files[0].oracle.relationRefs.map(ref => ref.name), ['DELIVERY_TAB', 'WAREHOUSE_TAB']);
  assert.deepEqual(result.issues[0], []);
});

test('ORDER BY on a compound query resolves the first SELECT output name', () => {
  const result = model([...relations, ['plsvc', 'Core', 'Dispatch', `SELECT 1 AS carrier_code FROM dual
UNION ALL SELECT 2 AS other FROM parcel p, carrier c ORDER BY carrier_code;`]]);
  assert.deepEqual(result.issues[3], []);
});

test('handles added expressions in overridden views and leaves existing ambiguous queries alone', () => {
  const coreView = ['views', 'Core', 'Dispatch', 'VIEW Delivery_List IS\nSELECT parcel_id FROM parcel_tab;'];
  const custView = ['views', 'Cust', 'Dispatch', '@Override\n@DynamicComponentDependency Carrier\nVIEW Delivery_List IS\nSELECT parcel_id carrier_code;'];
  const result = model([...relations, coreView, custView,
    ['plsql', 'Core', 'Tasks', 'SELECT carrier_code FROM delivery_list d, carrier c;'],
    ['plsql', 'Core', 'Existing', 'SELECT carrier_code FROM carrier c, carrier d, parcel p;'],
  ]);
  assert.deepEqual(result.issues[5].map(issue => issue.candidates), [[4, 1]]);
  assert.deepEqual(result.issues[6], []);
  assert.equal(result.files[4].oracle.relations[0].kind, 'view');
});

test('respects earlier ON conditions in a three-relation join and implicit projected names in ORDER BY', () => {
  const result = model([...relations, ['entity', 'Core', 'Route', entity('Route', attr('RouteId', 'NUMBER'))],
    ['plsql', 'Core', 'Dispatch', `SELECT c.carrier_code FROM carrier c JOIN route r ON r.route_id = carrier_code
   JOIN parcel p ON r.route_id = p.parcel_id ORDER BY carrier_code;`],
  ]);
  assert.deepEqual(result.issues[4], []);
});

test('inherits renamed entity relations from Core for a Cust attribute', () => {
  const renamed = '<DB_TABLE_NAME>ALT_PARCEL_TAB</DB_TABLE_NAME><DB_VIEW_NAME>ALT_PARCEL_VIEW</DB_VIEW_NAME>';
  const result = model([
    ['entity', 'Core', 'Parcel', entity('Parcel', attr('ParcelId', 'NUMBER'), renamed)], ...relations.slice(1),
    ['plsql', 'Core', 'Dispatch', 'SELECT carrier_code FROM alt_parcel_tab p, carrier_tab c;'],
  ]);
  assert.equal(result.issues[3][0].code, 'COLUMN_AMBIGUOUS');
});

test('preserves generated base columns when Core itself overrides the view', () => {
  const result = model([
    ['entity', 'Core', 'Parcel', entity('Parcel', attr('AlreadyShared', 'NUMBER'))],
    ['entity', 'Core', 'Carrier', entity('Carrier', attr('CarrierCode', 'TEXT') + attr('AlreadyShared', 'NUMBER'))],
    ['entity', 'Cust', 'Parcel', entity('Parcel', attr('CarrierCode', 'TEXT') + attr('AlreadyShared', 'NUMBER'))],
    ['views', 'Core', 'Parcel', '@Override\nVIEW Parcel IS SELECT 1 AS Extra_Column;'],
    ['plsql', 'Core', 'Dispatch', 'SELECT carrier_code FROM parcel p, carrier c;'],
    ['plsql', 'Core', 'Other', 'SELECT already_shared FROM parcel p, carrier c;'],
  ]);
  assert.equal(result.issues[4][0].code, 'COLUMN_AMBIGUOUS');
  assert.deepEqual(result.issues[5], []);
});

test('distinguishes an explicit stored column name and type from the model view column', () => {
  const override = '<DB_COLUMN_NAME>LEGACY_VALUE</DB_COLUMN_NAME><DB_VIEW_COLUMN_NAME>DISPLAY_VALUE</DB_VIEW_COLUMN_NAME>' +
    '<DB_TABLE_COLUMN_DECLARE_TYPE>NUMBER</DB_TABLE_COLUMN_DECLARE_TYPE><LENGTH>10</LENGTH>';
  const result = model([
    ['entity', 'Core', 'Parcel', entity('Parcel', attr('CarrierCode', 'TEXT', override))],
    ['plsql', 'Core', 'Parcel', '', [{ kind: 'function', name: 'Read_Value', signature: 'ID_ IN NUMBER RETURN PARCEL_TAB.LEGACY_VALUE%TYPE', line: 2 }]],
    ['entity', 'Cust', 'Dispatch', entity('Dispatch', attr('Other', 'TEXT', expr('Parcel_API.Read_Value(1)')))],
  ]);
  assert.deepEqual(result.issues[2].map(issue => [issue.name, issue.actual]), [['Other', 'NUMBER']]);
});

test('derived model columns appear in views and stay out of physical tables', () => {
  const result = model([...relations.slice(0, 2),
    ['entity', 'Cust', 'Parcel', entity('Parcel', attr('CarrierCode', 'TEXT', expr("'a'")))],
    ['plsql', 'Core', 'ReadView', 'SELECT carrier_code FROM parcel p, carrier c;'],
    ['plsql', 'Core', 'ReadTable', 'SELECT carrier_code FROM parcel_tab p, carrier c;'],
  ]);
  assert.equal(result.issues[3][0].code, 'COLUMN_AMBIGUOUS');
  assert.deepEqual(result.issues[4], []);
});

test('resolves named return types and modeled storage through percent TYPE', () => {
  const result = model([
    ['entity', 'Core', 'Carrier', entity('Carrier', attr('Code', 'TEXT', '<LENGTH>60</LENGTH>'), '<DB_TABLE_NAME>CL_CODE_TAB</DB_TABLE_NAME>')],
    ['plsql', 'Core', 'Carrier', '', [{ kind: 'function', name: 'Long_Code', signature: 'ID_ IN NUMBER RETURN CL_CODE_TAB.CODE%TYPE', line: 2 }]],
    ['entity', 'Cust', 'Dispatch', entity('Dispatch',
      attr('BadCode', 'NUMBER', expr('Carrier_API.Long_Code(parcel_id)')) +
      attr('ShortCode', 'TEXT', '<LENGTH>24</LENGTH>' + expr('Carrier_API.Long_Code(parcel_id)')) +
      attr('LongCode', 'TEXT', '<LENGTH>80</LENGTH>' + expr('Carrier_API.Long_Code(parcel_id)')))],
  ]);
  assert.deepEqual(result.issues[2].map(x => [x.code, x.name, x.severity, x.expected, x.actual]), [
    ['DATATYPE_MISMATCH', 'BadCode', 'error', 'NUMBER', 'TEXT(60)'],
    ['DATATYPE_MISMATCH', 'ShortCode', 'warning', 'TEXT(24)', 'TEXT(60)'],
  ]);
  assert.deepEqual(result.issues[2][1].candidates, [1, 0]);
});

test('derives types from association uses and owning view expressions', () => {
  const uses = '<ASSOCIATIONS><ASSOCIATION><NAME>CarrierRef</NAME><TO_ENTITY>Carrier</TO_ENTITY>' +
    '<USE_DEFINITIONS><USE_DEFINITION><COLUMN_NAME>CARRIER_CODE</COLUMN_NAME><COLUMN_ALIAS>COURIER_NAME</COLUMN_ALIAS></USE_DEFINITION></USE_DEFINITIONS>' +
    '</ASSOCIATION></ASSOCIATIONS>';
  const attrs = attr('CourierName', 'TEXT', '<LENGTH>12</LENGTH>' + xmlFlag('IS_DERIVED')) +
    attr('CountText', 'TEXT', xmlFlag('IS_DERIVED')) + attr('Unknown', 'NUMBER', xmlFlag('IS_DERIVED'));
  const result = model([...relations.slice(0, 2),
    ['entity', 'Cust', 'Dispatch', entity('Dispatch', attrs, uses)],
    ['views', 'Cust', 'Dispatch', 'VIEW Dispatch IS\nSELECT CAST(c.carrier_code AS NUMBER) AS count_text, opaque(c.carrier_code) unknown FROM carrier_tab c;'],
  ]);
  assert.deepEqual(result.issues[2].map(x => [x.name, x.severity, x.actual]), [
    ['CourierName', 'warning', 'TEXT(20)'], ['CountText', 'error', 'NUMBER'],
  ]);
});

test('selects function overloads by arity and suppresses uncertain types', () => {
  const authored = [
    { kind: 'function', name: 'Read_Item', signature: 'M_ IN NUMBER RETURN NUMBER', line: 2 },
    { kind: 'function', name: 'Read_Item', signature: 'M_ IN NUMBER,N_ IN VARCHAR2 RETURN VARCHAR2', line: 5 },
    { kind: 'function', name: 'Unclear', signature: 'X_ IN NUMBER RETURN NUMBER', line: 8 },
    { kind: 'function', name: 'Unclear', signature: 'X_ IN VARCHAR2 RETURN VARCHAR2', line: 11 },
    { kind: 'function', name: 'Cycle', signature: ' RETURN DISPATCH.MISSING%TYPE', line: 14 },
    { kind: 'function', name: 'UncertainArity', signature: 'X_ IN NUMBER RETURN VARCHAR2', line: 17 },
    { kind: 'function', name: 'UncertainArity', signature: 'X_ VARIADIC NUMBER RETURN NUMBER', line: 20 },
  ];
  const result = model([
    ['plsql', 'Core', 'Carrier', '', authored],
    ['entity', 'Cust', 'Dispatch', entity('Dispatch',
      attr('Wrong', 'NUMBER', expr("Carrier_API.Read_Item(1, 'abc')")) +
      attr('Maybe', 'NUMBER', expr('Carrier_API.Unclear(x)')) +
      attr('Missing', 'NUMBER', expr('Carrier_API.Cycle()')) +
      attr('Intentional', 'NUMBER', expr('TO_NUMBER(Carrier_API.Unclear(x))')) +
      attr('UnknownArity', 'NUMBER', expr('Carrier_API.UncertainArity(x)')))],
  ]);
  assert.deepEqual(result.issues[1].map(x => x.name), ['Wrong']);
});

test('indexes only public enabled attribute getters, with keys, lines and typed output', () => {
  const attrs = attr('PartNo', 'TEXT', xmlFlag('IS_PRIMARY_KEY')) + '\n' +
    attr('Title', 'TEXT', '<LENGTH>40</LENGTH>' + xmlFlag('IS_PUBLIC')) + '\n' +
    attr('Mode', 'ENUMERATION', xmlFlag('IS_PUBLIC')) + '\n' +
    attr('Internal', 'TEXT') + attr('Slow', 'TEXT', xmlFlag('IS_PUBLIC') + xmlFlag('EXCLUDE_GET_METHOD'));
  const result = model([['entity', 'Core', 'TestPart', entity('TestPart', attrs)],
    ['entity', 'Core', 'VirtualPart', entity('VirtualPart', attrs, xmlFlag('IS_ABSTRACT'))]]);
  assert.deepEqual([...result.generated.keys()].sort(),
    ['TEST_PART_API.GET', 'TEST_PART_API.GET_MODE', 'TEST_PART_API.GET_MODE_DB', 'TEST_PART_API.GET_TITLE']);
  const [generated] = result.generated.get('TEST_PART_API.GET_TITLE');
  assert.deepEqual([generated.id, generated.line, generated.arity, generated.returnType, generated.attribute], [0, 2, 1, 'TEXT(40)', 'Title']);
});

test('generates a database getter for an enumerated lookup only', () => {
  const attrs = attr('Currency', 'LOOKUP', xmlFlag('IS_PUBLIC') + '<ENUMERATION_NAME>CurrencyCode</ENUMERATION_NAME>') +
    attr('Label', 'LOOKUP', xmlFlag('IS_PUBLIC'));
  const result = model([['entity', 'Core', 'Warehouse', entity('Warehouse', attrs)]]);
  assert.equal(result.generated.get('WAREHOUSE_API.GET_CURRENCY_DB')[0].returnType, 'TEXT');
  assert.equal(result.generated.has('WAREHOUSE_API.GET_LABEL_DB'), false);
});

test('records dependency evidence for generated methods backed by a derived public field', () => {
  const attrs = attr('PartNo', 'TEXT', xmlFlag('IS_PRIMARY_KEY')) + '\n' +
    attr('Title', 'TEXT', xmlFlag('IS_PUBLIC') + expr('Part_Description_API.Read_Title(part_no)'));
  const result = model([['entity', 'Core', 'TestPart', entity('TestPart', attrs)]]);
  const expected = [{ kind: 'call', name: 'PART_DESCRIPTION_API.READ_TITLE', line: 2 }];
  assert.deepEqual(result.generated.get('TEST_PART_API.GET_TITLE')[0].dependencies, expected);
  assert.deepEqual(result.generated.get('TEST_PART_API.GET')[0].dependencies, expected);
});

test('keeps conditional relations in mutually exclusive SQL branches from creating a false ambiguity', () => {
  const result = model([...relations, ['plsql', 'Core', 'Dispatch', `SELECT carrier_code
   $IF Component_Routing_SYS.INSTALLED $THEN
   FROM carrier;
   $ELSE
   FROM parcel;
   $END
SELECT carrier_code
   $IF Component_Routing_SYS.INSTALLED $THEN FROM carrier
   $ELSE FROM parcel $END;`]]);
  assert.deepEqual(result.issues[3], []);
});

test('derives types from explicit table definitions and omits text of literal values from facts', () => {
  const result = model([
    ['storage', 'Core', 'Example', 'CREATE TABLE Example_Tab (example_id NUMBER(6), name VARCHAR2(32 CHAR), CONSTRAINT example_pk PRIMARY KEY (example_id));'],
    ['entity', 'Cust', 'Dispatch', entity('Dispatch',
      attr('Other', 'TEXT', xmlFlag('IS_DERIVED') + '<LENGTH>8</LENGTH>') +
      attr('NumberValue', 'NUMBER', expr("'value for inference only'")))],
    ['views', 'Cust', 'Dispatch', 'VIEW Dispatch IS SELECT e.name AS other FROM example_tab e;'],
  ]);
  assert.equal(result.files[0].oracle.relations[0].kind, 'table');
  assert.deepEqual(result.issues[1].map(x => [x.name, x.actual]), [['Other', 'TEXT(32)'], ['NumberValue', 'TEXT(24)']]);
  assert.doesNotMatch(JSON.stringify(result.files[1].oracle), /value for inference only/);
});

test('uses column declarations in IFS TABLE IS storage', () => {
  const result = model([
    ['storage', 'Core', 'Supply', 'TABLE Supply_Registry_Tab IS\n (description VARCHAR2(28), item_no NUMBER NOT NULL);'],
    ['plsql', 'Core', 'Supply', '', [{ kind: 'function', name: 'Describe_Item', signature: 'RETURN SUPPLY_REGISTRY_TAB.DESCRIPTION%TYPE', line: 2 }]],
    ['entity', 'Cust', 'Delivery', entity('Delivery', attr('ItemLabel', 'TEXT', '<LENGTH>20</LENGTH>' + expr('Supply_API.Describe_Item()')))],
  ]);
  assert.deepEqual(result.issues[2].map(issue => issue.actual), ['TEXT(28)']);
  assert.equal(result.files[0].oracle.relations[0].complete, true);
});

test('follows a straight return to a local or package variable declared with %TYPE', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'floorplan-return-anchor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const core = path.join(root, 'core'), cust = path.join(root, 'cust');
  await Promise.all([mkdir(core), mkdir(cust)]);
  const implementations = `layer Core;
package_code_ PUBLISHER_TAB.title%TYPE;
FUNCTION Load_Title RETURN VARCHAR2 IS
BEGIN
  RETURN package_code_;
END Load_Title;
FUNCTION Read_Local RETURN VARCHAR2 IS
  local_code_ PUBLISHER_TAB.title%TYPE;
BEGIN
  IF local_code_ IS NULL THEN RETURN NULL; END IF;
  RETURN local_code_;
END Read_Local;
FUNCTION Conflicting RETURN VARCHAR2 IS
  local_code_ PUBLISHER_TAB.title%TYPE;
BEGIN
  IF local_code_ IS NULL THEN RETURN local_code_; END IF;
  RETURN 'an unconstrained fallback';
END Conflicting;`;
  const customAttrs = ['Load_Title', 'Read_Local', 'Conflicting'].map((method, i) =>
    attr('RequestedTitle' + i, 'TEXT', '<LENGTH>12</LENGTH>' + expr('Publisher_API.' + method + '()'))).join('\n');
  await Promise.all([
    writeFile(path.join(core, 'Publisher.entity'), entity('Publisher', attr('Title', 'TEXT', '<LENGTH>42</LENGTH>'))),
    writeFile(path.join(core, 'Publisher.plsql'), implementations),
    writeFile(path.join(cust, 'Delivery-Cust.entity'), entity('Delivery', customAttrs)),
  ]);
  const index = await indexRelease({ label: 'return anchors', core, cust, workers: 0 });
  const delivery = index.files.find(file => file.name === 'Delivery');
  const issues = index.issues[delivery.id].filter(issue => issue.code === 'DATATYPE_MISMATCH');
  assert.deepEqual(issues.map(issue => [issue.name, issue.actual]), [['RequestedTitle0', 'TEXT(42)'], ['RequestedTitle1', 'TEXT(42)']]);
  assert.deepEqual(issues[0].evidence.map(step => step.line), [3, 5, 2, 1]);
  assert.deepEqual(issues[1].evidence.map(step => step.line), [7, 11, 8, 1]);
});

test('locates legacy table creation in installation scripts without evaluating PL/SQL', async t => {
  const sources = [
    ['cre', 'Core', 'LegacyShipping', `BEGIN
  table_name_ := 'Ship_Registry_Tab';
  Database_SYS.Create_Table(table_name_, columns_);
  table_name_ := Get_Configured_Name();
  Database_SYS.Create_Table(table_name_, columns_);
  Database_SYS.Create_Temporary_Table(table_name_ => 'Batch_Staging_Tab', columns_ => columns_);
  EXECUTE IMMEDIATE q'[CREATE GLOBAL TEMPORARY TABLE Driver_Cache_Tab (id NUMBER)]';
  table_name_ := 'Shipment_Cache_Tab';
  EXECUTE IMMEDIATE 'CREATE GLOBAL TEMPORARY TABLE ' || table_name_ || ' (id NUMBER)';
  EXECUTE IMMEDIATE 'CREATE TABLE Partial' || Get_Configured_Name();
  -- Database_SYS.Create_Table('Never_Created_Tab', columns_);
  Log('CREATE TABLE Also_Not_Created_Tab');
  Installation_SYS.Create_Temporary_Table('Event_Queue_Tab', columns_, TRUE);
END;
/
DECLARE
  staging_name_ VARCHAR2(30) := 'Supply_Event_Tab';
BEGIN
  Installation_SYS.Create_Temporary_Table(staging_name_, columns_, TRUE);
END;
/`],
    ['plsql', 'Cust', 'Dispatch', 'BEGIN SELECT COUNT(*) INTO count_ FROM Ship_Registry_Tab; END;'],
  ];
  const result = model(sources);
  const declarations = result.files[0].oracle.relations;
  assert.deepEqual(declarations.map(x => [x.name, x.line, x.complete]), [
    ['SHIP_REGISTRY_TAB', 3, false], ['BATCH_STAGING_TAB', 6, false],
    ['DRIVER_CACHE_TAB', 7, false], ['SHIPMENT_CACHE_TAB', 9, false], ['EVENT_QUEUE_TAB', 13, false], ['SUPPLY_EVENT_TAB', 19, false],
  ]);
  const root = await mkdtemp(path.join(tmpdir(), 'floorplan-db-script-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const core = path.join(root, 'core'), cust = path.join(root, 'cust');
  await Promise.all([mkdir(core), mkdir(cust)]);
  await Promise.all([
    writeFile(path.join(core, 'LegacyShipping.cre'), sources[0][3]),
    writeFile(path.join(cust, 'Dispatch-Cust.plsql'), sources[1][3]),
  ]);
  const index = await indexRelease({ label: 'Legacy upgrade', core, cust });
  const script = index.files.find(file => file.kind === 'cre');
  const caller = index.files.find(file => file.kind === 'plsql');
  assert.equal(script.databaseRelations[0].name, 'SHIP_REGISTRY_TAB');
  assert.ok(index.out[caller.id].some(edge => edge.target === script.id));
});

test('exposes Oracle findings and resolves generated getter calls through the release index', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'floorplan-oracle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const core = path.join(root, 'core');
  const cust = path.join(root, 'cust');
  await Promise.all([mkdir(core), mkdir(cust)]);
  const carrier = attr('CarrierCode', 'TEXT', '<LENGTH>20</LENGTH>' + xmlFlag('IS_PUBLIC'));
  await Promise.all([
    writeFile(path.join(core, 'Parcel.entity'), relations[0][3]),
    writeFile(path.join(core, 'Carrier.entity'), entity('Carrier', carrier)),
    writeFile(path.join(cust, 'Parcel-Cust.entity'), relations[2][3]),
    writeFile(path.join(core, 'Dispatch.plsql'), `layer Core;
FUNCTION Load RETURN VARCHAR2 IS
  value_ VARCHAR2(20);
BEGIN
  SELECT carrier_code INTO value_ FROM parcel_tab p, carrier_tab c;
  RETURN Carrier_API.Get_Carrier_Code();
END Load;`),
  ]);
  const result = await indexRelease({ label: 'fixture', core, cust });
  const dispatch = result.files.find(file => file.name === 'Dispatch');
  const target = result.files.find(file => file.name === 'Carrier');
  assert.ok(result.issues[dispatch.id].some(issue => issue.code === 'COLUMN_AMBIGUOUS' && issue.line === 5));
  assert.ok(result.out[dispatch.id].some(edge => edge.kind === 'call' && edge.target === target.id &&
    edge.targetMember?.includes('GET_CARRIER_CODE')));
});
