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
  assert.equal(lost.newCustLine, null);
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

test('forecasts changed and missing Core routines when their package name still resolves', async t => {
  const packageBody = (type, keepRemoved) => `layer Core;
PROCEDURE Post(value_ IN ${type}) IS
BEGIN
  NULL;
END Post;
${keepRemoved ? 'PROCEDURE Legacy(value_ IN NUMBER) IS\nBEGIN\n NULL;\nEND Legacy;' : ''}
PROCEDURE Stable(value_ IN NUMBER) IS
BEGIN
  NULL;
END Stable;`;
  const caller = body => `layer Cust;
PROCEDURE Run IS
BEGIN
${body}
END Run;`;
  const oldCore = await input(t, { 'demo/Plan.plsql': packageBody('NUMBER', true) });
  const newCore = await input(t, { 'demo/Plan.plsql': packageBody('VARCHAR2', false) });
  const oldCust = await input(t, { 'demo/Work-Cust.plsql': caller(
    '  Plan_API.Post(1);\n  Plan_API.Legacy(1);\n  Plan_API.Stable(1);') });
  const delivered = await input(t, { 'demo/Work-Cust.plsql': caller(
    '  -- Shift the surviving reference below its original line.\n  Plan_API.Post(\'1\');\n  Plan_API.Stable(1);') });
  const config = [{ label: '23.2.7', core: oldCore, cust: oldCust }, { label: '25.2.6', core: newCore, cust: delivered }];
  const before = await indexRelease(config[0]);
  const after = await indexRelease(config[1]);
  const replay = await migrationReplay(config, before, after);
  const risks = new Map(replay.rows.map(item => [item.code, item]));
  assert.equal(replay.rows.length, 2);
  const changed = risks.get('REFERENCED_SIGNATURE_CHANGED');
  assert.equal(changed.member, 'Plan_API.Post');
  assert.equal(changed.status, 'still-reported');
  assert.equal(changed.newCustLine, 5);
  assert.equal(changed.beforeLine, 2);
  assert.equal(after.files[changed.newCore].name, 'Plan');
  const removed = risks.get('REFERENCED_MEMBER_MISSING');
  assert.equal(removed.member, 'Plan_API.Legacy');
  assert.equal(removed.status, 'addressed');
  assert.equal(removed.oldCustLine, 5);
  assert.equal(replay.changedCustWithAlarm, 1);
});

test('compares Marble action parameters without confusing their formatting with a new signature', async t => {
  const api = (datatype, indent) => `projection Orders;
component DEMO;
layer Core;
action Submit {
${indent}parameter OrderNo ${datatype};
}
action Retry {
${indent}parameter Attempts Number ${indent}(6, 0);
}
`;
  const from = await input(t, { 'demo/Orders.projection': api('Text', '  ') });
  const to = await input(t, { 'demo/Orders.projection': api('Integer', '    ') });
  const cust = await input(t, { 'demo/OrdersPage-Cust.client': `client OrdersPage;
component DEMO;
layer Cust;
projection Orders;
command SubmitOrder {
  execute {
    call Submit(OrderNo);
    call Retry(3);
  }
}
` });
  const releases = [{ label: 'initial', core: from, cust }, { label: 'target', core: to, cust }];
  const before = await indexRelease(releases[0]);
  const after = await indexRelease(releases[1]);
  const replay = await migrationReplay(releases, before, after);
  assert.deepEqual(replay.rows.map(({ code, member }) => [code, member]), [
    ['REFERENCED_SIGNATURE_CHANGED', 'Submit'],
  ]);
});

test('forecasts a changed view declaration underneath its Cust override', async t => {
  const oldCore = await input(t, { 'demo/Orders.views': 'VIEW Orders IS\n  SELECT id FROM orders_tab;\n' });
  const newCore = await input(t, { 'demo/Orders.views': 'VIEW Orders IS\n  SELECT id, status FROM orders_tab;\n' });
  const cust = await input(t, { 'demo/Orders-Cust.views': '@Override\nVIEW Orders IS\n  SELECT id, notes FROM orders_tab;\n' });
  const config = [{ label: 'before', core: oldCore, cust }, { label: 'after', core: newCore, cust }];
  const before = await indexRelease(config[0]), after = await indexRelease(config[1]);
  const replay = await migrationReplay(config, before, after);
  assert.ok(replay.rows.some(item => item.code === 'CORE_DECLARATION_CHANGED' && item.member === 'Orders' &&
    item.beforeLine === 1 && item.afterLine === 1));
});

test('pairs multiple script call arities and catches a report fallback to a Cust package', async t => {
  const method = type => `PROCEDURE Post(value_ IN ${type}, status_ IN NUMBER DEFAULT 0) IS
BEGIN
  NULL;
END Post;
`;
  const previous = await input(t, { 'demo/Worker.plsql': 'layer Core;\n' + method('NUMBER') + `
PROCEDURE Legacy IS
BEGIN
  NULL;
END Legacy;
` });
  const target = await input(t, { 'demo/Worker.plsql': 'layer Core;\n' + method('VARCHAR2') });
  const cust = await input(t, {
    'demo/Install.sql': 'BEGIN\n  Worker_API.Post(1);\n  Worker_API.Post(2, 3);\nEND;',
    'demo/OrderReport-Cust.rdf': 'BEGIN\n  Worker_API.Legacy();\nEND;',
    'demo/Worker-Cust.plsql': 'layer Cust;\nPROCEDURE Extra IS\nBEGIN\n NULL;\nEND Extra;',
  });
  const config = [{ label: 'before', core: previous, cust }, { label: 'after', core: target, cust }];
  const before = await indexRelease(config[0]), after = await indexRelease(config[1]);
  const replay = await migrationReplay(config, before, after);
  const script = replay.rows.filter(row => row.code === 'REFERENCED_SIGNATURE_CHANGED');
  assert.deepEqual(script.map(row => row.line), [2, 3]);
  assert.equal(new Set(script.map(row => row.referenceKey)).size, 2);
  const report = replay.rows.find(row => row.code === 'REFERENCED_MEMBER_MISSING');
  assert.equal(report?.member, 'Worker_API.Legacy');
  assert.equal(after.files[report.newCore].layer, 'Core');
});
