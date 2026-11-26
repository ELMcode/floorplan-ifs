import { createHash } from 'node:crypto';
import { componentDirectory } from './components.mjs';
import { sourceDiff } from './diff.mjs';
import { readSource } from './index.mjs';
import { decode, keyForMember, parseArtifact } from './parse.mjs';
import { graphVersion } from './graph-exchange.mjs';
import { severityOf } from './queries.mjs';

const unitKinds = new Set(['client', 'projection', 'fragment', 'plsvc']);
const edgeKinds = new Map([
  ['include', 'include'], ['projection', 'uses_projection'], ['call', 'calls'], ['local-call', 'invokes'],
  ['implementation', 'implements'], ['implements-model', 'implements'], ['reference', 'reference'], ['read', 'reads'], ['write', 'reference'],
  ['enumeration', 'enumeration'], ['array', 'array'], ['binding', 'binds'], ['overrides', 'overrides'], ['layers', 'overrides'],
  ['action', 'calls_operation'], ['entity', 'reference'], ['action-implementation', 'implemented_by'],
  ['generated-call', 'invokes'], ['contains', 'reference'], ['entityset', 'entityset_for'],
]);
const lineNumber = value => Number.isSafeInteger(value) && value >= 0 ? value : 1;
const upper = value => String(value ?? '').toUpperCase();
const memberKey = (id, member) => id + '/' + member;
const readablePath = file => file.layer + '/' + file.path;

async function indexedSource(index, id) {
  const file = index.files[id];
  if (!file) return null;
  const bytes = await readSource(index, id).catch(() => null);
  return bytes && createHash('sha256').update(bytes).digest('base64url') === file.hash ? decode(bytes) : null;
}

function sourceUnits(index) {
  const keys = new Map();
  const units = [];
  const files = index.files.map(file => {
    const kind = unitKinds.has(file.kind) ? file.kind : 'package';
    const role = file.kind === 'component' ? 'config' : 'base';
    let unit = null;
    if (role !== 'config') {
      const key = [file.component, kind, upper(file.name)].join(':');
      unit = keys.get(key);
      if (!unit) {
        unit = { id: 'u' + units.length, kind, name: file.name, component: file.component,
          origin: file.layer, files: [], has_overlay: false };
        keys.set(key, unit);
        units.push(unit);
      }
      unit.files.push(file.id);
      if (file.layer === 'Core') unit.origin = 'Core';
    }
    return { id: file.id, rel_path: file.path, abs_path: readablePath(file), root: file.layer,
      kind: file.kind === 'component' ? 'deployini' : file.kind, component: file.component,
      declared_layer: file.declaredLayer || null, unit: unit?.id ?? null, role, lines: file.lines };
  });
  for (const unit of units) {
    unit.has_overlay = unit.origin === 'Core' && unit.files.some(id => files[id].root === 'Cust');
    if (unit.has_overlay) for (const id of unit.files) if (files[id].root === 'Cust') files[id].role = 'overlay';
  }
  return { units, files };
}

function buildNodes(index, files) {
  const members = new Map(), relationNames = new Map();
  const objects = [], relations = [];
  function relation(name, kind) {
    const key = upper(name);
    let item = relationNames.get(key);
    if (!item) {
      item = { id: 'r' + relations.length, name, kind: kind === 'table' ? 'table' : 'view', defs: [] };
      relationNames.set(key, item);
      relations.push(item);
    }
    return item;
  }
  for (const file of index.files) for (const entry of file.databaseRelations ?? file.oracle?.relations ?? []) {
    const item = relation(entry.name, entry.kind);
    const how = entry.generated ? 'generated ' + entry.kind : 'declared ' + entry.kind;
    const line = lineNumber(entry.line);
    if (!item.defs.some(definition => definition.file === file.id && definition.line === line && definition.how === how)) {
      item.defs.push({ file: file.id, line, how });
    }
  }
  for (const file of index.files) {
    const unit = files[file.id].unit;
    if (!unit) continue;
    for (const member of file.members) {
      if (member.reference) continue;
      const key = memberKey(file.id, keyForMember(member));
      if (member.kind === 'relation' && member.relationKind) {
        members.set(key, relation(member.name, member.relationKind).id);
        continue;
      }
      const modifier = member.annotation ? member.annotation[0].toUpperCase() + member.annotation.slice(1) : null;
      const scope = member.scope?.split(':', 1)[0];
      const section = scope === 'client' || scope === 'projection' ? scope :
        file.kind === 'projection' || file.kind === 'client' ? file.kind : null;
      const item = { id: 'o' + objects.length, unit, file: file.id, kind: member.kind, name: member.name,
        line: lineNumber(member.line), modifier, section, target: member.target ?? null, dynamic: member.dynamic ?? null,
        base: null, base_origin: null, base_generated: false, generated: member.kind === 'generated-method',
        ...(member.signature && { floorplan_signature: member.signature }) };
      members.set(key, item.id);
      objects.push(item);
    }
  }
  return { objects, relations, relation, members };
}

