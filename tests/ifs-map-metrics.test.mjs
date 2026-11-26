import assert from 'node:assert/strict';
import test from 'node:test';
import { renderIfsMap } from '../ifs/lib/map.mjs';

const files = [
  { component: 'EXAMPLE', path: 'Core.projection', kind: 'projection', layer: 'Core', lines: 40 },
  { component: 'EXAMPLE', path: 'Cust.projection', kind: 'projection', layer: 'Cust', lines: 7 },
  { component: 'OTHER', path: 'Reference.plsql', kind: 'plsql', layer: 'Core', lines: 13 }
].map((file, id) => ({ ...file, id, name: file.path.split('.')[0], line: 1, members: [] }));
const edges = ['call', 'read', 'write', 'local-call', 'generated-call', 'overrides', 'include']
  .map((kind, i) => ({ kind, source: 1, target: 2, name: 'Reference', line: i + 1 }));
const index = { label: 'Demo', files, out: [[], edges, []], incoming: [[], [], edges],
  components: new Map([['EXAMPLE', [0, 1]], ['OTHER', [2]]]) };
function map(options) {
  const html = renderIfsMap(index, 0, 12, options);
  return JSON.parse(html.match(/window\.FLOORPLAN = (\{[^\n]+\});<\/script>/)[1]);
}
test('component maps aggregate indexed source lines and physical projection files for visible components', () => {
  const graph = map({ export: '1' });
  assert.equal(graph.meta.ifsMapLevel, 'components');
  assert.deepEqual(graph.meta.counts, { files: 3, loc: 60, projectionFiles: 2, unassigned: 0 });
  const card = graph.nodes.find(item => item.label === 'EXAMPLE');
  assert.deepEqual([card.stats.files, card.stats.loc, card.stats.projectionFiles], [2, 47, 2]);
  assert.equal(card.stats.endpoints, undefined);
  assert.deepEqual(graph.links.find(link => link.k === 'data').relations, {read: 1, write: 1});
});
test('file map statistics reflect the page and its visible neighbors', () => {
  const graph = map({ level: 'files', component: 'EXAMPLE', q: 'Cust', export: '1' });
  assert.equal(graph.meta.ifsMapLevel, 'files');
  assert.deepEqual(graph.meta.counts, { files: 2, loc: 20, projectionFiles: 1, unassigned: 0 });
});

test('calls and overrides use their semantic color families and retain their IFS relationship kinds', () => {
  const graph = map({ component: 'EXAMPLE', export: '1' });
  const groups = Object.fromEntries(graph.links.map(link => [link.k, link.relations]));
  assert.deepEqual(groups.call, { call: 1, 'local-call': 1, 'generated-call': 1 });
  assert.deepEqual(groups.config, { overrides: 1 });
  assert.deepEqual(groups.import, { include: 1 });
});
