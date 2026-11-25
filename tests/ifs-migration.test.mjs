import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexRelease } from '../ifs/lib/index.mjs';
import { listReplay, migrationReplay } from '../ifs/lib/migration.mjs';
import { compareReleases } from '../ifs/lib/queries.mjs';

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

test('forecasts a new Core SQL ambiguity against the existing Cust column definition', async t => {
  const entity = (name, attribute) => `<ENTITY><NAME>${name}</NAME><COMPONENT>DEMO</COMPONENT>
<ATTRIBUTES><ATTRIBUTE>
<NAME>${attribute}</NAME><DATATYPE>TEXT</DATATYPE>
</ATTRIBUTE></ATTRIBUTES></ENTITY>`;
  const read = from => `layer Core;
PROCEDURE Read_Bin IS
  value_ VARCHAR2(40);
BEGIN
  SELECT label_code INTO value_
    FROM ${from};
END Read_Bin;`;
  const base = {
    'demo/Bin.entity': entity('Bin', 'BinId'),
    'demo/Label.entity': entity('Label', 'LabelCode'),
  };
  const oldCore = await input(t, { ...base, 'demo/Dispatch.plsql': read('label_tab l') });
  const newCore = await input(t, { ...base, 'demo/Dispatch.plsql': read('label_tab l, bin_tab b') });
  const oldCust = await input(t, { 'demo/Bin-Cust.entity': entity('Bin', 'LabelCode') });
  const delivered = await input(t, { 'demo/Bin-Cust.entity': entity('Bin', 'LocalLabel') });
  const config = [{ label: 'old', core: oldCore, cust: oldCust }, { label: 'new', core: newCore, cust: delivered }];
  const [before, after] = await Promise.all(config.map(release => indexRelease(release)));
  const replay = await migrationReplay(config, before, after);
  const found = replay.rows.filter(row => row.code === 'CORE_COLUMN_AMBIGUITY');
  assert.deepEqual(found.map(row => [row.member, row.path, row.oldCustLine, row.beforeLine, row.afterLine, row.status]), [
    ['LABEL_CODE', 'demo/Bin-Cust.entity', 3, 2, 5, 'addressed'],
  ]);
  assert.equal(after.files[found[0].newCore].name, 'Dispatch');
  assert.equal(replay.changedCustWithAlarm, 1);
  for (const placement of ['outside', 'inside']) {
    const current = entity('Bin', 'LabelCode');
    const edit = placement === 'outside' ? '<!-- document edit -->\n' + current : current.replace('<NAME>LabelCode', '<!-- review note -->\n<NAME>LabelCode');
    const incidental = await input(t, { 'demo/Bin-Cust.entity': edit });
    const target = { ...config[1], cust: incidental };
    const afterEdit = await indexRelease(target);
    if (placement === 'outside') {
      assert.ok(compareReleases(before, afterEdit).risks.some(risk => risk.code === 'CORE_COLUMN_AMBIGUITY' && risk.line === 4));
    }
    const still = await migrationReplay([config[0], target], before, afterEdit);
    const active = still.rows.find(risk => risk.code === 'CORE_COLUMN_AMBIGUITY');
    assert.deepEqual([active?.status, active?.oldCustLine, active?.newCustLine], ['still-reported', 3, 4]);
  }
});

test('keeps an existing Core ambiguity out of upgrade forecasts after it moves to another line', async t => {
  const entity = (name, attr) => `<ENTITY><NAME>${name}</NAME><COMPONENT>DEMO</COMPONENT>
<ATTRIBUTES><ATTRIBUTE><NAME>${attr}</NAME><DATATYPE>NUMBER</DATATYPE></ATTRIBUTE></ATTRIBUTES></ENTITY>`;
  const query = 'PROCEDURE Read_Bin IS\nBEGIN\nSELECT label_code FROM label_tab l, bin_tab b;\nEND;';
  const models = { 'demo/Bin.entity': entity('Bin', 'BinId'), 'demo/Label.entity': entity('Label', 'LabelCode') };
  const before = await input(t, { ...models, 'demo/Dispatch.plsql': query });
  const after = await input(t, { ...models, 'demo/Dispatch.plsql': '-- moved source\n' + query });
  const cust = await input(t, { 'demo/Bin-Cust.entity': entity('Bin', 'LabelCode') });
  const config = [{ label: 'before', core: before, cust }, { label: 'after', core: after, cust }];
  const [oldGraph, targetGraph] = await Promise.all(config.map(release => indexRelease(release)));
  assert.ok(targetGraph.issues.flat().some(issue => issue.code === 'COLUMN_AMBIGUOUS'));
  const replay = await migrationReplay(config, oldGraph, targetGraph);
  assert.ok(!replay.rows.some(row => row.code === 'CORE_COLUMN_AMBIGUITY'));
  const twice = query.replace('\nEND;', '\nSELECT label_code FROM label_tab l, bin_tab b;\nEND;');
  const repeated = await input(t, { ...models, 'demo/Dispatch.plsql': twice });
  const repeatedGraph = await indexRelease({ label: 'repeated', core: repeated, cust });
  const additional = compareReleases(oldGraph, repeatedGraph).risks.filter(row => row.code === 'CORE_COLUMN_AMBIGUITY');
  assert.deepEqual(additional.map(risk => [risk.afterLine, risk.coreOccurrences]), [[4, 1]]);
});

test('reviews a newly paired layered Core artifact only when both identities are unique', async t => {
  const original = await input(t, { 'demo/AlreadyPaired.storage': 'layer Core;\n-- baseline Core counterpart' });
  const target = await input(t, {
    'demo/Introduced.storage': 'layer Core;\n-- target Core definition',
    'demo/AlreadyPaired.storage': 'layer Core;\n-- still paired',
    'demo/model/demo/Ambiguous.storage': 'layer Core;\n-- first target',
    'demo/source/demo/Ambiguous.storage': 'layer Core;\n-- second target',
    'other/Elsewhere.storage': 'layer Core;\n-- outside the Cust component',
    'demo/History.sql': 'BEGIN NULL; END;',
  });
  const customization = {
    'demo/Introduced-Cust.storage': 'layer Cust;\n-- existing Cust definition',
    'demo/AlreadyPaired-Cust.storage': 'layer Cust;',
    'demo/Ambiguous-Cust.storage': 'layer Cust;',
    'demo/Elsewhere-Cust.storage': 'layer Cust;',
    'demo/History.sql': 'BEGIN NULL; END;',
  };
  const beforeCust = await input(t, customization);
  const afterCust = await input(t, { ...customization, 'demo/Introduced-Cust.storage': 'layer Cust;\n-- delivered edit' });
  const releases = [{ label: 'old', core: original, cust: beforeCust }, { label: 'new', core: target, cust: afterCust }];
  const [before, after] = await Promise.all(releases.map(release => indexRelease(release)));
  const comparison = compareReleases(before, after);
  const findings = comparison.risks.filter(risk => risk.code === 'CORE_COUNTERPART_ADDED');
  assert.deepEqual(findings.map(risk => [risk.file, risk.severity, risk.before, after.files[risk.after].path]), [
    ['Introduced', 'info', null, 'demo/Introduced.storage'],
  ]);
  const replay = await migrationReplay(releases, before, after);
  const reviews = replay.rows.filter(row => row.code === 'CORE_COUNTERPART_ADDED');
  assert.deepEqual(reviews.map(row => [row.oldCore, after.files[row.newCore].path, row.status]), [[null, 'demo/Introduced.storage', 'still-reported']]);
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
