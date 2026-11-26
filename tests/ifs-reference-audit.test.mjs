import assert from 'node:assert/strict';
import test from 'node:test';
import { keyForMember } from '../ifs/lib/parse.mjs';
import { compareReferenceEdges } from '../tools/ifs-reference-audit.mjs';

function fixture() {
  const files = [
    { id: 0, layer: 'Core', path: 'sales/Overview.client', kind: 'client', name: 'Overview', line: 1,
      members: [{ kind: 'command', name: 'ReleaseCommand', line: 7 }] },
    { id: 1, layer: 'Core', path: 'sales/Orders.projection', kind: 'projection', name: 'Orders', line: 1,
      members: [{ kind: 'action', name: 'Release', line: 12 }] },
    { id: 2, layer: 'Core', path: 'sales/Returns.projection', kind: 'projection', name: 'Returns', line: 1,
      members: [{ kind: 'action', name: 'Release', line: 12 }] },
    { id: 3, layer: 'Core', path: 'sales/Orders.views', kind: 'views', name: 'Orders', line: 1,
      members: [{ kind: 'relation', relationKind: 'view', name: 'ORDER_STATUS', line: 3 },
        { kind: 'relation', relationKind: 'table', name: 'EXTERNAL_ORDER_TAB', line: 8, inferred: true, usageOnly: true }] },
  ];
  const out = files.map(() => []);
  const incoming = files.map(() => []);
  const index = { files, out, incoming };
  const reference = {
    files: files.map(file => ({ id: file.id, root: file.layer, rel_path: file.path })),
    objects: files.slice(0, 3).map(file => ({ id: 'o' + file.id, file: file.id, ...file.members[0] })),
    relations: [
      { id: 'r0', kind: 'view', name: 'ORDER_STATUS', defs: [{ file: 3, line: 3 }] },
      { id: 'r1', kind: 'table', name: 'EXTERNAL_ORDER_TAB', defs: [] },
    ],
    edges: [],
  };
  function connect(from, to, kind, line, targetIndex = 0) {
    const edge = {
      source: from, target: to, sourceMember: keyForMember(files[from].members[0]),
      targetMember: keyForMember(files[to].members[targetIndex]), kind, line,
      name: files[to].members[targetIndex].name,
    };
    out[from].push(edge);
    incoming[to].push(edge);
  }
  function addFile(file) {
    const id = files.length;
    files.push({ ...file, id });
    out.push([]);
    incoming.push([]);
    return id;
  }
  return { reference, index, connect, addFile };
}

test('direct identity catches same-name edges to a different artifact and excludes transitive paths', () => {
  const { reference, index, connect } = fixture();
  reference.edges.push(
    { from: 'o0', to: 'o1', kind: 'calls_operation', file: 0, line: 10 },
    { from: 'o0', to: 'o2', kind: 'calls_operation', file: 0, line: 11 },
  );
  connect(0, 1, 'action', 10);
  connect(1, 2, 'action', 11);
  const audit = compareReferenceEdges(reference, index);
  assert.deepEqual([audit.namedOutgoingEdges.matched, audit.namedOutgoingEdges.total], [2, 2]);
  assert.deepEqual(audit.directObjectEdges.targetArtifacts, { matched: 1, total: 2 });
  assert.deepEqual(audit.directObjectEdges.exactLocations, { matched: 1, total: 2 });
  const [difference] = audit.directObjectEdges.differences;
  assert.equal(difference.status, 'different-target-artifact');
  assert.equal(difference.targets[0].path, 'Core/sales/Returns.projection');
  assert.equal(difference.observed[0].target.path, 'Core/sales/Orders.projection');
});

