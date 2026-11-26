import { keyForMember } from './parse.mjs';
import { symbolRef } from './symbols.mjs';

// The canvas represents one physical file in its source layer. File-level
// edges terminate at an artifact node, never at an invented declaration.
export function fileObjectMap(index, id) {
  const origin = index.files[id];
  if (!origin) return null;
  const files = [], byRef = new Map(), membersByFile = new Map(), links = new Map();
  function memberMap(file) {
    if (!membersByFile.has(file.id)) membersByFile.set(file.id, new Map(file.members.map(m => [keyForMember(m), m])));
    return membersByFile.get(file.id);
  }
  function item(fileId, key = '') {
    const ref = symbolRef(fileId, key);
    if (byRef.has(ref)) return byRef.get(ref);
    const file = index.files[fileId], member = key ? memberMap(file).get(key) : null;
    const node = files.length;
    files.push({ id: node, ref, artifactId: fileId, path: file.path, layer: file.layer, component: file.component,
      label: member?.name ?? (key || file.path.split('/').at(-1)), line: member?.line ?? file.line,
      kind: member?.relationKind ?? member?.kind ?? (key ? 'unresolved member' : 'file'),
      role: member?.reference || member?.usageOnly ? 'Usage' : member?.inferred ? 'Inferred' : '',
      external: fileId !== id,
      band: fileId === id ? 'Selected file' : file.component + ' / ' + file.path });
    byRef.set(ref, node);
    return node;
  }
  for (const member of origin.members) item(id, keyForMember(member));
  const ownEdges = new Set([...(index.out[id] ?? []), ...(index.incoming[id] ?? []),
    ...(index.objectOut?.[id] ?? []), ...(index.objectIncoming?.[id] ?? [])]);
  for (const edge of ownEdges) {
    if (edge.effectiveOnly) continue;
    const from = item(edge.source, edge.sourceMember);
    const targets = edge.targetMember ? [edge.targetMember] : edge.targetMembers?.length ? edge.targetMembers : [''];
    for (const target of targets) {
      const to = item(edge.target, target);
      const note = [targets.length > 1 ? 'possible overload' : '', edge.inferred ? 'inferred' : ''].filter(Boolean).join(', ');
      const key = [from, to, edge.kind, note].join('/');
      if (!links.has(key)) links.set(key, [from, to, edge.kind, 0, note]);
      links.get(key)[3]++;
    }
  }
  const total = files.filter(node => !node.external).length;
  return { files, links: [...links.values()], source: { id, path: origin.path, layer: origin.layer, component: origin.component },
    scope: { component: origin.component, total, neighbors: files.length - total } };
}
