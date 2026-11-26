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
