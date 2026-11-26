import assert from 'node:assert/strict';
import test from 'node:test';
import { componentFileMap } from '../ifs/lib/component-file-map.mjs';
import { renderIfsMap } from '../ifs/lib/map.mjs';

function fixture() {
  const files = Array.from({ length: 75 }, (_, id) => {
    const name = 'Unit' + String(id).padStart(2, '0');
    return { id, name, path: name + '.plsql', kind: 'plsql', component: id < 43 ? 'HOME' : 'PEER',
      layer: id % 2 ? 'Cust' : 'Core', lines: 5 };
  });
  const out = files.map(() => []), incoming = files.map(() => []);
  const add = (source, target, kind) => {
    const edge = { source, target, kind, name: 'Demo', line: 1 };
    out[source].push(edge);
    incoming[target].push(edge);
  };
  add(0, 1, 'layers');
  for (let id = 43; id < 74; id++) add(0, id, 'call');
  add(74, 0, 'write');
  add(74, 43, 'read');
  return { files, out, incoming, touched: files.map(file => file.layer === 'Cust'), label: 'Demo',
    components: new Map([['HOME', files.slice(0, 43).map(file => file.id)]]) };
}

test('component map pages all owned files and bounds external neighbors without duplicate internal edges', () => {
  const index = fixture();
  const map = componentFileMap(index, { component: 'home' });
  assert.deepEqual([map.scope.total, map.scope.start, map.scope.end, map.scope.neighbors, map.scope.neighborTotal], [43, 1, 40, 24, 32]);
  assert.equal(map.edges.length, 25);
  assert.deepEqual(map.scope.relationKinds, ['call', 'layers', 'write']);
  const last = componentFileMap(index, { component: 'HOME', page: '99' });
  assert.deepEqual(last.files.map(file => file.id), [40, 41, 42]);
  assert.deepEqual(componentFileMap(index, { component: 'HOME', neighbors: '0' }).edges.map(e => e.kind), ['layers']);
});

test('incoming, scope, search and relationship filters retain only evidenced connections', () => {
  const index = fixture();
  const filtered = componentFileMap(index, { component: 'HOME', q: 'unit00', relations: 'write' });
  assert.deepEqual(filtered.files.map(f => f.id), [0, 74]);
  assert.deepEqual(filtered.edges.map(e => e.kind), ['write']);
  assert.ok(componentFileMap(index, { component: 'HOME', layer: 'touched' }).files.every(f => f.layer === 'Cust'));
  assert.equal(componentFileMap(index, { component: 'HOME', kinds: 'entity' }).scope.total, 0);
  assert.equal(componentFileMap(index, { component: 'UNKNOWN' }), null);
});

test('empty filtered maps can be reopened and filtered in the viewer; exports omit index navigation', () => {
  const options = { level: 'files', component: 'HOME', q: 'missing' };
  assert.match(renderIfsMap(fixture(), 0, 42, options), /no matching files/);
  const offline = renderIfsMap(fixture(), 0, 42, { ...options, export: '1' });
  assert.doesNotMatch(offline, /ifs-map-filters|"filesByNode"/);
});
