import { keyForMember } from './parse.mjs';

const contractLinks = new Set(['call', 'generated-call', 'action', 'binding']);
const upper = value => value?.toUpperCase() ?? '';
const refName = edge => edge.kind === 'generated-call' ? 'call' : edge.kind;

function declarations() {
  const cache = new Map();
  return file => {
    if (!cache.has(file)) cache.set(file, new Map(file.members.map(member => [keyForMember(member), member])));
    return cache.get(file);
  };
}

function sourceKey(edge, file, members) {
  const source = edge.sourceMember && members(file).get(edge.sourceMember);
  return JSON.stringify([refName(edge), upper(edge.name), source?.kind, upper(source?.scope), upper(source?.name)]);
}

function sourceLinks(index, file, members) {
  const groups = new Map();
  for (const edge of index.out[file.id]) {
    if (!contractLinks.has(edge.kind)) continue;
    const key = sourceKey(edge, file, members);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(edge);
  }
  return groups;
}

function sameMember(before, after) {
  return before.kind === after.kind && upper(before.name) === upper(after.name) && upper(before.scope) === upper(after.scope);
}

function* pairReferences(previous, next, identicalSource) {
  if (previous.length === 1 && next.length <= 1) {
    yield { edge: previous[0], replacement: next[0], discriminator: '' };
    return;
  }
  // A script can invoke the same routine several times with different arguments.
  for (const edge of previous) {
    const sameCall = item => item.kind === edge.kind && item.arity === edge.arity;
    const peers = previous.filter(sameCall);
    const unique = peers.length === 1;
    if (!unique && (!identicalSource || peers.filter(item => item.line === edge.line).length !== 1)) continue;
    const matches = next.filter(item => sameCall(item) && (unique || item.line === edge.line));
    if (matches.length !== 1) continue;
    yield { edge, replacement: matches[0], discriminator: JSON.stringify([edge.kind, edge.arity, unique ? null : edge.line]) };
  }
}

export function inspectContractChanges(before, after, oldFile, file, lostReferences, coreFiles) {
  const members = declarations();
  const oldLinks = sourceLinks(before, oldFile, members);
  const newLinks = sourceLinks(after, file, members);
  const findings = [];
  const identicalSource = oldFile.hash === file.hash;
  for (const [source, links] of oldLinks) for (const resolved of pairReferences(links, newLinks.get(source) ?? [], identicalSource)) {
    const { edge: oldEdge, replacement: nextEdge, discriminator } = resolved;
    const refKind = refName(oldEdge);
    if (lostReferences.has(refKind + ':' + upper(oldEdge.name)) || !oldEdge.targetMember) continue;
    const oldTarget = before.files[oldEdge.target];
    const previous = members(oldTarget).get(oldEdge.targetMember);
    if (!previous || oldTarget.layer !== 'Core') continue;
    if (nextEdge?.targetMembers?.length || (!nextEdge && !identicalSource)) continue;
    const resolvedFile = nextEdge && after.files[nextEdge.target];
    const current = nextEdge?.targetMember && members(resolvedFile).get(nextEdge.targetMember);
    const oldSignature = previous.contractSignature ?? previous.signature;
    const newSignature = current?.contractSignature ?? current?.signature;
    let code, reason, nextTarget;
    if (current) {
      if (resolvedFile.layer !== 'Core' || previous.kind !== current.kind || oldSignature === newSignature ||
        oldSignature === undefined || newSignature === undefined) continue;
      nextTarget = resolvedFile;
      code = 'REFERENCED_SIGNATURE_CHANGED';
      reason = 'The target declaration still resolves, but its captured signature changed. Review this usage against the new contract.';
    } else {
      if (!nextEdge && refKind === 'call') continue;
      // A package-level fallback does not prove that its formerly linked declaration still exists.
      nextTarget = coreFiles(oldTarget);
      if (!nextTarget || nextTarget.members.some(member => sameMember(previous, member))) continue;
      if (resolvedFile && resolvedFile !== nextTarget && !nextEdge.inferred) continue;
      code = 'REFERENCED_MEMBER_MISSING';
      reason = 'The previously resolved declaration is absent from the target source. Review whether it was removed, moved or is now generated.';
    }
    findings.push({
      code, reason, referenceKey: source + discriminator, member: oldEdge.name, id: file.id, file: file.name, kind: file.kind,
      component: file.component, layer: file.layer, line: nextEdge?.line ?? oldEdge.line,
      before: oldTarget.id, after: nextTarget.id, beforeLine: previous.line, afterLine: current?.line ?? nextTarget.line,
    });
  }
  return findings;
}
