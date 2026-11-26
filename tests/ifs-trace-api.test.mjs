import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';

test('routine trace uses scoped overload links and opens generated or declaration-only sources', async t => {
  const core = await mkdtemp(path.join(os.tmpdir(), 'ifs-trace-routines-'));
  t.after(() => rm(core, { recursive: true, force: true }));
  const sources = {
    'Item.entity': `<ENTITY><NAME>Item</NAME><COMPONENT>DEMO</COMPONENT>
<ATTRIBUTE><NAME>ItemNo</NAME><DATATYPE>TEXT</DATATYPE><IS_PRIMARY_KEY>TRUE</IS_PRIMARY_KEY></ATTRIBUTE>
<ATTRIBUTE><NAME>VendorNo</NAME><DATATYPE>TEXT</DATATYPE><IS_PUBLIC>TRUE</IS_PUBLIC></ATTRIBUTE></ENTITY>`,
    'Item.plsql': `layer Core;
FUNCTION Get_Vendor_No(item_ IN VARCHAR2, company_ IN VARCHAR2) RETURN VARCHAR2 IS
BEGIN RETURN NULL; END Get_Vendor_No;`,
    'Other.plsql': `layer Core;
FUNCTION Get_Vendor_No(item_ IN VARCHAR2) RETURN VARCHAR2 IS
BEGIN RETURN NULL; END Get_Vendor_No;`,
    'Declared.api': `CREATE OR REPLACE PACKAGE Declared_API AS
FUNCTION Read_Code(item_ IN VARCHAR2) RETURN VARCHAR2;
END Declared_API;`,
    'Audit.plsql': `layer Core;
PROCEDURE Scan IS
  text_ VARCHAR2(100);
BEGIN
  text_ := Item_API.Get_Vendor_No('1') || Item_API.Get_Vendor_No('1', 'x') || Other_API.Get_Vendor_No('1');
  text_ := Item_API.Get_Vendor_No('2') || Declared_API.Read_Code('2');
  text_ := Item_API.Get_Vendor_No('3', 'x', 'unsupported');
END Scan;`,
  };
  await Promise.all(Object.entries(sources).map(([name, source]) => writeFile(path.join(core, name), source)));
  const app = createWorkbench([{ label: 'fixture', core }]);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  await app.refresh();
  const get = async route => {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200, route);
    return response.json();
  };
  const { generation } = await get('/api/state');
  const { items } = await get('/api/search?release=0');
  const byPath = new Map(items.map(file => [file.path, file.id]));
  const result = await get(`/api/routine?release=0&generation=${generation}&id=${byPath.get('Audit.plsql')}&line=2`);
  const calls = result.rows.filter(row => row.kind === 'call');
  const generated = [byPath.get('Item.entity'), 'generated-method', 'source', true];
  const item = [byPath.get('Item.plsql'), 'function', 'trace', false];
  const other = [byPath.get('Other.plsql'), 'function', 'trace', false];
  const declaration = [byPath.get('Declared.api'), 'function', 'source', false];
  assert.deepEqual(calls.map(row => [row.line, row.arity, row.targets.map(t => [t.id, t.kind, t.action, t.inferred])]), [
    [5, 1, [generated]], [5, 2, [item]], [5, 1, [other]], [6, 1, [generated]], [6, 1, [declaration]], [7, 3, []],
  ]);
});

test('reports a physical Core base only for an exact, executable Cust override', async t => {
  const core = await mkdtemp(path.join(os.tmpdir(), 'ifs-trace-core-'));
  const cust = await mkdtemp(path.join(os.tmpdir(), 'ifs-trace-cust-'));
  t.after(() => Promise.all([core, cust].map(folder => rm(folder, { recursive: true, force: true }))));
  const procedure = (layer, type, action, annotation = '') =>
    `layer ${layer};\n${annotation}PROCEDURE Apply(value_ IN ${type}) IS\nBEGIN\n  ${action}\nEND Apply;\n`;
  await Promise.all([
    writeFile(path.join(core, 'Posting.plsql'), procedure('Core', 'NUMBER', 'NULL;')),
    writeFile(path.join(core, 'Changed.plsql'), procedure('Core', 'VARCHAR2', 'NULL;')),
    writeFile(path.join(core, 'Missing.plsql'), 'layer Core;\nPROCEDURE Apply(value_ IN NUMBER);\n'),
    ...['Posting', 'Changed', 'Missing'].map(name =>
      writeFile(path.join(cust, name + '-Cust.plsql'), procedure('Cust', 'NUMBER', 'super(value_);', '@Override\n'))),
  ]);
  const app = createWorkbench([{ label: 'fixture', core, cust }]);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  await app.refresh();
  const request = path => fetch(origin + path).then(response => response.json());
  const { generation } = await request('/api/state');
  const { items } = await request('/api/search?release=0');
  const byPath = new Map(items.map(file => [file.path, file.id]));
  const lookup = (file, line, execution = 'effective') =>
    request(`/api/routine?release=0&generation=${generation}&id=${byPath.get(file)}&line=${line}&execution=${execution}`);

  const posting = await lookup('Posting-Cust.plsql', 3);
  assert.deepEqual([posting.source.id, posting.source.path, posting.source.layer, posting.source.line],
    [byPath.get('Posting-Cust.plsql'), 'Posting-Cust.plsql', 'Cust', 3]);
  assert.deepEqual([posting.coreBase.id, posting.coreBase.path, posting.coreBase.layer, posting.coreBase.line],
    [byPath.get('Posting.plsql'), 'Posting.plsql', 'Core', 2]);
  assert.equal(posting.rows.find(row => row.base).targets[0].id, posting.coreBase.id);
  assert.deepEqual((await lookup('Posting-Cust.plsql', 3, 'source')).coreBase, posting.coreBase);
  assert.equal((await lookup('Posting.plsql', 2)).coreBase, undefined);
  for (const name of ['Changed', 'Missing']) assert.equal((await lookup(name + '-Cust.plsql', 3)).coreBase, undefined);
});
