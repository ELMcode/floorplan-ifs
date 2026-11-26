import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectDeliveryContinuity } from '../ifs/lib/delivery-continuity.mjs';
import { indexRelease } from '../ifs/lib/index.mjs';
import { listReplay, migrationReplay } from '../ifs/lib/migration.mjs';

async function fixture(t, entries) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ifs-delivery-continuity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(entries)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  return root;
}

test('lists substantive baseline Cust CDBs outside normal replay counts', async t => {
  const substantive = '-- first comment\n/* second comment\n   end */\nPROMPT keep /* display text\nSET FEEDBACK OFF\n  UPDATE sample_tab SET label = \'contents stay local\';\n/';
  const core = await fixture(t, { 'sample/Core.cdb': 'BEGIN NULL; END;' });
  const oldCust = await fixture(t, {
    'sample/Removed.cdb': substantive,
    'sample/Retained.cdb': '/* past DML */ MERGE INTO example_tab e USING sample_tab s ON (e.id = s.id);',
    'sample/Moved.cdb': 'CREATE INDEX example_idx ON example_tab(id);',
    'sample/Modified.cdb': 'BEGIN NULL; END;',
    'sample/Blank.cdb': '    \n',
    'sample/Comments.cdb': '/* unchanged */\nREM no work\nPROMPT commented text\n  /\n-- nothing',
    'sample/Other.sql': 'UPDATE sample_tab SET id = 1;',
  });
  const newCust = await fixture(t, {
    'sample/Retained.cdb': '/* past DML */ MERGE INTO example_tab e USING sample_tab s ON (e.id = s.id);',
    'sample/source/sample/Moved.cdb': 'CREATE INDEX example_idx ON example_tab(id);',
    'sample/Modified.cdb': '-- delivery removed the body',
  });
  const config = [{ label: '23.2.7', core, cust: oldCust }, { label: '25.2.6', core, cust: newCust }];
  const [before, delivered] = await Promise.all(config.map(release => indexRelease({ ...release, workers: 0 })));
  const replay = await migrationReplay(config, before, delivered);
  const overview = listReplay(replay);
  assert.equal(overview.total, 0);
  assert.deepEqual(overview.counts, {});
  assert.equal(overview.continuity.target, '25R2');
  assert.deepEqual([overview.continuity.scanned, overview.continuity.substantive, overview.continuity.empty, overview.continuity.incomplete], [6, 4, 2, 0]);
  assert.equal(Object.hasOwn(overview.continuity, 'rows'), false);
  const report = listReplay(replay, { view: 'delivery-continuity' });
  assert.deepEqual(report.items.map(item => [item.name, item.status, item.line, item.newCustLine]), [
    ['Modified', 'modified', 1, null], ['Moved', 'moved', 1, 1], ['Removed', 'removed', 6, null], ['Retained', 'retained', 1, 1],
  ]);
  assert.equal(report.items[2].oldCustLine, 6);
  assert.equal(report.items[1].newPath, 'sample/source/sample/Moved.cdb');
  assert.ok(!JSON.stringify(report).includes('contents stay local'));
  assert.equal(listReplay(replay, { view: 'delivery-continuity', status: 'retained', q: 'sample' }).total, 1);
  assert.equal(listReplay(replay, { view: 'delivery-continuity', limit: 1, offset: 2 }).items[0].name, 'Removed');
});

test('marks source changes and read failures without treating unavailable sources as substantive', async t => {
  const core = await fixture(t, { 'sample/Core.sql': 'SELECT 1 FROM dual;' });
  const cust = await fixture(t, { 'sample/Changed.cdb': 'BEGIN NULL; END;', 'sample/Missing.cdb': 'BEGIN NULL; END;' });
  const before = await indexRelease({ label: '23.2.7', core, cust, workers: 0 });
  const delivered = await indexRelease({ label: '26R1-GA', core, cust, workers: 0 });
  await Promise.all([
    writeFile(path.join(cust, 'sample', 'Changed.cdb'), '-- newer text'),
    rm(path.join(cust, 'sample', 'Missing.cdb'), { force: true }),
  ]);
  const review = await inspectDeliveryContinuity(before, delivered, { label: '26R1-GA', core });
  assert.deepEqual([review.target, review.substantive, review.empty, review.incomplete], ['26R1', 0, 0, 2]);
  assert.deepEqual(review.rows.map(row => [row.name, row.inspection, row.line]), [['Changed', 'source-changed', 1], ['Missing', 'unreadable', 1]]);
  assert.equal(await inspectDeliveryContinuity(before, delivered, { label: 'planning', core }), null);
  assert.equal(await inspectDeliveryContinuity(before, delivered, { label: '25.1.9', core }), null);
});

