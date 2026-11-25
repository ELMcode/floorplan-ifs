import { keyForMember } from './parse.mjs';
import { inspectContractChanges, inspectCoreColumnChanges, introducedCoreCounterpart } from './upgrade-contracts.mjs';

const bounded = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const keyOf = f => [f.layer, f.component, f.kind, f.name.toUpperCase()].join(':');
const codeKey = s => s.toUpperCase();
export const inLayer = (index, file, layer) => !layer || layer === 'all' ||
  (layer === 'touched' ? index.touched[file.id] : file.layer === layer);
const publicFile = ({ id, path, kind, layer, component, name, line, lines, bytes }) =>
  ({ id, path, kind, layer, component, name, line, lines, bytes });

function page(items, filters, fallback = 50) {
  const offset = bounded(filters.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = bounded(filters.limit, fallback, 1, 200);
  return { total: items.length, offset, items: items.slice(offset, offset + limit) };
}

export function searchArtifacts(index, filters = {}) {
  const q = (filters.q ?? '').trim().toLowerCase();
  const { component, layer, kind } = filters;
  const ordered = component ? (index.components.get(component.toUpperCase()) ?? []).map(id => index.files[id])
    .sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id - b.id) : index.ordered;
  const buckets = [[], [], [], [], []];
  for (const file of ordered) {
    if (!inLayer(index, file, layer) || (kind && kind !== file.kind)) continue;
    if (!q) { buckets[0].push(file); continue; }
    const name = file.name.toLowerCase();
    const basename = file.path.slice(file.path.lastIndexOf('/') + 1).toLowerCase();
    const rank = name === q || basename === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 :
      file.path.toLowerCase().includes(q) ? 3 : -1;
    if (rank >= 0) buckets[rank].push(file);
    else if (filters.symbols && q.length >= 2) {
      const match = file.members.find(m => m.name.toLowerCase().includes(q));
      if (match) buckets[4].push({ file, match });
    }
  }
  const result = page(buckets.flat(), filters);
  result.items = result.items.map(item => item.match ? { ...publicFile(item.file), match: item.match } : publicFile(item));
  return result;
}

export function describeArtifact(index, id, filters = {}) {
  const file = index.files[id];
  if (!file) return null;
  const link = e => ({ ...e, file: publicFile(index.files[e.source === id ? e.target : e.source]) });
  return { file: publicFile(file), declaredLayer: file.declaredLayer,
    members: page(file.members, { offset: filters.memberOffset, limit: filters.limit }),
    databaseRelations: file.databaseRelations ?? [],
    outgoing: page(index.out[id].map(link), { offset: filters.outOffset, limit: filters.limit }),
    incoming: page(index.incoming[id].map(link), { offset: filters.inOffset, limit: filters.limit }),
    issues: page(index.issues[id], { offset: filters.issueOffset, limit: filters.limit }) };
}

export function listIssues(index, filters = {}, review) {
  const items = [];
  const layer = filters.layer || 'Cust';
  const q = filters.q?.trim().toLowerCase();
  for (const file of index.files) {
    if (!inLayer(index, file, layer)) continue;
    if (filters.component && filters.component.toUpperCase() !== file.component) continue;
    for (const issue of index.issues[file.id]) {
      if (filters.code && issue.code !== filters.code) continue;
      if (q && !(file.name + ' ' + issue.name + ' ' + file.component).toLowerCase().includes(q)) continue;
      const note = review?.(file, issue);
      if (note !== undefined && filters.dismissed !== '1') continue;
      items.push({ id: file.id, file: file.name, component: file.component, layer: file.layer, ...issue,
        ...(note !== undefined ? { dismissed: true, reviewNote: note } : {}) });
    }
  }
  return page(items, filters);
}

