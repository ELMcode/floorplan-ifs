import assert from 'node:assert/strict';
import test from 'node:test';
import { fileObjectMap } from '../ifs/lib/file-object-map.mjs';
import { keyForMember } from '../ifs/lib/parse.mjs';
import { canvasLayout } from '../ifs/assets/continuous-layout.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { indexRelease } from '../ifs/lib/index.mjs';
import { renderIfsMap } from '../ifs/lib/map.mjs';

test('all file declarations and links preserve physical identity, overload alternatives and exact object endpoints', () => {
  const members = Array.from({ length: 180 }, (_, i) => ({ name: 'Run' + i, kind: 'procedure', line: 3 + i }));
  const file = (id, layer) => ({ id, name: 'Shared', path: 'demo/Shared.plsql', layer, component: 'DEMO',
    kind: 'plsql', line: 1, members: [...members] });
  const origin = file(0, 'Core'), overlay = file(1, 'Cust');
  const call = { source: 1, target: 0, kind: 'call', sourceMember: keyForMember(members[0]),
    targetMembers: members.slice(0, 25).map(keyForMember) };
  const self = { source: 0, target: 0, kind: 'local-call', sourceMember: keyForMember(members[0]), targetMember: keyForMember(members[1]) };
  const runtime = { ...call, effectiveOnly: true, kind: 'runtime' };
  const root = { source: 0, target: 1, kind: 'layers' };
  const index = { files: [origin, overlay], out: [[root, self], [call]], incoming: [[call, self], [root]],
    objectOut: [[], [runtime]], objectIncoming: [[runtime], []] };
  const graph = fileObjectMap(index, 0);
  assert.equal(graph.scope.total, 181);
  assert.equal(graph.scope.neighbors, 2);
  assert.equal(graph.links.length, 27);
  assert.ok(graph.links.filter(link => link[2] === 'call').every(link => link[4] === 'possible overload'));
  assert.equal(graph.links.find(link => link[2] === 'local-call')[3], 1);
  const physical = graph.files.filter(item => item.label === 'Run0');
  assert.deepEqual(physical.map(node => [node.ref, node.layer, node.external]), [['0/3:procedure:RUN0', 'Core', false], ['1/3:procedure:RUN0', 'Cust', true]]);
  const layout = canvasLayout(graph.files, 'DEMO', 1000, 1);
  assert.ok(layout.bands.some(b => b.external && b.key.includes('Cust')));
  assert.ok(layout.bands.some(b => !b.external && b.key.includes('Core')));
  const isolated = graph.files.find(node => node.label === 'Run179');
  assert.ok(isolated && graph.links.every(([from, to]) => isolated.id !== from && isolated.id !== to));
  assert.ok(graph.links.every(([from, to]) => graph.files[from] && graph.files[to]));
});

test('indexing keeps every matching overload for a call with ambiguous argument types', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ifs-object-overloads-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const procedures = Array.from({ length: 25 }, (_, i) =>
    'PROCEDURE Run(x_ Type_' + i + ') IS\nBEGIN\n NULL;\nEND;').join('\n');
  await writeFile(path.join(root, 'Worker.plsql'), 'component DEMO;\nlayer Core;\n' + procedures);
  for (const name of ['Caller', 'CallerTwo']) await writeFile(path.join(root, name + '.plsql'),
    'component DEMO;\nlayer Core;\nPROCEDURE Invoke IS\nBEGIN\n Worker_API.Run(x_);\nEND;');
  const index = await indexRelease({ label: 'Demo', core: root });
  const caller = index.files.find(f => f.name === 'Caller');
  const graph = fileObjectMap(index, caller.id);
  const [first, second] = index.out.flat().filter(edge => edge.kind === 'call');
  assert.strictEqual(first.targetMembers, second.targetMembers);
  assert.equal(graph.scope.neighbors, 25);
  assert.equal(graph.links.length, 25);
  assert.ok(graph.links.every(edge => edge[3] === 1 && edge[4] === 'possible overload'));
});

test('native layouts pair verified member overrides without pairing an aggregate file root with a method', () => {
  const member = { kind: 'procedure', name: 'Run', line: 4 };
  const key = keyForMember(member);
  const file = (id, layer) => ({ id, name: 'Orders', path: 'Orders.plsql', layer, component: 'DEMO', kind: 'plsql', members: [member], line: 1 });
  const edge = { source: 1, target: 0, sourceMember: key, targetMember: key, kind: 'overrides', line: 4, name: 'Run' };
  const index = { label: 'Demo', files: [file(0, 'Core'), file(1, 'Cust')], out: [[], [edge]], incoming: [[edge], []] };
  const pairs = ref => {
    const html = renderIfsMap(index, 0, 1, { ref, direction: 'outgoing', depth: 1 });
    return JSON.parse(/window\.FLOORPLAN = (.*?);<\/script>/s.exec(html)[1]).ifs.architecture.pairs;
  };
  assert.deepEqual(pairs('1/'), []);
  assert.equal(pairs('1/' + key).length, 1);
});
