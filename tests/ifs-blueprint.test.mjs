import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewBlueprint, renderBlueprint } from '../ifs/lib/blueprint.mjs';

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