test('checks relation-source edges while keeping external definition coverage separate', () => {
  const { reference, index, connect } = fixture();
  reference.edges.push({ from: 'r0', to: 'r1', kind: 'reads', file: 3, line: 8 });
  connect(3, 3, 'read', 8, 1);
  const audit = compareReferenceEdges(reference, index);
  assert.deepEqual(audit.directRelationEdges.relationships, { matched: 1, total: 1 });
  assert.deepEqual(audit.directRelationEdges.targetArtifacts, { matched: 0, total: 0 });
  assert.deepEqual(audit.directRelationEdges.referenceTargetsWithoutDefinition, { matched: 1, total: 1 });
  assert.deepEqual(audit.directRelationEdges.exactDefinedTargetOccurrences, { matched: 0, total: 0 });
  assert.deepEqual(audit.directRelationEdges.exactLocations, { matched: 1, total: 1 });
});

test('counts separate declaration lines for duplicate targets in one artifact', () => {
  const { reference, index, connect } = fixture();
  reference.objects.push({ id: 'o3', file: 1, kind: 'action', name: 'Release', line: 25 });
  reference.edges.push(
    { from: 'o0', to: 'o1', kind: 'calls_operation', file: 0, line: 10 },
    { from: 'o0', to: 'o3', kind: 'calls_operation', file: 0, line: 11 },
  );
  connect(0, 1, 'action', 10);
  const { directObjectEdges: matches } = compareReferenceEdges(reference, index);
  assert.deepEqual(matches.targetArtifacts, { matched: 2, total: 2 });
  assert.deepEqual(matches.targetDeclarations, { matched: 1, total: 2 });
  assert.equal(matches.differences[0].status, 'different-target-declaration');
});

test('uses an exact edge occurrence at most once', () => {
  const { reference, index, connect } = fixture();
  const expected = { from: 'o0', to: 'o1', kind: 'calls_operation', file: 0, line: 10 };
  reference.edges.push(expected, { ...expected });
  connect(0, 1, 'action', 10);
  const audit = compareReferenceEdges(reference, index);
  assert.deepEqual(audit.directObjectEdges.exactOccurrenceLocations, { matched: 1, total: 2 });
  assert.deepEqual(audit.directObjectEdges.exactLocations, { matched: 1, total: 2 });
  assert.equal(audit.directObjectEdges.differences[0].status, 'duplicate-expected-occurrence');
});

test('checks a typed occurrence independently of its target and keeps same-name uses on different lines separate', () => {
  const { reference, index, connect } = fixture();
  reference.edges.push(
    { from: 'o0', to: 'o1', kind: 'calls_operation', file: 0, line: 10 },
    { from: 'o0', to: 'o2', kind: 'calls_operation', file: 0, line: 11 },
  );
  connect(0, 2, 'action', 10);
  connect(0, 1, 'action', 11);
  const result = compareReferenceEdges(reference, index).directObjectEdges;
  assert.deepEqual(result.exactOccurrenceLocations, { matched: 2, total: 2 });
  assert.deepEqual(result.targetDeclarations, { matched: 0, total: 2 });
  assert.deepEqual(result.exactDefinedTargetOccurrences, { matched: 0, total: 2 });
  assert.deepEqual(result.exactLocations, { matched: 0, total: 2 });
  assert.deepEqual(result.exactEvidenceAnchors, { matched: 0, total: 2 });
  assert.ok(result.differences.every(item => item.occurrenceMatched && !item.exactTargetAndOccurrence));
});

test('compares the evidence file and line for an inferred edge whose source is declared elsewhere', () => {
  const { reference, index, connect } = fixture();
  reference.edges.push({ from: 'o0', to: 'o1', kind: 'calls_operation', file: 3, line: 22 });
  connect(0, 1, 'action', 7);
  index.out[0][0].evidence = { id: 3, line: 22 };
  const result = compareReferenceEdges(reference, index).directObjectEdges;
  assert.deepEqual(result.exactDefinedTargetOccurrences, { matched: 1, total: 1 });
  assert.deepEqual(result.exactOccurrenceLocations, { matched: 1, total: 1 });

  index.out[0][0].evidence.line = 21;
  const changed = compareReferenceEdges(reference, index).directObjectEdges;
  assert.deepEqual(changed.targetDeclarations, { matched: 1, total: 1 });
  assert.deepEqual(changed.exactOccurrenceLocations, { matched: 0, total: 1 });
});

