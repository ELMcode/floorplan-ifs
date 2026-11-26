import assert from 'node:assert/strict';
import test from 'node:test';
import { dictionaryQuery, readDictionaryEvidence } from '../ifs/assets/oracle-evidence.mjs';
import { oracleTargets } from '../ifs/lib/oracle-targets.mjs';

const stamp = '2026-11-26T10:20:30Z';
const target = { owner: 'IFSAPP', name: 'TEST_API', family: 'package' };
const snapshot = { format: 'floorplan-oracle-1', ...target, observed: stamp, objects: [{ type: 'PACKAGE', status: 'VALID' }],
  diagnostics: [], dependencies: [] };

test('scopes every dictionary lookup to the selected name, owner and object family', () => {
  const sql = dictionaryQuery(target);
  for (const view of ['ALL_OBJECTS', 'ALL_ERRORS', 'ALL_DEPENDENCIES']) assert.ok(sql.includes('SYS.' + view));
  assert.equal(sql.match(/= 'TEST_API'/g).length, 3);
  assert.equal(sql.match(/= 'IFSAPP'/g).length, 3);
  assert.equal(sql.match(/IN \('PACKAGE', 'PACKAGE BODY'\)/g).length, 3);
  assert.doesNotMatch(sql, /\b(?:EXECUTE|ALTER|UPDATE|INSERT|DELETE|DBMS_|ALL_SOURCE)\b/);
  assert.throws(() => dictionaryQuery({ ...target, owner: 'BAD OWNER' }));
  assert.throws(() => dictionaryQuery({ ...target, family: 'other' }));
});

test('requires a matching dictionary result and treats absence and truncation explicitly', () => {
  const read = input => readDictionaryEvidence(JSON.stringify(input), target);
  assert.equal(read(snapshot).objects[0].status, 'VALID');
  assert.equal(read({ ...snapshot, objects: [] }).objects.length, 0);
  assert.throws(() => read({ ...snapshot, name: 'OTHER_API' }));
  assert.throws(() => read({ ...snapshot, observed: 'yesterday' }));
  assert.throws(() => read({ ...snapshot, diagnostics: [{}] }));
  const dep = { sourceType: 'PACKAGE BODY', owner: 'SYS', name: 'DUAL', type: 'VIEW', remote: 0 };
  const parsed = read({ ...snapshot, dependencies: Array(51).fill(dep) });
  assert.equal(parsed.dependencies.length, 50);
  assert.equal(parsed.moreDependencies, true);
});

test('uses explicit package names and relation kinds and can represent a specification and invalid body separately', () => {
  assert.deepEqual(oracleTargets({ name: 'Demo', kind: 'plsvc', packages: [] }), [{family: 'package', name: 'DEMO_SVC'}]);
  assert.deepEqual(oracleTargets({ name: 'Demo', kind: 'plsql', packages: ['Declared_Api'],
    databaseRelations: [{kind:'table', name:'DEMO_TAB'},{kind:'view', name:'DEMO_VIEW'},{kind:'table', name:'DEMO_TAB'}] }),
    [{family:'package',name:'DECLARED_API'},{family:'table',name:'DEMO_TAB'},{family:'view',name:'DEMO_VIEW'}]);
  const diagnostic = { type:'PACKAGE BODY', severity:'ERROR', number:201, line:43, column:12 };
  const value = readDictionaryEvidence(JSON.stringify({ ...snapshot, objects:[...snapshot.objects,{type:'PACKAGE BODY', status:'INVALID'}],
    diagnostics:Array(21).fill(diagnostic) }), target);
  assert.equal(value.objects[1].status, 'INVALID');
  assert.equal(value.moreDiagnostics, true);
  assert.equal(value.diagnostics.length, 20);
  assert.equal(value.diagnostics[0].line, 43);
});