export function impact(index, id, options = {}) {
  if (!index.files[id]) return null;
  const depth = bounded(options.depth, 2, 0, 20);
  const limit = bounded(options.limit, 60, 1, 200);
  const edgeLimit = Math.min(limit * 6, 800);
  const direction = options.direction === 'incoming' || options.direction === 'both' ? options.direction : 'outgoing';
  const nodes = [{ id, distance: 0 }];
  const seen = new Set([id]);
  const links = new Set();
  let truncated = false;
  for (let i = 0; i < nodes.length; i++) {
    const current = nodes[i];
    if (current.distance === depth) continue;
    const add = (edge, next) => {
      if (options.kind && options.kind !== edge.kind) return;
      if (!seen.has(next)) {
        if (nodes.length === limit) { truncated = true; return; }
        seen.add(next);
        nodes.push({ id: next, distance: current.distance + 1 });
      }
      if (links.size < edgeLimit) links.add(edge);
      else if (!links.has(edge)) truncated = true;
    };
    if (direction !== 'incoming') for (const e of index.out[current.id]) add(e, e.target);
    if (direction !== 'outgoing') for (const e of index.incoming[current.id]) add(e, e.source);
  }
  return { nodes: nodes.map(n => ({ ...publicFile(index.files[n.id]), distance: n.distance })),
    links: [...links], depth, direction, truncated };
}

export function shortestPath(index, source, target) {
  if (!index.files[source] || !index.files[target]) return null;
  const queue = [source], previous = new Map([[source, null]]);
  for (let i = 0; i < queue.length && !previous.has(target); i++) {
    for (const edge of index.out[queue[i]]) {
      if (previous.has(edge.target)) continue;
      previous.set(edge.target, edge);
      queue.push(edge.target);
    }
  }
  if (!previous.has(target)) return null;
  const nodes = [target], links = [];
  while (previous.get(nodes.at(-1))) {
    const edge = previous.get(nodes.at(-1));
    links.push(edge);
    nodes.push(edge.source);
  }
  return { nodes: nodes.reverse(), links: links.reverse() };
}

function groupFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const key = keyOf(file);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  return groups;
}

function filePairs(before, after) {
  const destination = new Map(after.map(f => [f.path, f]));
  const oldLeft = [];
  const pairs = [];
  for (const file of before) {
    const samePath = destination.get(file.path);
    if (samePath) {
      pairs.push([file, samePath]);
      destination.delete(samePath.path);
    } else oldLeft.push(file);
  }
  const newLeft = [...destination.values()];
  if (oldLeft.length === 1 && newLeft.length === 1) return [...pairs, [oldLeft[0], newLeft[0]]];
  return [...pairs, ...oldLeft.map(f => [f, null]), ...newLeft.map(f => [null, f])];
}

function baseMembers(base, member) {
  if (!base) return [];
  const matches = base.members.filter(m => m.kind === member.kind && codeKey(m.name) === codeKey(member.name));
  const implementations = matches.filter(m => !m.declaration);
  return implementations.length ? implementations : matches;
}