test('separates exact operation occurrences, changed literals and prior target locations across script types', async t => {
  const baselineCore = await fixture(t, { 'sample/Install.upg': "UPDATE sample_tab SET state = 'Done' WHERE id = 1;" });
  const deliveredCore = await fixture(t, {
    'sample/Install.upg': "-- existing operation\nupdate sample_tab set state = 'Done' where id = 1;",
    'sample/MoveToDdl.ddl': 'ALTER TABLE sample_tab ADD new_value VARCHAR2(20 CHAR);',
  });
  const oldCust = await fixture(t, {
    'sample/Removed.cdb': "UPDATE sample_tab\n SET state = q'[Done]' WHERE id = 1;\n" +
      "UPDATE sample_tab SET state = 'Different' WHERE id = 2;\nALTER TABLE sample_tab ADD new_value VARCHAR2(20 CHAR);\n" +
      "UPDATE sample_tab SET note = 'No exact target' WHERE id = 3;",
  });
  const newCust = await fixture(t, {
    'sample/Replacement.dmlsource': "BEGIN\n EXECUTE IMMEDIATE q'[update sample_tab set state = 'Done' where id = 1]';\nEND;\n/",
    'sample/Changed.dml': "UPDATE sample_tab SET state = 'different' WHERE id = 2;",
  });
  const release = { label: '25.2.6', core: deliveredCore, cust: newCust };
  const [before, after] = await Promise.all([indexRelease({ label: '23.2.7', core: baselineCore, cust: oldCust }), indexRelease(release)]);
  const result = await inspectDeliveryContinuity(before, after, release);
  const [row] = result.rows;
  const { operations } = row;
  assert.equal(row.status, 'removed');
  assert.equal(operations.classification, 'some-captured');
  assert.equal(operations.total, 4);
  assert.equal(operations.exact, 2);
  const [dml, ddl, different] = operations.evidence;
  assert.equal(dml.line, 1);
  assert.deepEqual(dml.matches.map(match => [match.layer, match.kind, match.line, match.timing, match.contextDependent]), [
    ['Cust', 'dmlsource', 2, 'new-at-path', true], ['Core', 'upg', 2, 'present-at-same-path', false],
  ]);
  assert.equal(dml.matches[1].previous.line, 1);
  assert.equal(different.line, 3);
  assert.equal(different.matches.length, 0);
  assert.ok(different.candidates.some(match => match.path.endsWith('Changed.dml')));
  assert.equal(ddl.matches[0].kind, 'ddl');
  assert.ok(!JSON.stringify(result).includes('No exact target'));
});

test('binds Database_SYS descriptors to their own table and records typed declarations as schema evidence', async t => {
  const descriptor = table => `DECLARE\n table_name_ VARCHAR2(60) := '${table}';\n columns_ Database_SYS.ColumnTabType;\nBEGIN\n` +
    ` Database_SYS.Reset_Column_Table(columns_);\n Database_SYS.Set_Table_Column(columns_, 'ID', 'NUMBER(12,0)', 'N');\n` +
    ` Database_SYS.Create_Or_Replace_Table(table_name_, columns_, '&TABLESPACE');\n Database_SYS.Reset_Column_Table(columns_);\n` +
    ` Database_SYS.Set_Table_Column(columns_, 'ID');\n Database_SYS.Create_Constraint(table_name_, 'SAMPLE_PK', columns_, 'P');\nEND;\n/`;
  const model = `<ENTITY><NAME>Sample</NAME><COMPONENT>SAMPLE</COMPONENT>` +
    `<ATTRIBUTE><NAME>Id</NAME><DATATYPE>NUMBER</DATATYPE><IS_PRIMARY_KEY>TRUE</IS_PRIMARY_KEY></ATTRIBUTE></ENTITY>`;
  const oldCore = await fixture(t, { 'sample/Sample.entity': model });
  const newCore = await fixture(t, {
    'sample/Sample.entity': model,
    'sample/Replacement.ddlsource': 'ALTER TABLE sample_tab ADD id NUMBER(12, 0) NOT NULL;\n' +
      'ALTER TABLE sample_tab ADD CONSTRAINT sample_pk PRIMARY KEY (id);',
    'sample/Other.clnsource': descriptor('OTHER_TAB'),
  });
  const [oldCust, newCust] = await Promise.all([fixture(t, { 'sample/Removed.cdb': descriptor('SAMPLE_TAB') }), fixture(t, {})]);
  const release = { label: '25.2.6', core: newCore, cust: newCust };
  const [before, after] = await Promise.all([indexRelease({ label: '23.2.7', core: oldCore, cust: oldCust }), indexRelease(release)]);
  const { rows } = await inspectDeliveryContinuity(before, after, release);
  const [{ operations }] = rows;
  assert.equal(operations.exact, 0);
  assert.equal(operations.total, 4);
  assert.equal(operations.setupCalls, 2);
  assert.equal(operations.classification, 'schema-evidence');
  assert.equal(operations.schemaLocations, 2);
  assert.deepEqual(operations.evidence[0].schema.map(witness => [witness.kind, witness.comparison, witness.timing]), [
    ['ddlsource', 'same-declared-sql-type', 'new-at-path'], ['entity', 'same-type-family', 'present-at-same-path'],
  ]);
  assert.deepEqual(operations.evidence[1].schema.map(witness => [witness.kind, witness.comparison, witness.timing]), [
    ['ddlsource', 'same-key-name-and-columns', 'new-at-path'], ['entity', 'same-model-key-columns', 'present-at-same-path'],
  ]);
  assert.ok(after.files.some(file => file.kind === 'clnsource'));
});

