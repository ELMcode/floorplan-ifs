#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { indexRelease } from '../ifs/lib/index.mjs';
import { keyForMember } from '../ifs/lib/parse.mjs';
import { objectEdges } from '../ifs/lib/symbols.mjs';

const normalizeRule = (code, kind) => {
  if (code === 'INCLUDE_CYCLE' || code === 'CUST_INCLUDE_CYCLE') return 'CYCLE';
  if (code === 'UNRESOLVED' && ['include', 'projection'].includes(kind)) return 'UNRESOLVED_' + kind.toUpperCase();
  return code;
};

function matchCount(expected, actual) {
  const available = new Map();
  for (const value of actual) available.set(value, (available.get(value) ?? 0) + 1);
  const missing = [];
  for (const value of expected) {
    const count = available.get(value) ?? 0;
    if (!count) missing.push(value);
    else available.set(value, count - 1);
  }
  return { matched: expected.length - missing.length, total: expected.length, missing };
}

const relationshipKinds = {
  array: ['entity'], binds: ['binding', 'entity'], calls_operation: ['action'], entityset_for: ['entity'],
  enumeration: ['enumeration'], implemented_by: ['action-implementation'], invokes: ['call', 'generated-call', 'local-call'],
  overrides: ['overrides'], reads: ['read'], reference: ['entity'], writes: ['write'],
};
const nameOf = item => item.name.toUpperCase();
const artifactOf = file => file.layer + '/' + file.path;
const declarationKind = item => item.generated ? 'generated-method' : item.relationKind ?? item.kind;
const count = () => ({ matched: 0, total: 0 });
const record = (counter, matches) => {
  counter.total++;
  if (matches) counter.matched++;
};

