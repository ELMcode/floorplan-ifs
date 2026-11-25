import { dbName, keyForMember } from './parse.mjs';
import { projectTrace, traceRoutine } from './trace.mjs';
import { dispatched } from './symbols.mjs';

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
        const executable = member && !member.declaration && ['procedure', 'function'].includes(member.kind);
        targets.set(target.id + '/' + key, { id: target.id, line: member?.line ?? target.line,
          name: member?.name ?? target.name, layer: target.layer, kind: member?.kind ?? target.kind,
          action: executable ? 'trace' : 'source', inferred: Boolean(member?.inferred || edge.inferred),
          ...(edge.runtimeDispatch ? { baselineTarget: edge.baselineTarget } : {}) });
      }
    }
    row.targets = [...targets.values()].slice(0, 12);
  }
  return { routine: trace.routine, rows, truncated: trace.truncated };
}