test('prioritizes late new locations and reports both operation and earlier-location sampling', async t => {
  const plan = names => `DECLARE\n table_name_ VARCHAR2(60) := 'SAMPLE_TAB';\n columns_ Database_SYS.ColumnTabType;\nBEGIN\n` +
    names.map(name => ` Database_SYS.Set_Table_Column(columns_, '${name}', 'NUMBER', 'N');`).join('\n') +
    `\n Database_SYS.Create_Or_Replace_Table(table_name_, columns_, '&TABLESPACE');\nEND;\n/\n`;
  const model = names => '<ENTITY><NAME>Sample</NAME><COMPONENT>SAMPLE</COMPONENT>' +
    names.map(name => `<ATTRIBUTE><NAME>${name}</NAME><DATATYPE>NUMBER</DATATYPE></ATTRIBUTE>`).join('\n') + '</ENTITY>';
  const exact = "UPDATE sample_tab SET state = 'Approved' WHERE id = 1;";
  const similar = "UPDATE sample_tab SET description = 'Earlier' WHERE id = 2;";
  const [beforeCore, afterCore, oldCust, newCust] = await Promise.all([
    fixture(t, { 'sample/Sample.entity': model(['A', 'B']), 'sample/first/Sample.entity': model(['Z']),
      'sample/second/Sample.entity': model(['Z']), 'sample/third/Sample.entity': model(['Z']) }),
    fixture(t, { 'sample/Sample.entity': model(['A', 'B', 'Z']), 'sample/Data.dmlsource': exact + '\n' + similar.replace('Earlier', 'Later') }),
    fixture(t, { 'sample/Priority.cdb': plan(['A', 'B', 'Z']) + exact,
      'sample/Mixed.cdb': plan(['A']) + exact + '\n' + similar, 'sample/Earlier.cdb': plan(['Z']) }),
    fixture(t, {}),
  ]);
  const release = { label: '25.2.6', core: afterCore, cust: newCust };
  const [baseline, delivered] = await Promise.all([indexRelease({ label: '23.2.7', core: beforeCore, cust: oldCust }), indexRelease(release)]);
  const report = await inspectDeliveryContinuity(baseline, delivered, release, { maxEvidence: 2 });
  const rows = new Map(report.rows.map(row => [row.name, row.operations]));
  const priority = rows.get('Priority');
  assert.equal(priority.evidence[0].matches[0].timing, 'new-at-path');
  assert.equal(priority.evidence[1].schema[0].timing, 'new-at-path');
  assert.ok(priority.evidence[0].line > priority.evidence[1].line);
  const mixed = rows.get('Mixed');
  assert.deepEqual([mixed.exact, mixed.schemaLocations, mixed.candidateLocations], [1, 1, 1]);
  assert.equal(mixed.evidence.length, 2);
  assert.equal(mixed.evidenceLimited, true);
  const earlier = rows.get('Earlier');
  assert.equal(earlier.evidence.length, 1);
  assert.equal(earlier.evidence[0].schema[0].earlierElsewhereCount, 4);
  assert.equal(earlier.evidence[0].schema[0].earlierElsewhere.length, 2);
  assert.equal(earlier.evidenceLimited, true);
});
