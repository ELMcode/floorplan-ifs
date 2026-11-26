import assert from 'node:assert/strict';
import test from 'node:test';
import { listIssues } from '../ifs/lib/queries.mjs';

const files = ['Core', 'Cust', 'Cust'].map((layer, id) => ({ id, layer, name: 'File' + id, path: 'File' + id, component: 'DEMO' }));
const issue = (name, severity) => ({ code: 'DEMO', name, severity, line: 1 });
const index = { files, touched: [false, true, true], issues: [
  [issue('Core problem', 'error')],
  [issue('Note', 'info'), issue('Warning one', 'warning'), issue('Error one', 'error')],
  [issue('Warning two', 'warning'), issue('Error two', 'error'), issue('Dismissed', 'error')],
] };
const review = (_file, entry) => entry.name === 'Dismissed' ? 'Reviewed' : undefined;
const query = opts => listIssues(index, { triage: '1', layer: 'touched', ...opts }, review);

test('triage prioritizes errors before warnings and info across severity/page boundaries and preserves finding identities', () => {
  const first = query({ limit: 3 }), next = query({ offset: 3, limit: 3 });
  assert.deepEqual(first.counts, { error: 2, warning: 2, info: 1 });
  assert.deepEqual(first.items.map(item => [item.name, item.id, item.issueIndex]),
    [['Error one', 1, 2], ['Error two', 2, 1], ['Warning one', 1, 1]]);
  assert.deepEqual(next.items.map(item => item.name), ['Warning two', 'Note']);
  assert.equal(next.total, 5);
  assert.deepEqual(query({ offset: 12 }).items, []);
});

test('severity counts respect query, layers and dismissed state independently of the selected severity', () => {
  const selected = query({ severity: 'info' });
  assert.deepEqual(selected.counts, { error: 2, warning: 2, info: 1 });
  assert.deepEqual(selected.items.map(item => item.name), ['Note']);
  assert.deepEqual(query({ q: 'warning' }).counts, { error: 0, warning: 2, info: 0 });
  const all = query({ layer: 'all', severity: 'error', dismissed: '1' });
  assert.deepEqual(all.counts, { error: 4, warning: 2, info: 1 });
  assert.equal(all.total, 4);
  assert.equal(all.items.at(-1).dismissed, true);
});

test('specific warnings lead reference warnings through page boundaries while retaining source positions and all rule filters', () => {
  const row = (code, name, severity = 'warning') => ({ code, name, severity, line: 1 });
  const sample = { files, touched: index.touched, issues: [
    [row('UNRESOLVED', 'Core reference')],
    [row('UNRESOLVED', 'Generic first'), row('PLSQL_NULL_COMPARISON', 'Null check'), row('AMBIGUOUS', 'Generic second'),
      row('UNRESOLVED', 'Review separately', 'error')],
    [row('CALL_ARITY_MISMATCH', 'Call check'), row('UNRESOLVED', 'Dismissed'), row('DEMO', 'Info', 'info')],
  ] };
  const get = opts => listIssues(sample, { layer: 'touched', triage: '1', ...opts }, review);
  assert.deepEqual(get({}).items.map(i => [i.id, i.issueIndex]), [[1, 3], [1, 1], [2, 0], [1, 0], [1, 2], [2, 2]]);
  const boundary = get({ severity: 'warning', offset: 1, limit: 2 });
  assert.deepEqual(boundary.items.map(i => i.name), ['Call check', 'Generic first']);
  assert.deepEqual(boundary.counts, { error: 1, warning: 4, info: 1 });
  assert.equal(boundary.referenceWarnings, 2);
  assert.deepEqual(get({ warningGroup: 'reference' }).items.map(i => i.name), ['Generic first', 'Generic second']);
  const single = get({ code: 'UNRESOLVED' });
  assert.deepEqual(single.counts, { error: 1, warning: 1, info: 0 });
  assert.equal(single.referenceWarnings, 1);
  assert.equal(get({ layer: 'all', dismissed: '1', warningGroup: 'reference' }).total, 4);
  assert.equal(get({ severity: 'warning', warningGroup: 'reference', offset: 3 }).items.length, 0);
  assert.equal(get({ code: 'AMBIGUOUS', severity: 'warning' }).items[0].name, 'Generic second');
  assert.equal(get({ q: 'Null check' }).referenceWarnings, 0);
  assert.equal(get({ q: 'nothing matches' }).total, 0);
});