export function compareReferenceEdges(reference, index) {
  const paths = new Map(index.files.map(file => [artifactOf(file), file]));
  const referencePath = id => reference.files[id].root + '/' + reference.files[id].rel_path;
  const nodes = new Map([...reference.objects, ...reference.relations].map(item => [item.id, item]));
  const namedOutgoingEdges = { ...count(), sourceUnmapped: 0, missing: [] };
  const definitionsOf = item => item.defs ?? [item];
  const pathAt = definition => ({ path: referencePath(definition.file), line: definition.line });
  const locationOf = edge => edge.evidence?.id !== undefined
    ? { path: artifactOf(index.files[edge.evidence.id]), line: edge.evidence.line }
    : { path: artifactOf(index.files[edge.source]), line: edge.line };

  function sourceMembers(source, edge) {
    const definitions = definitionsOf(source);
    const local = definitions.filter(definition => definition.file === edge.file);
    return (local.length ? local : definitions).flatMap(definition => {
      const file = paths.get(referencePath(definition.file));
      const candidates = file?.members.filter(member => !member.reference && !member.usageOnly &&
        nameOf(member) === nameOf(source) && declarationKind(member) === declarationKind(source)) ?? [];
      const exact = candidates.filter(member => member.line === definition.line);
      const found = exact.length === 1 ? exact : !exact.length && candidates.length === 1 ? candidates : [];
      return found.map(member => ({ ref: file.id + '/' + keyForMember(member), exact: member.line === definition.line }));
    });
  }

  const artifactStep = edge => ({ kind: edge.kind, path: artifactOf(index.files[edge.source]), line: edge.line,
    target: artifactOf(index.files[edge.target]) });

  function artifactLineage(from, to) {
    const queue = [{ id: from, steps: [] }];
    const seen = new Set([from]);
    for (const { id, steps } of queue) {
      for (const edge of index.out[id]) {
        if (!['layers', 'include'].includes(edge.kind) || seen.has(edge.target)) continue;
        const next = [...steps, artifactStep(edge)];
        if (edge.target === to) return next;
        seen.add(edge.target);
        queue.push({ id: edge.target, steps: next });
      }
    }
  }

  function verifiedLayerAlternative(active, target, targets) {
    if (active.layer !== 'Cust') return undefined;
    const layerEdges = index.out[active.id].filter(edge => edge.kind === 'layers');
    const activeLocation = { path: artifactOf(active), line: active.line };
    const overrides = objectEdges(index, active.ref, 'outgoing', 'baseline')?.edges.filter(edge => edge.kind === 'overrides') ?? [];
    if (['override', 'overtake'].includes(active.annotation) && overrides.length === 1) {
      const [edge] = overrides;
      const base = edge.other;
      const expected = targets.find(item => item.path === artifactOf(base) && item.line === base.line);
      const lineage = expected && artifactLineage(active.id, base.id);
      if (lineage && !edge.ambiguous && !base.usageOnly && nameOf(base) === nameOf(target) &&
        declarationKind(base) === declarationKind(target)) {
        return { method: 'explicit-override', sameUnit: layerEdges.some(edge => edge.target === base.id),
          active: activeLocation, base: expected, lineage };
      }
    }

    if (active.artifactKind !== 'entity' || active.kind !== 'generated-method' || !active.signature) return undefined;
    for (const expected of targets) {
      const file = paths.get(expected.path);
      if (!file || file.layer !== 'Core' || file.kind !== 'entity' || layerEdges.length !== 1 || layerEdges[0].target !== file.id) continue;
      if (file.members.some(member => !member.reference && declarationKind(member) === 'generated-method' &&
        member.line === expected.line && nameOf(member) === nameOf(target) && member.signature === active.signature)) {
        return { method: 'generated-model-layer', sameUnit: true, active: activeLocation, base: expected,
          signature: active.signature, lineage: [artifactStep(layerEdges[0])] };
      }
    }
  }

  function compare(sourcesOfKind) {
    const result = { relationships: count(), exactSourceDeclarations: count(), targetArtifacts: count(),
      targetDeclarations: count(), exactDefinedTargetOccurrences: count(),
      referenceTargetsWithoutDefinition: count(), verifiedTargetAlternatives: count(),
      exactOccurrenceLocations: count(), exactLocations: count(), exactEvidenceAnchors: count(), differences: [] };
    const usedOccurrences = new Set();
    const usedLocations = new Set();
    const usedAnchors = new Set();
    for (const edge of reference.edges) {
      const source = nodes.get(edge.from), target = nodes.get(edge.to);
      if (!source || !target || !edge.from.startsWith(sourcesOfKind)) continue;
      const sources = sourceMembers(source, edge);
      const actual = sources.flatMap(source => objectEdges(index, source.ref, 'outgoing', 'effective')?.edges ?? []);
      const sameName = actual.filter(edge => nameOf(edge.other) === nameOf(target));
      const typed = sameName.filter(item => relationshipKinds[edge.kind]?.includes(item.kind) &&
        declarationKind(item.other) === declarationKind(target));
      const occurrence = pathAt(edge);
      const atOccurrence = typed.filter(item => {
        const location = locationOf(item);
        return location.path === occurrence.path && location.line === occurrence.line;
      });
      // Another use of the same name on a different line cannot establish the target at this site.
      const match = atOccurrence.length ? atOccurrence : typed;
      const targets = definitionsOf(target).map(pathAt);
      const artifacts = match.filter(item => !item.other.usageOnly && targets.some(target => target.path === artifactOf(item.other)));
      const declarations = artifacts.filter(item => !item.ambiguous && targets.some(target =>
        target.path === artifactOf(item.other) && target.line === item.other.line));
      const locationKeys = items => items.flatMap(item => {
        const location = locationOf(item);
        if (location.path !== occurrence.path || location.line !== occurrence.line) return [];
        return [[item.from, item.to, item.kind, location.path, location.line].join('|')];
      });
      const matchingLocations = locationKeys(targets.length ? declarations : match);
      const exact = matchingLocations.find(key => !usedLocations.has(key));
      if (exact) usedLocations.add(exact);
      // Count a line once per typed source/target name, even when resolution lists multiple candidates.
      const occurrenceKey = atOccurrence.map(item => [item.from, edge.kind, declarationKind(target), nameOf(target),
        occurrence.path, occurrence.line].join('|')).find(key => !usedOccurrences.has(key));
      if (occurrenceKey) usedOccurrences.add(occurrenceKey);

      record(result.relationships, typed.length);
      record(result.exactSourceDeclarations, sources.some(source => source.exact));
      record(result.exactOccurrenceLocations, occurrenceKey);
      record(result.exactLocations, exact);
      if (targets.length) {
        record(result.targetArtifacts, artifacts.length);
        record(result.targetDeclarations, declarations.length);
        record(result.exactDefinedTargetOccurrences, exact);
      } else record(result.referenceTargetsWithoutDefinition, match.length);
      if (sourcesOfKind === 'o') {
        record(namedOutgoingEdges, sameName.length);
        if (!sources.length) namedOutgoingEdges.sourceUnmapped++;
        else if (!sameName.length) namedOutgoingEdges.missing.push({ kind: edge.kind, source: source.name,
          target: target.name, file: occurrence.path, line: occurrence.line });
      }

      let alternatives;
      let verifiedAlternative = false;
      if (targets.length && match.length && !artifacts.length) {
        const selected = new Map(match.map(edge => [edge.other.ref, edge.other]));
        alternatives = [...selected.values()].map(item => verifiedLayerAlternative(item, target, targets)).filter(Boolean);
        verifiedAlternative = selected.size === 1 && alternatives.length === 1 && !match.some(item => item.ambiguous);
        record(result.verifiedTargetAlternatives, verifiedAlternative);
      }
      const anchor = (verifiedAlternative ? locationKeys(match) : matchingLocations).find(key => !usedAnchors.has(key));
      if (anchor) usedAnchors.add(anchor);
      record(result.exactEvidenceAnchors, anchor);
      const status = !sources.length ? 'source-declaration-unmapped'
        : !sameName.length ? 'direct-edge-missing'
        : !match.length ? 'different-relationship'
        : targets.length && !artifacts.length ? verifiedAlternative ? 'verified-layer-alternative' : 'different-target-artifact'
        : targets.length && !declarations.length ? 'different-target-declaration'
        : !exact ? matchingLocations.length ? 'duplicate-expected-occurrence' : 'different-evidence-location' : null;
      if (status) result.differences.push({ status, kind: edge.kind, source: source.name, target: target.name,
        occurrence, occurrenceMatched: Boolean(occurrenceKey), exactTargetAndOccurrence: Boolean(exact),
        targets, ...(alternatives?.length ? { alternatives } : {}), observed: (atOccurrence.length ? atOccurrence : sameName).slice(0, 5).map(item => ({
          kind: item.kind, target: { path: artifactOf(item.other), line: item.other.line, kind: item.other.kind },
          occurrence: locationOf(item),
        })) });
    }
    return result;
  }

  const directObjectEdges = compare('o');
  const directRelationEdges = compare('r');
  return { namedOutgoingEdges, directObjectEdges, directRelationEdges };
}

