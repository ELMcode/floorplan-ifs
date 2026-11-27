import assert from 'node:assert/strict';
import test from 'node:test';
import { componentFileMap, continuousFileGraph } from '../ifs/lib/component-file-map.mjs';
import { adjacency, canvasLayout, fileContext, windowFiles } from '../ifs/assets/continuous-layout.mjs';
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

test('downloaded file maps keep file names and omit source directories, editor actions, and parent links', () => {
  const index = fixture();
  index.files[0].path = 'internal/source/Unit00.plsql';
  const options = { level: 'files', component: 'HOME', parentMap: '/map?component=DEMO', q: 'Unit00' };
  const live = renderIfsMap(index, 0, 42, options);
  assert.match(live, /internal\/source\/Unit00\.plsql/);
  assert.match(live, /ifs-map-source\.js/);
  assert.match(live, /investigation-drawer\.js/);
  const exported = renderIfsMap(index, 0, 42, { ...options, export: '1' });
  assert.match(exported, /Unit00\.plsql/);
  assert.doesNotMatch(exported, /internal\/source|ifs-map-source\.js|data-ifs-editor|investigation-drawer|\/api\/investigate|parentMap|\/api\/source\?/);
});

test('continuous scope includes every owned file and direct external neighbor and preserves typed evidence counts', () => {
  const index = fixture();
  const repeat = { ...index.out[0][1], line: 3 };
  index.out[0].push(repeat);
  index.incoming[repeat.target].push(repeat);
  const graph = continuousFileGraph(index, { component: 'home', page: 2 });
  assert.deepEqual([graph.scope.total, graph.scope.start, graph.scope.end, graph.scope.neighbors, graph.scope.lastPage], [43, 1, 43, 32, 0]);
  assert.equal(graph.files.length, 75);
  assert.deepEqual(graph.links.find(edge => edge[1] === repeat.target), [0, repeat.target, 'call', 2]);
  assert.ok(!graph.links.some(([from, to]) => from === 74 && to === 43));
  assert.deepEqual(Object.keys(graph.files[0]).sort(), ['component', 'id', 'kind', 'layer', 'path']);
  assert.equal(continuousFileGraph(index, { component: 'home', neighbors: '0' }).files.length, 43);
  assert.deepEqual(continuousFileGraph(index, { component: 'home', q: 'unit00', relations: 'write' }).links, [[74, 0, 'write', 1]]);
});

test('continuous highlight walks each direction independently through cycles', () => {
  const graph = adjacency([[0, 1], [1, 2], [2, 3], [3, 2], [0, 4], [5, 3]]);
  assert.deepEqual([...fileContext(1, graph, 'both', 'full').files].sort(), [0, 1, 2, 3]);
  assert.deepEqual([...fileContext(1, graph, 'incoming', 'full').files], [1, 0]);
  assert.equal(fileContext(1, graph, 'both', 'direct').links.size, 2);
});

test('canvas culls in two dimensions and can reach the last external file without pagination', () => {
  const files = Array.from({ length: 9000 }, (_, id) => ({ id, kind: 'plsql', component: id < 7000 ? 'HOME' : 'EXTERNAL' }));
  const layout = canvasLayout(files, 'HOME', 1000, 3);
  for (const id of [0, 73, 5270, 8999]) {
    const { x, y } = layout.positions.get(id);
    const view = windowFiles(layout, x, y, 800, 600);
    assert.ok(view.files.some(f => f.id === id));
    assert.ok(view.files.length < 80);
    assert.equal(new Set(view.files.map(f => f.id)).size, view.files.length);
  }
  const focus = canvasLayout(files.slice(-10), 'HOME', 1000, 1, 8999);
  assert.equal(focus.bands[0].files[0].id, 8999);
});
