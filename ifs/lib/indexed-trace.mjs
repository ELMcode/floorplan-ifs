import { dbName, keyForMember } from './parse.mjs';
import { projectTrace, traceRoutine } from './trace.mjs';
import { dispatched, symbolRef } from './symbols.mjs';

const implementationKinds = new Set(['plsql', 'plsvc', 'api', 'apy']);
const routineKinds = new Set(['procedure', 'function']);
const executable = (file, member) => implementationKinds.has(file.kind) && member && !member.declaration && routineKinds.has(member.kind);

function traceSource(file, member, inferred = false) {
  return { id: file.id, line: member?.line ?? file.line, name: member?.name ?? file.name,
    ...(member && file.members.includes(member) ? { ref: symbolRef(file.id, keyForMember(member)) } : {}),
    layer: file.layer, kind: member?.kind ?? file.kind, artifact: file.name, artifactKind: file.kind,
    component: file.component, path: file.path, action: executable(file, member) ? 'trace' : 'source',
    inferred: Boolean(member?.inferred || inferred) };
}

function verifiedCoreBase(index, file, member, routine, outgoing) {
  if (file.layer !== 'Cust' || !executable(file, member) || !member.signature) return undefined;
  const bases = new Map();
  for (const edge of outgoing) {
    if (edge.kind !== 'overrides' || edge.inferred || edge.sourceMember !== routine || !edge.targetMember) continue;
    const target = index.files[edge.target];
    if (target.layer !== 'Core') continue;
    const base = target.members.find(candidate => keyForMember(candidate) === edge.targetMember);
    if (executable(target, base) && !base.inferred && base.signature === member.signature) {
      bases.set(target.id + '/' + edge.targetMember, traceSource(target, base));
    }
  }
  return bases.size === 1 ? bases.values().next().value : undefined;
}

export function indexedTrace(index, id, source, { line, method, selections = {}, execution } = {}) {
  const file = index.files[id];
  const packageName = file.packages?.[0] ?? dbName(file.name) + (file.kind === 'plsvc' ? '_SVC' : '_API');
  const trace = traceRoutine(source, line, { packageName, methodName: method, maxSteps: 700 });
  if (!trace) return null;
  const rows = projectTrace(trace.steps, selections);
  const routine = keyForMember(trace.routine);
  const effective = execution === 'effective';
  const outgoing = [...index.out[id], ...(index.objectOut?.[id] ?? [])].filter(edge =>
    (!edge.effectiveOnly || effective) && (!edge.sourceMember || edge.sourceMember === routine));
  const member = file.members.find(candidate => keyForMember(candidate) === routine);
  const coreBase = verifiedCoreBase(index, file, member, routine, outgoing);
  for (const row of rows) {
    if (row.kind !== 'call') continue;
    const name = (row.local ? row.method : row.package + '.' + row.method).toUpperCase();
    const edges = outgoing.filter(edge => {
      if (row.base) return edge.kind === 'overrides' && edge.sourceMember === routine;
      const kind = row.local ? edge.kind === 'local-call' : ['call', 'generated-call'].includes(edge.kind);
      return kind && edge.name.toUpperCase() === name && (edge.sourceMember || edge.line === row.line) &&
        (row.arity === undefined || edge.arity === undefined || edge.arity === row.arity);
    });
    const exact = edges.filter(edge => edge.line === row.line);
    const targets = new Map();
    for (const original of exact.length ? exact : edges) {
      const edge = dispatched(index, original, effective);
      const target = index.files[edge.target];
      const keys = edge.targetMember ? [edge.targetMember] : edge.targetMembers ?? [];
      for (const key of keys.length ? keys : edge.inferred ? [''] : []) {
        const member = key ? target.members.find(candidate => keyForMember(candidate) === key) : undefined;
        if (key && !member) continue;
        targets.set(target.id + '/' + key, { ...traceSource(target, member, edge.inferred),
          ...(edge.runtimeDispatch ? { baselineTarget: edge.baselineTarget } : {}) });
      }
    }
    row.targets = [...targets.values()].slice(0, 12);
  }
  return { routine: trace.routine, source: traceSource(file, member ?? trace.routine),
    ...(coreBase && { coreBase }), rows, truncated: trace.truncated };
}