function buildEdges(index, files, nodes) {
  const result = [];
  const fromFile = (id, reference) => (reference && nodes.members.get(memberKey(id, reference))) || files[id]?.unit;
  for (const file of index.files) {
    for (const section of [index.out[file.id], index.objectOut?.[file.id] ?? []]) for (const edge of section) {
      const from = fromFile(edge.source, edge.sourceMember);
      if (!from) continue;
      const targets = edge.targetMember ? [edge.targetMember] : edge.targetMembers?.length ? edge.targetMembers : [null];
      for (const member of targets) {
        const relationEdge = ['read', 'write'].includes(edge.kind) && !member && edge.name;
        const to = relationEdge ? nodes.relation(edge.name, edge.kind === 'write' ? 'table' : 'view').id : fromFile(edge.target, member);
        if (!to) continue;
        const kind = edgeKinds.get(edge.kind) ?? 'reference';
        const occurrenceFile = edge.evidence?.id ?? edge.source;
        const line = lineNumber(edge.evidence?.line ?? edge.line);
        result.push({ id: result.length, from, to, kind, file: occurrenceFile, line, layer: files[occurrenceFile].root,
          dynamic: edge.guards?.[0] ?? null, count: 1, detail: edge.name ?? null, floorplan_kind: edge.kind,
          ...(edge.guards?.length > 1 && { floorplan_guards: edge.guards }),
          ...(edge.effectiveOnly && { floorplan_effective_only: true }) });
        if (edge.kind === 'overrides' && from[0] === 'o' && to[0] === 'o') {
          const method = nodes.objects[Number(from.slice(1))];
          const base = nodes.objects[Number(to.slice(1))];
          method.base ??= to;
          method.base_origin ??= files[base.file].root;
          method.base_generated ||= base.generated || Boolean(edge.inferred);
        }
      }
    }
  }
  return result;
}

function findingRows(index, files) {
  const findings = [];
  function add(file, item, upgrade, diff = null) {
    const line = lineNumber(item.line || file.line);
    const node = file.unit;
    const nodes = new Set(node ? [node] : []);
    for (const id of item.candidates ?? []) if (files[id]?.unit) nodes.add(files[id].unit);
    if (upgrade && files[item.after]?.unit) nodes.add(files[item.after].unit);
    const evidence = [];
    const steps = (item.evidence ?? []).filter(step => files[step.id]).map(step => ({
      file: step.id, line: lineNumber(step.line), text: step.message ?? step.text ?? '', note: step.note ?? null,
    }));
    if (steps.length) evidence.push({ title: 'Floorplan evidence', steps });
    const subject = item.name || item.member || file.rel_path.split('/').at(-1);
    findings.push({ id: 'f' + findings.length, severity: severityOf(item), rule: item.code, title: item.code + ' · ' + subject,
      message: item.reason ?? item.message ?? subject, nodes: [...nodes], edges: [],
      location: { file: file.id, line }, suggestion: null, evidence,
      involves_cust: file.root === 'Cust' || steps.some(step => files[step.file].root === 'Cust') ||
        (item.candidates ?? []).some(id => files[id]?.root === 'Cust'), diff, upgrade });
  }
  for (const file of files) for (const finding of index.issues[file.id]) add(file, finding, false);
  return { findings, add };
}

async function upgradeDiff(previous, index, risk) {
  const old = previous.files[risk.before], latest = index.files[risk.after];
  if (!old || !latest) return null;
  const [before, after] = await Promise.all([indexedSource(previous, old.id), indexedSource(index, latest.id)]);
  if (before == null || after == null) return null;
  const diff = sourceDiff(before, after, risk.beforeLine, risk.afterLine);
  if (!diff.changed) return null;
  return { old_path: 'Previous/' + readablePath(old), old_line: lineNumber(risk.beforeLine), new_file: latest.id,
    new_line: lineNumber(risk.afterLine), cust_file: index.files[risk.id]?.layer === 'Cust' ? risk.id : null,
    cust_line: lineNumber(risk.line), cust_code: [],
    lines: diff.rows.map(row => ({ op: row.kind === 'add' ? '+' : row.kind === 'remove' ? '-' : ' ',
      text: row.text, old: row.before ?? null, new: row.after ?? null, in_cust: null })) };
}

export async function buildDependencyGraph(index, { previous, comparison } = {}) {
  const { units, files } = sourceUnits(index);
  const nodes = buildNodes(index, files);
  const edges = buildEdges(index, files, nodes);
  const { findings, add } = findingRows(index, files);
  if (previous && comparison) for (const risk of comparison.risks) {
    if (files[risk.id]) add(files[risk.id], risk, true, await upgradeDiff(previous, index, risk));
  }
  const descriptorsById = new Map();
  function descriptorSource(index, id) {
    if (!descriptorsById.has(id)) descriptorsById.set(id, indexedSource(index, id));
    return descriptorsById.get(id);
  }
  const directory = await componentDirectory(index, descriptorSource);
  const components = [];
  for (const item of directory) {
    const descriptors = index.components.get(item.name).map(id => index.files[id]).filter(file => file.kind === 'component');
    const connections = [];
    for (const file of descriptors) {
      const text = await descriptorSource(index, file.id);
      if (text === null) continue;
      const record = parseArtifact(file.path, file.kind, file.layer, Buffer.from(text));
      for (const ref of record.refs) if (ref.kind === 'component') {
        connections.push({ target: upper(ref.name), kind: upper(ref.qualifier), layer: file.layer, file: file.id, line: lineNumber(ref.line) });
      }
    }
    components.push({ name: item.name, has_core: Boolean(item.core), has_cust: Boolean(item.cust),
      description: item.description || null, deploy_files: descriptors.map(file => file.id), connections });
  }
  const byKind = new Map();
  for (const file of files) byKind.set(file.kind, (byKind.get(file.kind) ?? 0) + 1);
  const { objects, relations } = nodes;
  return { version: graphVersion, core_root: index.roots.Core ? 'Core' : null, cust_root: index.roots.Cust ? 'Cust' : null,
    files, units, objects, relations, edges, components, findings,
    stats: { files: files.length, by_kind: Object.fromEntries(byKind), units: units.length,
      objects: objects.length, edges: edges.length, millis: index.stats.ms.total },
    notes: ['Floorplan export. Source paths are relative labels. Floorplan-specific edge semantics are recorded in floorplan_kind.'],
    floorplan: { label: index.label, ...(previous && { previous: previous.label }) } };
}
