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
