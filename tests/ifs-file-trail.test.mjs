import test from 'node:test';
import assert from 'node:assert/strict';
import { fileNeighbors, verifiedFileTrail } from '../ifs/lib/file-trail.mjs';
import { componentFileMap } from '../ifs/lib/component-file-map.mjs';
import { renderIfsMap } from '../ifs/lib/map.mjs';

function fixture() {
  const files = Array.from({length: 82}, (_, id) => {
    const name = 'Unit' + String(id).padStart(2, '0');
    return { id, name, path: name + '.plsql', kind: 'plsql', component: id < 45 ? 'LOCAL' : 'NEIGHBOR',
      layer: id % 2 ? 'Cust' : 'Core', lines: 12 };
  });
  const out = files.map(() => []), incoming = files.map(() => []);
  const add = (source, target, kind, line) => {
    const edge = { source, target, kind, name: files[target].name, line };
    out[source].push(edge);
    incoming[target].push(edge);
  };
  for (let i = 40; i < 80; i++) add(0, i, 'call', 2);
  add(0, 77, 'read', 7);
  add(80, 77, 'write', 9);
  return { files, out, incoming, label: 'Release', touched: files.map(() => true),
    components: new Map([['LOCAL', files.slice(0,45).map(f => f.id)]]) };
}

test('global navigation finds owned files on other pages and all external neighbors', () => {
  const index = fixture();
  const drawn = componentFileMap(index, {component:'LOCAL'}).files.map(f => f.id);
  assert.ok(!drawn.includes(42) && !drawn.includes(79));
  const first = fileNeighbors(index, 0, {}), next = fileNeighbors(index, 0, {offset:20});
  assert.equal(first.total, 40);
  assert.equal(new Set([...first.items,...next.items].map(file => file.id)).size, 40);
  const [match] = fileNeighbors(index, 0, {q:'unit77'}).items;
  assert.deepEqual(match.relations, ['call','read']);
  assert.equal(match.count, 2);
  assert.deepEqual(fileNeighbors(index, 77, {direction:'incoming', q:'write'}).items.map(n => n.id), [80]);
});

test('a chosen path can reverse direction while preserving source lines and parallel relationships', () => {
  const index = fixture();
  const trace = verifiedFileTrail(index, 0, 'o77,i80');
  assert.deepEqual(trace.nodes, [0,77,80]);
  assert.deepEqual(trace.links.map(e => e.kind), ['call','read','write']);
  assert.match(trace.steps[1], /Used by.*Unit80.plsql.*L9/);
  const html = renderIfsMap(index, 0, 123, {id:0, trail:'o77,i80', export:'1'});
  assert.ok(html.includes('selected dependency path') && html.includes('Unit80.plsql') && !html.includes('ifs-map-walk.js'));
  for (const invalid of ['o77,o80','o77,i0','o77,i9999','o77,','__proto__','i-1','', 'o1,'.repeat(200)]) {
    assert.equal(verifiedFileTrail(index, 0, invalid), null);
  }
});
