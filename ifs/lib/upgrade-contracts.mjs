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

export function inspectContractChanges(before, after, oldFile, file, lostReferences, coreFiles) {
  const members = declarations();
  const oldLinks = sourceLinks(before, oldFile, members);
  const newLinks = sourceLinks(after, file, members);
  const findings = [];
  for (const [referenceKey, links] of oldLinks) {
    if (links.length !== 1) continue;
    const oldEdge = links[0];
    const refKind = refName(oldEdge);
    if (lostReferences.has(refKind + ':' + upper(oldEdge.name)) || !oldEdge.targetMember) continue;
    const oldTarget = before.files[oldEdge.target];
    const previous = members(oldTarget).get(oldEdge.targetMember);
    if (!previous || oldTarget.layer !== 'Core') continue;
    const candidates = newLinks.get(referenceKey) ?? [];
    if (candidates.length > 1 || candidates[0]?.targetMembers?.length) continue;
    if (!candidates.length && oldFile.hash !== file.hash) continue;
    const nextEdge = candidates[0];
    const nextTarget = nextEdge ? after.files[nextEdge.target] : coreFiles(oldTarget);
    if (!nextTarget || nextTarget.layer !== 'Core') continue;
    const current = nextEdge?.targetMember && members(nextTarget).get(nextEdge.targetMember);
    const oldSignature = previous.contractSignature ?? previous.signature;
    const newSignature = current?.contractSignature ?? current?.signature;
    let code, reason;
    if (current) {
      if (previous.kind !== current.kind || oldSignature === newSignature ||
        oldSignature === undefined || newSignature === undefined) continue;
      code = 'REFERENCED_SIGNATURE_CHANGED';
      reason = 'The target declaration still resolves, but its captured signature changed. Review this usage against the new contract.';
    } else {
      if (!nextEdge && refKind === 'call') continue;
      if (oldTarget.component !== nextTarget.component || oldTarget.kind !== nextTarget.kind ||
        upper(oldTarget.name) !== upper(nextTarget.name) || nextTarget.members.some(member => sameMember(previous, member))) continue;
      code = 'REFERENCED_MEMBER_MISSING';
      reason = 'The previously resolved declaration is absent from the target source. Review whether it was removed, moved or is now generated.';
    }
    findings.push({
      code, reason, referenceKey, member: oldEdge.name, id: file.id, file: file.name, kind: file.kind,
      component: file.component, layer: file.layer, line: nextEdge?.line ?? oldEdge.line,
      before: oldTarget.id, after: nextTarget.id, beforeLine: previous.line, afterLine: current?.line ?? nextTarget.line,
    });
  }
  return findings;
}
