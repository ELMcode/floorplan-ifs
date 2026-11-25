import { keyForMember } from './parse.mjs';

const contractLinks = new Set(['call', 'generated-call', 'action', 'binding']);
const layeredKinds = new Set(['entity', 'enumeration', 'utility', 'client', 'projection', 'fragment', 'plsql', 'plsvc', 'views', 'storage']);
const upper = value => value?.toUpperCase() ?? '';
const refName = edge => edge.kind === 'generated-call' ? 'call' : edge.kind;

export function introducedCoreCounterpart(cust, nextCore) {
  if (!nextCore || !layeredKinds.has(cust.kind) || cust.component === 'UNASSIGNED') return undefined;
  return { code: 'CORE_COUNTERPART_ADDED', severity: 'info', member: cust.name,
    reason: 'Target Core now contains a layered artifact with this component and logical name. Review how the existing Cust artifact should be layered.',
    id: cust.id, file: cust.name, kind: cust.kind, component: cust.component, layer: cust.layer, line: cust.line,
    before: null, after: nextCore.id, afterLine: nextCore.line };
}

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

function queryOwner(file, line) {
  let owner;
  for (const member of file.members) {
    if (!['procedure', 'function', 'relation'].includes(member.kind) || member.declaration || member.endLine === undefined ||
      member.line > line || member.endLine < line) continue;
    if (!owner || owner.line < member.line) owner = member;
  }
  return owner;
}

const ownerIdentity = member => [member?.kind, upper(member?.name), upper(member?.scope)];
const columnIdentity = (issue, owner) => JSON.stringify([upper(issue.name), ownerIdentity(owner),
  (issue.evidence ?? []).map(evidence => upper(evidence.name)).sort()]);

function existingColumnContributor(previous, current, evidence) {
  if (!previous) return false;
  if (previous.hash === current.hash) return true;
  let candidates;
  if (current.kind === 'entity') {
    const relations = file => file.databaseRelations?.map(({kind, name, table}) => JSON.stringify([kind, name, table])).sort().join('|');
    if (!relations(previous) || relations(previous) !== relations(current)) return false;
    const attributes = current.members.filter(member => member.kind === 'attribute' && member.line <= evidence.line);
    if (!attributes.length) return false;
    const lastLine = attributes.reduce((line, member) => Math.max(line, member.line), 0);
    candidates = attributes.filter(member => member.line === lastLine);
  } else {
    candidates = current.members.filter(member => member.kind === 'relation' && upper(member.name) === upper(evidence.name) &&
      member.line <= evidence.line && member.endLine >= evidence.line);
  }
  if (candidates.length !== 1 || !candidates[0].fingerprint) return false;
  const [definition] = candidates;
  const matches = previous.members.filter(member => sameMember(member, definition));
  return matches.length === 1 && matches[0].annotation === definition.annotation && matches[0].fingerprint === definition.fingerprint;
}

export function inspectCoreColumnChanges(before, after, oldCore, newCore, oldCust) {
  if (oldCore.hash === newCore.hash) return [];
  const added = after.issues[newCore.id].filter(issue => issue.code === 'COLUMN_AMBIGUOUS');
  if (!added.length) return [];
  const oldCounts = new Map();
  for (const issue of before.issues[oldCore.id]) {
    if (issue.code !== 'COLUMN_AMBIGUOUS') continue;
    const signature = columnIdentity(issue, queryOwner(oldCore, issue.line));
    oldCounts.set(signature, (oldCounts.get(signature) ?? 0) + 1);
  }
  const origins = added.map(issue => {
    const owner = queryOwner(newCore, issue.line);
    return { issue, owner, signature: columnIdentity(issue, owner) };
  });
  const totals = new Map();
  for (const { signature } of origins) totals.set(signature, (totals.get(signature) ?? 0) + 1);
  const unmatched = new Map(oldCounts);
  const findings = [];
  const reported = new Set();
  for (const { issue, owner, signature } of origins) {
    const previous = unmatched.get(signature) ?? 0;
    if (previous) { unmatched.set(signature, previous - 1); continue; }
    const beforeOwner = owner && oldCore.members.find(member => !member.declaration && sameMember(member, owner));
    for (const contribution of issue.evidence ?? []) {
      const cust = after.files[contribution.id];
      if (!contribution.added || cust?.layer !== 'Cust' || !existingColumnContributor(oldCust(cust), cust, contribution)) continue;
      const referenceKey = JSON.stringify([newCore.component, newCore.kind, upper(newCore.name), signature, upper(contribution.name)]);
      const key = cust.id + ':' + referenceKey;
      if (reported.has(key)) continue;
      reported.add(key);
      const oldCount = oldCounts.get(signature) ?? 0;
      findings.push({ code: 'CORE_COLUMN_AMBIGUITY', check: issue.code, referenceKey, member: issue.name,
        relatedRelation: contribution.name, coreOccurrences: totals.get(signature) - oldCount,
        reason: oldCount ? 'The changed Core scope has additional ambiguous references to a column supplied by this existing Cust definition.' :
          'An unqualified reference in changed Core SQL now matches a column supplied by this existing Cust definition.',
        id: cust.id, file: cust.name, kind: cust.kind, component: cust.component, layer: cust.layer, line: contribution.line,
        before: oldCore.id, after: newCore.id, beforeLine: beforeOwner?.line ?? oldCore.line, afterLine: issue.line });
    }
  }
  return findings;
}

export function observeCoreColumnAmbiguity(projected, delivered, risk, cust, deliveredCoreIds) {
  if (risk.code !== 'CORE_COLUMN_AMBIGUITY' || !cust) return undefined;
  const expected = projected.files[risk.after];
  const caller = delivered.files[deliveredCoreIds.get(expected?.path)];
  if (!caller || caller.hash !== expected.hash) return undefined;
  const issue = delivered.issues[caller.id].find(item => item.code === risk.check && item.line === risk.afterLine &&
    upper(item.name) === upper(risk.member));
  return issue?.evidence?.find(item => item.added && item.id === cust.id && upper(item.name) === upper(risk.relatedRelation));
}
