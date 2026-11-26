import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewBlueprint, renderBlueprint } from '../ifs/lib/blueprint.mjs';
import { readDraft, saveDraft } from '../ifs/lib/blueprint-model.mjs';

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
  assert.equal(plan.issues.filter(i => i.title === 'Acceptance evidence is missing').length, 2);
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
