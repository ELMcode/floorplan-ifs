import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexRelease } from '../ifs/lib/index.mjs';
import { listReplay, migrationReplay } from '../ifs/lib/migration.mjs';

async function input(t, files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-migration-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [file, contents] of Object.entries(files)) {
    const dest = path.join(root, file);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, contents);
  }
  return root;
}

const routine = (type, annotation = '') => 'layer ' + (annotation ? 'Cust' : 'Core') + ';\n' + annotation +
  '\nPROCEDURE Post(id_ IN ' + type + ') IS\nBEGIN\n NULL;\nEND;';
const projection = 'projection Order;\ncomponent DEMO;\nlayer Core;';
const custClient = target => 'client Work;\ncomponent DEMO;\nlayer Cust;\nprojection ' + target + ';';

test('migration replay forecasts against old Cust and then correlates line evidence with delivery', async t => {
  const oldCore = await input(t, {
    'demo/Order.plsql': routine('NUMBER'), 'demo/Old.projection': projection.replace('Order', 'Old') });
  const newCore = await input(t, { 'demo/Order.plsql': routine('VARCHAR2'), 'demo/Next.projection': projection.replace('Order', 'Next') });
  const oldCust = await input(t, { 'demo/Order-Cust.plsql': routine('NUMBER', '@Override'),
    'demo/Work-Cust.client': custClient('Old') });
  const delivered = await input(t, { 'demo/Order-Cust.plsql': routine('VARCHAR2', '@Override'),
    'demo/Work-Cust.client': custClient('Next') });
  const config = [{ label: '23', core: oldCore, cust: oldCust }, { label: '25', core: newCore, cust: delivered }];
  const [before, after] = await Promise.all(config.map(c => indexRelease(c)));
  const replay = await migrationReplay(config, before, after);
  assert.equal(replay.rows.length, 2);
  assert.equal(replay.counts.addressed, 2);
  assert.equal(replay.custChanges, 2);
  assert.equal(replay.changedCustWithAlarm, 2);
  assert.equal(replay.editCounts['forecast-alert'], 2);
  assert.equal(listReplay(replay, { view: 'edits' }).items[0].state, 'forecast-alert');
  const routineRisk = listReplay(replay, { q: 'SIGNATURE' }).items[0];
  assert.equal(routineRisk.code, 'OVERRIDE_SIGNATURE_CHANGED');
  assert.equal(routineRisk.oldCustLine, 3);
  assert.equal(routineRisk.newCustLine, 3);
  assert.equal(after.files[routineRisk.newCore].kind, 'plsql');
  const lost = replay.rows.find(row => row.code === 'DEPENDENCY_LOST');
  assert.equal(lost.newCore, null);
  assert.equal(lost.evidence, 'The failing reference is no longer observed in the delivered artifact.');
});

test('migration replay keeps unmodified Cust risks visible and avoids a causal claim', async t => {
  const a = await input(t, { 'demo/Order.plsql': routine('NUMBER') });
  const b = await input(t, { 'demo/Order.plsql': routine('VARCHAR2') });
  const c = await input(t, { 'demo/Order-Cust.plsql': routine('NUMBER', '@Override') });
  const config = [{ label: 'baseline', core: a, cust: c }, { label: 'target', core: b, cust: c }];
  const initial = await indexRelease(config[0]), final = await indexRelease(config[1]);
  const result = await migrationReplay(config, initial, final);
  assert.equal(result.custChanges, 0);
  assert.equal(result.counts.unchanged, 1);
  assert.equal(listReplay(result, { status: 'addressed' }).total, 0);
});