test('keeps exact identity separate from an alternative linked to the reference declaration by an override', () => {
  const { reference, index, connect, addFile } = fixture();
  const active = addFile({ layer: 'Cust', path: 'sales/Orders-Cust.projection', kind: 'projection', name: 'Orders', line: 1,
    members: [{ kind: 'action', name: 'Release', line: 25, annotation: 'override' }] });
  reference.edges.push({ from: 'o0', to: 'o1', kind: 'calls_operation', file: 0, line: 10 });
  connect(0, active, 'action', 10);
  connect(active, 2, 'overrides', 25);
  connect(active, 1, 'layers', 1);
  const absent = compareReferenceEdges(reference, index).directObjectEdges;
  assert.deepEqual(absent.verifiedTargetAlternatives, { matched: 0, total: 1 });
  assert.equal(absent.differences[0].status, 'different-target-artifact');

  connect(active, 1, 'overrides', 25);
  const ambiguous = compareReferenceEdges(reference, index).directObjectEdges;
  assert.deepEqual(ambiguous.verifiedTargetAlternatives, { matched: 0, total: 1 });
  index.out[active] = index.out[active].filter(edge => edge.target !== 2);
  const observed = compareReferenceEdges(reference, index).directObjectEdges;
  assert.deepEqual(observed.targetArtifacts, { matched: 0, total: 1 });
  assert.deepEqual(observed.verifiedTargetAlternatives, { matched: 1, total: 1 });
  assert.equal(observed.differences[0].status, 'verified-layer-alternative');
  assert.deepEqual(observed.differences[0].alternatives, [{
    method: 'explicit-override', sameUnit: true,
    active: { path: 'Cust/sales/Orders-Cust.projection', line: 25 },
    base: { path: 'Core/sales/Orders.projection', line: 12 },
    lineage: [{ kind: 'layers', path: 'Cust/sales/Orders-Cust.projection', line: 1, target: 'Core/sales/Orders.projection' }],
  }]);
  index.out[active] = index.out[active].filter(edge => edge.kind !== 'layers');
  assert.equal(compareReferenceEdges(reference, index).directObjectEdges.verifiedTargetAlternatives.matched, 0);
});

test('proves generated layer alternatives through the matching method signature and artifact layer link', () => {
  const { reference, index, connect, addFile } = fixture();
  const signature = 'ORDER_NO_ IN TEXT RETURN PUBLIC_REC';
  const base = addFile({ layer: 'Core', path: 'sales/Order.entity', kind: 'entity', name: 'Order', line: 3,
    members: [{ kind: 'generated-method', name: 'Get', line: 3, signature }] });
  const active = addFile({ layer: 'Cust', path: 'sales/Order-Cust.entity', kind: 'entity', name: 'Order', line: 5,
    members: [{ kind: 'generated-method', name: 'Get', line: 5, signature }] });
  reference.files[base] = { root: 'Core', rel_path: 'sales/Order.entity' };
  reference.objects.push({ id: 'o3', file: base, kind: 'function', name: 'Get', line: 3, generated: true });
  reference.edges.push({ from: 'o0', to: 'o3', kind: 'invokes', file: 0, line: 10 });
  connect(0, active, 'call', 10);
  connect(active, base, 'layers', 5);
  const observed = compareReferenceEdges(reference, index).directObjectEdges;
  assert.deepEqual(observed.verifiedTargetAlternatives, { matched: 1, total: 1 });
  assert.deepEqual(observed.differences[0].alternatives, [{
    method: 'generated-model-layer', sameUnit: true,
    active: { path: 'Cust/sales/Order-Cust.entity', line: 5 },
    base: { path: 'Core/sales/Order.entity', line: 3 },
    signature,
    lineage: [{ kind: 'layers', path: 'Cust/sales/Order-Cust.entity', line: 5, target: 'Core/sales/Order.entity' }],
  }]);

  index.files[active].members[0].signature = 'RETURN PUBLIC_REC';
  assert.equal(compareReferenceEdges(reference, index).directObjectEdges.verifiedTargetAlternatives.matched, 0);
});
