#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { indexRelease } from '../ifs/lib/index.mjs';
import { keyForMember } from '../ifs/lib/parse.mjs';
import { inspectObject } from '../ifs/lib/symbols.mjs';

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
  const names = new Map([...reference.objects, ...reference.relations].map(item => [item.id, item]));
  const relations = reference.edges.filter(edge => edge.from.startsWith('o') && names.has(edge.to));
  let matched = 0, sourceUnmapped = 0;
  const missing = [];
  for (const edge of relations) {
    const source = names.get(edge.from), target = names.get(edge.to);
    const file = paths.get(referencePath(source.file));
    const candidates = file?.members.filter(item => item.name.toUpperCase() === source.name.toUpperCase()) ?? [];
    const member = candidates.find(item => item.line === source.line) ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (!member) { sourceUnmapped++; continue; }
    const object = inspectObject(index, file.id + '/' + keyForMember(member), { direction: 'outgoing', execution: 'effective', limit: 200 });
    if (object?.items.some(item => item.other.name.toUpperCase() === target.name.toUpperCase())) matched++;
    else missing.push({ kind: edge.kind, source: source.name, target: target.name, file: file.path, line: edge.line });
  }
  return {
    files: matchCount(reference.files.map(file => file.root + '/' + file.rel_path), [...paths.keys()]),
    findings: matchCount(expectedFindings.map(parts => parts.slice(0, -1).join('|')), findings.map(parts => parts.slice(0, -1).join('|'))),
    exactFindingLocations: matchCount(expectedFindings.map(parts => parts.join('|')), findings.map(parts => parts.join('|'))),
    namedOutgoingEdges: { matched, total: relations.length, sourceUnmapped, missing },
  };
}

const root = process.argv[2];
if (!root) {
  console.error('Usage: node tools/ifs-reference-audit.mjs <local IFS Dependency Map checkout>');
  process.exitCode = 1;
} else {
  try { console.log(JSON.stringify(await audit(path.resolve(root)), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
