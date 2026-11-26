import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewBlueprint, renderBlueprint } from '../ifs/lib/blueprint.mjs';
import { readDraft, saveDraft, verificationBasis } from '../ifs/lib/blueprint-model.mjs';
import { blueprintFiles, blueprintSource, resolveBlueprintSource, verifyBlueprintLinks } from '../ifs/lib/blueprint-sources.mjs';

test('local drafts preserve unfinished steps, references and acceptance evidence', () => {
  const model = { title: '', reference: 'CRIM-007', summary: 'Verify behavior after uplift',
    steps: [{ name: '', component: '', kind: 'projection', note: '', test: '', dependsOn: [] },
      { name: 'Verify', component: 'DEMO', kind: 'test', note: '', test: 'Review the response', dependsOn: [0] }] };
  const bytes = saveDraft(model);
  assert.deepEqual(readDraft(bytes), model);
  assert.throws(() => readDraft('{}'), /editable/);
  assert.throws(() => readDraft(bytes.replace('"CRIM-007"', '"'+ 'A'.repeat(81) + '"')), /size limit/);
  model.steps[1].dependsOn = [2];
  assert.throws(() => saveDraft(model), /prerequisite/);
});

test('IFS blueprint review spots a cycle, missing evidence and schema dependency ordering', () => {
  const plan = reviewBlueprint({ title: 'Warehouse change', steps: [
    { name: 'Extend model', component: 'demo', kind: 'entity', dependsOn: [1] },
    { name: 'Connect page', component: 'DEMO', kind: 'client', dependsOn: [0], test: 'Open test page' },
    { name: 'Add backing column', component: 'DEMO', kind: 'ddlsource' }
  ] });
  assert.equal(plan.issues.filter(i => i.severity === 'high').length, 2);
  assert.equal(plan.issues.filter(i => i.title === 'Acceptance criteria are missing').length, 2);
  assert.equal(plan.steps[0].component, 'DEMO');
  assert.ok(plan.issues.some(i => /ordering/.test(i.title)));
  const html = renderBlueprint(plan);
  assert.match(html, /Warehouse change/);
  assert.match(html, /connect-src 'none'/);
});

test('IFS blueprint accepts a bounded descriptive model of proposed work', () => {
  assert.throws(() => reviewBlueprint({ title: 'bad', steps: [{ name: 'A', component: 'DEMO', kind: 'entity', dependsOn: [2] }] }),
    /unknown dependency/);
  assert.throws(() => reviewBlueprint({ title: 'bad', steps: [{ name: 'A', component: '', kind: 'entity' }] }), /component/);
});

function fixture(label, root, paths) {
  const files = paths.map(([path, kind, hash], id) => ({ id, path, kind, hash: hash.repeat(43), name: path.split('/').at(-1).split('.')[0],
    layer: 'Cust', component: 'DEMO' }));
  return { label, roots: { Cust: root }, files, components: new Map([['DEMO', files.map(file => file.id)]]) };
}

test('draft links use release, root, layer, path and content across reordered indexes', async () => {
  const a = ['demo/Ticket.plsql', 'plsql', 'A'], b = ['demo/Order.plsql', 'plsql', 'B'], c = ['demo/Order.pltst','pltst','C'];
  const index = fixture('26R1', 'root1', [a, b, c]);
  const reordered = fixture('26R1', 'root1', [b, c, a]);
  const source = blueprintSource(index, index.files[1]), testSource = blueprintSource(index, index.files[2]);
  const reader = async () => '';
  assert.equal('id' in source, false);
  assert.deepEqual(blueprintFiles(index, { component: 'DEMO', kind: 'pltst', layer: 'Cust', mode: 'test' }).items, [testSource]);
  assert.equal(blueprintFiles(index, { component: 'DEMO', kind: 'pltst', layer: 'Core' }).total, 0);
  assert.equal(blueprintFiles(index, { component: '', kind: 'plsql' }).total, 0);
  assert.deepEqual(await resolveBlueprintSource([reordered], source, reader), { state: 'matched', release: 0, id: 0 });
  assert.equal((await resolveBlueprintSource([fixture('26R1','another-root',[b])], source, reader)).state, 'unavailable');
  assert.equal((await resolveBlueprintSource([fixture('26R2','root1',[b])], source, reader)).state, 'release');
  assert.equal((await resolveBlueprintSource([index], source, async () => null)).state, 'outdated');

  const step = { component: 'DEMO', kind: 'plsql', name: 'Validate order', note: '', test: 'The order is valid', layer: 'Cust',
    dependsOn: [], source, testSource };
  step.report = { status: 'passed', evidence: 'Run 17 observed one valid order', at: '2026-01-01T00:00:00.000Z', basis: verificationBasis(step) };
  const model = { title: 'Order check', reference: '', summary: '', steps: [step] };
  assert.deepEqual(readDraft(saveDraft(model)), model);
  assert.equal((await verifyBlueprintLinks(reviewBlueprint(model), [reordered], reader)).issues.length, 0);
  reordered.files[0].hash = 'D'.repeat(43);
  const changed = await verifyBlueprintLinks(reviewBlueprint(model), [reordered], reader);
  assert.deepEqual(changed.steps.map(s => [s.sourceState, s.testSourceState]), [['changed','matched']]);
  assert.match(changed.steps[0].resultScope, /Historical/);
  assert.match(renderBlueprint(changed), /Run 17 observed one valid order/);
  step.test = 'Verify a new rule';
  assert.match((await verifyBlueprintLinks(reviewBlueprint(model), [index], reader)).steps[0].resultScope, /Historical/);
  assert.throws(() => saveDraft({ ...model, steps: [{ ...step, kind: 'client' }] }), /differs/);
});

test('new proposed files and unexecuted tests stay separate from manually reported observations', async () => {
  const step = { name: 'Planned test', component: 'FUTURE', kind: 'mkd', dependsOn: [], note: '', test: 'GET returns a row',
    layer: 'Cust', targetRelease: '26R2', plannedPath: 'future/tests/ListOrders.mkd' };
  const model = { title: 'Future service', reference: '', summary: '', steps: [step] };
  assert.deepEqual(readDraft(saveDraft(model)), model);
  assert.match(renderBlueprint(reviewBlueprint(model)), /Test status · Not run/);
  const custom = { ...model, steps: [{ ...step, kind: 'other', plannedKind: 'interface manifest', plannedPath: 'future/new.interface' }] };
  assert.deepEqual(readDraft(saveDraft(custom)), custom);
  assert.match(renderBlueprint(reviewBlueprint(custom)), /interface manifest/);
  for (const plannedPath of ['../outside', 'C:/outside', '/outside']) assert.throws(() => saveDraft({ ...model, steps: [{ ...step, plannedPath }] }), /relative/);
  step.report = { status: 'blocked', at: '2026-05-01T10:00:00.000Z', basis: verificationBasis(step), evidence: '' };
  const review = await verifyBlueprintLinks(reviewBlueprint(model), [], () => { throw Error('Unexpected disk access'); });
  assert.ok(review.issues.some(i => i.title === 'Manually reported test blocked'));
  assert.ok(review.issues.some(i => i.title === 'Reported result has no evidence'));
});