async function audit(root) {
  const browse = await fs.readFile(path.join(root, 'docs', 'index.html'), 'utf8');
  const data = /<script type="application\/json" id="demo-data">([\s\S]*?)<\/script>/.exec(browse)?.[1];
  if (!data) throw new Error('The selected reference checkout has no published demo graph.');
  const reference = JSON.parse(data);
  const fixture = path.join(root, 'ifs-depmap', 'fixtures');
  const index = await indexRelease({ label: 'Public demo', core: path.join(fixture, 'core'), cust: path.join(fixture, 'cust') });
  const paths = new Map(index.files.map(file => [file.layer + '/' + file.path, file]));
  const referencePath = id => reference.files[id].root + '/' + reference.files[id].rel_path;
  const findings = index.issues.flatMap((items, id) => items.map(item => [
    normalizeRule(item.code, item.kind), index.files[id].layer + '/' + index.files[id].path, item.severity ?? 'warning', item.line,
  ]));
  const expectedFindings = reference.findings.map(item => [
    item.rule, referencePath(item.location.file), item.severity, item.location.line,
  ]);
  const actualLocations = findings.map(parts => parts.join('|'));
  const expectedLocations = expectedFindings.map(parts => parts.join('|'));
  const additionalFindings = matchCount(actualLocations, expectedLocations).missing.reduce((totals, item) => {
    const code = item.split('|', 1)[0];
    totals[code] = (totals[code] ?? 0) + 1;
    return totals;
  }, {});
  return {
    files: matchCount(reference.files.map(file => file.root + '/' + file.rel_path), [...paths.keys()]),
    findings: matchCount(expectedFindings.map(parts => parts.slice(0, -1).join('|')), findings.map(parts => parts.slice(0, -1).join('|'))),
    exactFindingLocations: matchCount(expectedLocations, actualLocations),
    additionalFindings,
    ...compareReferenceEdges(reference, index),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = process.argv[2];
  if (!root) {
    console.error('Usage: node tools/ifs-reference-audit.mjs <local IFS Dependency Map checkout>');
    process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(await audit(path.resolve(root)), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
