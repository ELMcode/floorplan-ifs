import { indexedTrace } from './indexed-trace.mjs';
import { keyForMember } from './parse.mjs';
import { shortestPath } from './queries.mjs';

const reference = edge => !edge.inferred && edge.line > 0 && edge.source !== edge.target &&
  !['layers', 'component'].includes(edge.kind);
const artifact = ({ id, path, name, component, layer }) => ({ id, path, name, component, layer });

export function dependencyPathExample(index) {
  let fallback, sources = 0;
  for (const file of index.ordered) {
    const outgoing = index.out[file.id];
    const neighbors = new Set();
    let edge;
    for (const link of outgoing) {
      if (neighbors.has(link.target)) continue;
      neighbors.add(link.target);
      if (!edge && reference(link)) edge = link;
    }
    if (!edge) continue;
    fallback ??= [file.id, edge.target];
    const next = index.out[edge.target].find(link => reference(link) && link.target !== file.id && !neighbors.has(link.target));
    const path = next && shortestPath(index, file.id, next.target);
    if (path?.links.every(reference)) {
      return { from: artifact(file), to: artifact(index.files[next.target]), steps: path.links.length };
    }
    if (++sources >= 20) break;
  }
  return fallback ? { from: artifact(index.files[fallback[0]]), to: artifact(index.files[fallback[1]]), steps: 1 } : null;
}

export async function routineTraceExample(index, readSource, execution) {
  let reads = 0, traces = 0;
  for (const file of index.ordered) {
    if (!['plsql', 'plsvc', 'api', 'apy'].includes(file.kind)) continue;
    const callers = new Set();
    for (const edge of index.out[file.id]) {
      if (!edge.inferred && ['call', 'local-call'].includes(edge.kind) && edge.targetMember && edge.sourceMember) {
        callers.add(edge.sourceMember);
      }
    }
    if (!callers.size) continue;
    const members = file.members.filter(member => !member.declaration && !member.inferred && callers.has(keyForMember(member)));
    if (!members.length) continue;
    if (reads++ >= 16) break;
    const source = await readSource(index, file.id);
    if (source === null) continue;
    for (const member of members) {
      if (traces++ >= 32) return null;
      const trace = indexedTrace(index, file.id, source, { line: member.line, execution });
      if (!trace || keyForMember(trace.routine) !== keyForMember(member)) continue;
      const call = trace.rows.find(row => row.kind === 'call' && row.reachable && row.targets.length === 1 && !row.targets[0].inferred);
      if (call) return { routine: trace.source, label: trace.routine.label, call: { label: call.label, line: call.line } };
    }
  }
  return null;
}