function overrideRisks(file, oldBase, newBase, oldCust, before, after, output) {
  const add = (member, code, reason, evidence = {}) => output.push({
    code, reason, member: member.name, id: file.id, file: file.name, kind: file.kind, layer: file.layer,
    component: file.component, line: member.line, before: oldBase?.id ?? null, after: newBase?.id ?? null,
    beforeLine: baseMembers(oldBase, member)[0]?.line, afterLine: baseMembers(newBase, member)[0]?.line, ...evidence,
  });
  const scoped = (index, cust, member) => {
    if (!cust || !member) return null;
    const link = index.out[cust.id].find(e => e.kind === 'overrides' && e.sourceMember === keyForMember(member));
    if (!link) return null;
    const artifact = index.files[link.target];
    const target = artifact.members.find(m => keyForMember(m) === link.targetMember);
    return target ? { artifact, target } : null;
  };
  for (const member of file.members) {
    if (!member.annotation) continue;
    const previousCust = oldCust?.members.find(m => m.annotation && m.kind === member.kind && codeKey(m.name) === codeKey(member.name) && m.signature === member.signature);
    const priorMember = previousCust ?? oldCust?.members.find(m => m.annotation && m.kind === member.kind && codeKey(m.name) === codeKey(member.name));
    const inheritedBefore = scoped(before, oldCust, priorMember);
    const inheritedAfter = scoped(after, file, member);
    const old = inheritedBefore ? [inheritedBefore.target] : baseMembers(oldBase, member);
    const handWritten = inheritedAfter ? [inheritedAfter.target] : baseMembers(newBase, member);
    const exactOld = old.find(m => m.signature === (previousCust?.signature ?? member.signature));
    const previousSignature = exactOld ?? only(old);
    const exactNew = handWritten.find(m => m.signature === member.signature);
    const evidence = { before: (inheritedBefore?.artifact ?? oldBase)?.id ?? null,
      after: (inheritedAfter?.artifact ?? newBase)?.id ?? null, beforeLine: previousSignature?.line,
      afterLine: exactNew?.line ?? handWritten[0]?.line };
    if (previousSignature && !handWritten.length) {
      add(member, 'OVERRIDE_BASE_MISSING', 'The previous source declared this base member. Check whether it moved or is generated in the target release.', evidence);
    } else if (previousSignature && !exactNew && handWritten.length &&
      !handWritten.some(m => m.signature === previousSignature.signature) &&
      (member.kind === 'function' || member.kind === 'procedure')) {
      add(member, 'OVERRIDE_SIGNATURE_CHANGED', 'The target Core declares this routine with a different captured signature.', evidence);
    } else if (member.annotation === 'overtake' && exactOld?.fingerprint && exactNew?.fingerprint &&
      exactOld.fingerprint !== exactNew.fingerprint) {
      add(member, 'OVERTAKEN_BODY_CHANGED', 'The target Core changed the implementation replaced by Cust.', evidence);
    } else if (previousSignature && handWritten.length === 1 &&
      ((previousSignature.fingerprint && handWritten[0].fingerprint && previousSignature.fingerprint !== handWritten[0].fingerprint) ||
        previousSignature.signature !== handWritten[0].signature)) {
      add(member, 'CORE_DECLARATION_CHANGED', 'The Core declaration inherited by this customization changed. Review the affected body or contract.', evidence);
    }
  }
  if (file.kind === 'entity' && newBase && oldBase) {
    const fields = source => new Map(source.members.filter(m => m.kind === 'attribute').map(m => [codeKey(m.name), m]));
    const old = fields(oldBase), latest = fields(newBase);
    const added = new Set([...latest.keys()].filter(name => !old.has(name)));
    const edited = [...latest].filter(([name, member]) => old.has(name) && old.get(name).signature !== member.signature);
    const removed = [...old.keys()].filter(name => !latest.has(name));
    for (const member of file.members) {
      if (member.kind === 'attribute' && added.has(codeKey(member.name))) {
        add(member, 'ATTRIBUTE_COLLISION', 'Core now declares an attribute already present in Cust.');
      }
    }
    if (added.size || edited.length || removed.length) {
      const first = [...added, ...edited.map(([name]) => name), ...removed][0];
      add({ name: file.name, line: file.line }, 'ENTITY_MODEL_CHANGED',
        added.size + ' Core attributes added, ' + removed.length + ' removed and ' + edited.length + ' type declarations changed.',
        { beforeLine: old.get(first)?.line, afterLine: latest.get(first)?.line });
    }
  }
}

export function compareReleases(before, after) {
  const left = groupFiles(before.files), right = groupFiles(after.files);
  const items = [], risks = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    for (const [oldFile, newFile] of filePairs(left.get(key) ?? [], right.get(key) ?? [])) {
      const file = newFile || oldFile;
      const status = !oldFile ? 'added' : !newFile ? 'removed' :
        oldFile.hash !== newFile.hash ? 'modified' : oldFile.path !== newFile.path ? 'moved' : 'unchanged';
      if (status !== 'unchanged') items.push({ status, component: file.component, name: file.name,
        kind: file.kind, layer: file.layer, before: oldFile?.id ?? null, after: newFile?.id ?? null,
        oldPath: oldFile?.path, newPath: newFile?.path });
      if (file.layer === 'Core' && status === 'modified') {
        risks.push(...inspectCoreColumnChanges(before, after, oldFile, newFile, target => only(left.get(keyOf(target)))));
      }
      if (file.layer !== 'Cust' || !newFile) continue;
      const coreKey = key.replace(/^Cust:/, 'Core:');
      const previousBase = only(left.get(coreKey));
      const nextBase = only(right.get(coreKey));
      if (oldFile && !left.has(coreKey) && only(left.get(key)) && only(right.get(key))) {
        const counterpart = introducedCoreCounterpart(file, nextBase);
        if (counterpart) risks.push(counterpart);
      }
      overrideRisks(file, previousBase, nextBase, oldFile, before, after, risks);
      if (oldFile) {
        const lostReferences = new Set();
        const prior = new Set(before.issues[oldFile.id].filter(i => i.code === 'UNRESOLVED' || i.code === 'AMBIGUOUS')
          .map(i => i.kind + ':' + codeKey(i.name)));
        const previousEdges = new Set(before.out[oldFile.id].map(e => e.kind + ':' + codeKey(e.name)));
        for (const issue of after.issues[newFile.id]) {
          const ref = issue.kind + ':' + codeKey(issue.name);
          if ((issue.code === 'UNRESOLVED' || issue.code === 'AMBIGUOUS') && !prior.has(ref) && previousEdges.has(ref)) {
            lostReferences.add(ref);
            risks.push({ code: 'DEPENDENCY_LOST', reason: 'A previously resolved reference is now unresolved or ambiguous.',
              member: issue.name, id: file.id, file: file.name, kind: file.kind, layer: file.layer,
              component: file.component, line: issue.line, before: oldFile.id, after: newFile.id,
              beforeLine: before.out[oldFile.id].find(e => e.kind === issue.kind && codeKey(e.name) === codeKey(issue.name))?.line,
              afterLine: issue.line });
          }
        }
        const carried = new Set(before.issues[oldFile.id].map(i => i.code + ':' + codeKey(i.name)));
        const newChecks = new Set();
        for (const issue of after.issues[newFile.id]) {
          if (['UNRESOLVED', 'AMBIGUOUS'].includes(issue.code)) continue;
          const id = issue.code + ':' + codeKey(issue.name);
          if (carried.has(id) || newChecks.has(id)) continue;
          newChecks.add(id);
          risks.push({ code: 'NEW_DIAGNOSTIC', check: issue.code, reason: issue.reason ?? issue.message ?? issue.code,
            member: issue.name, id: file.id, file: file.name, kind: file.kind, layer: file.layer,
            component: file.component, line: issue.line, before: oldFile.id, after: newFile.id, afterLine: issue.line });
        }
        risks.push(...inspectContractChanges(before, after, oldFile, newFile, lostReferences, target => only(right.get(keyOf(target)))));
      }
    }
  }
  return { before: before.label, after: after.label, items, risks };
}

function only(items) {
  return items?.length === 1 ? items[0] : undefined;
}

export function listChanges(comparison, filters = {}) {
  const risks = filters.view === 'risks';
  const q = filters.q?.trim().toLowerCase();
  const items = (risks ? comparison.risks : comparison.items).filter(item =>
    (!filters.layer || filters.layer === item.layer) &&
    (!filters.status || filters.status === (risks ? item.code : item.status)) &&
    (!q || [item.component, item.name, item.file, item.member, item.oldPath, item.newPath]
      .some(value => value?.toLowerCase().includes(q))));
  return { ...page(items, filters), before: comparison.before, after: comparison.after,
    changeCount: comparison.items.length, riskCount: comparison.risks.length };
}

export function componentSummary(index) {
  return [...index.components].sort((a, b) => a[0].localeCompare(b[0], 'en')).map(([name, ids]) => {
    let cust = 0;
    for (const id of ids) if (index.files[id].layer === 'Cust') cust++;
    return { name, core: ids.length - cust, cust };
  });
}
