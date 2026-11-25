const bounded = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const keyOf = f => [f.layer, f.component, f.kind, f.name.toUpperCase()].join(':');
const codeKey = s => s.toUpperCase();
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
  const files = component ? (index.components.get(component.toUpperCase()) ?? []).map(id => index.files[id]) : index.files;
  const items = [];
  for (const file of files) {
    if ((layer && layer !== file.layer) || (kind && kind !== file.kind)) continue;
    const name = file.name.toLowerCase();
    const basename = file.path.slice(file.path.lastIndexOf('/') + 1).toLowerCase();
    const rank = !q || name === q || basename === q ? 0 :
      name.startsWith(q) ? 1 : name.includes(q) ? 2 :
      file.path.toLowerCase().includes(q) ? 3 : -1;
    if (rank >= 0) items.push({ file, rank });
    else if (filters.symbols && q.length >= 2) {
      const match = file.members.find(m => m.name.toLowerCase().includes(q));
      if (match) items.push({ file, rank: 4, match });
    }
  }
  items.sort((a, b) => a.rank - b.rank || a.file.name.localeCompare(b.file.name, 'en') || a.file.id - b.file.id);
  const result = page(items, filters);
  result.items = result.items.map(({ file, match }) => ({ ...publicFile(file), ...(match ? { match } : {}) }));
  return result;
}

export function describeArtifact(index, id, filters = {}) {
  const file = index.files[id];
  if (!file) return null;
  const link = e => ({ ...e, file: publicFile(index.files[e.source === id ? e.target : e.source]) });
  return { file: publicFile(file), declaredLayer: file.declaredLayer,
    members: page(file.members, { offset: filters.memberOffset, limit: filters.limit }),
    outgoing: page(index.out[id].map(link), { offset: filters.outOffset, limit: filters.limit }),
    incoming: page(index.incoming[id].map(link), { offset: filters.inOffset, limit: filters.limit }),
    issues: page(index.issues[id], { offset: filters.issueOffset, limit: filters.limit }) };
}

export function listIssues(index, filters = {}) {
  const items = [];
  const layer = filters.layer || 'Cust';
  const q = filters.q?.trim().toLowerCase();
  for (const file of index.files) {
    if (layer !== 'all' && layer !== file.layer) continue;
    if (filters.component && filters.component.toUpperCase() !== file.component) continue;
    for (const issue of index.issues[file.id]) {
      if (filters.code && issue.code !== filters.code) continue;
      if (q && !(file.name + ' ' + issue.name + ' ' + file.component).toLowerCase().includes(q)) continue;
      items.push({ id: file.id, file: file.name, component: file.component, layer: file.layer, ...issue });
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
  const destination = new Map(after.map(f => [f.path.toUpperCase(), f]));
  const oldLeft = [];
  const pairs = [];
  for (const file of before) {
    const samePath = destination.get(file.path.toUpperCase());
    if (samePath) {
      pairs.push([file, samePath]);
      destination.delete(samePath.path.toUpperCase());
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

function overrideRisks(file, oldBase, newBase, oldCust, currentBase, output) {
  const add = (member, code, reason) => output.push({
    code, reason, member: member.name, id: file.id, file: file.name, kind: file.kind, layer: file.layer,
    component: file.component, line: member.line, before: oldBase?.id ?? null, after: currentBase?.id ?? null,
  });
  for (const member of file.members) {
    if (!member.annotation) continue;
    const previousCust = oldCust?.members.find(m => m.annotation && m.kind === member.kind && codeKey(m.name) === codeKey(member.name) && m.signature === member.signature);
    const old = baseMembers(oldBase, member);
    const handWritten = baseMembers(newBase, member);
    const exactOld = old.find(m => m.signature === (previousCust?.signature ?? member.signature));
    const exactNew = handWritten.find(m => m.signature === member.signature);
    if ((exactOld || old.length === 1) && !handWritten.length) {
      add(member, 'OVERRIDE_BASE_MISSING', 'The previous source declared this base member. Check whether it moved or is generated in the target release.');
    } else if ((exactOld || old.length === 1) && !exactNew && handWritten.length &&
      (member.kind === 'function' || member.kind === 'procedure')) {
      add(member, 'OVERRIDE_SIGNATURE_CHANGED', 'The target Core declares this routine with a different captured signature.');
    } else if (member.annotation === 'overtake' && exactOld?.fingerprint && exactNew?.fingerprint &&
      exactOld.fingerprint !== exactNew.fingerprint) {
      add(member, 'OVERTAKEN_BODY_CHANGED', 'The target Core changed the body of a routine replaced by Cust.');
    }
  }
  if (file.kind === 'entity' && newBase && oldBase) {
    const old = new Set(oldBase.members.filter(m => m.kind === 'attribute').map(m => codeKey(m.name)));
    const added = new Set(newBase.members.filter(m => m.kind === 'attribute' && !old.has(codeKey(m.name))).map(m => codeKey(m.name)));
    for (const member of file.members) {
      if (member.kind === 'attribute' && added.has(codeKey(member.name))) {
        add(member, 'ATTRIBUTE_COLLISION', 'Core now declares an attribute already present in Cust.');
      }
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
      if (file.layer !== 'Cust' || !newFile) continue;
      const previousBase = only(left.get(key.replace(/^Cust:/, 'Core:')));
      const nextBase = only(right.get(key.replace(/^Cust:/, 'Core:')));
      overrideRisks(file, previousBase, nextBase, oldFile, nextBase, risks);
      if (oldFile) {
        const prior = new Set(before.issues[oldFile.id].filter(i => i.code === 'UNRESOLVED' || i.code === 'AMBIGUOUS')
          .map(i => i.kind + ':' + codeKey(i.name)));
        const previousEdges = new Set(before.out[oldFile.id].map(e => e.kind + ':' + codeKey(e.name)));
        for (const issue of after.issues[newFile.id]) {
          const ref = issue.kind + ':' + codeKey(issue.name);
          if ((issue.code === 'UNRESOLVED' || issue.code === 'AMBIGUOUS') && !prior.has(ref) && previousEdges.has(ref)) {
            risks.push({ code: 'DEPENDENCY_LOST', reason: 'A previously resolved reference is now unresolved or ambiguous.',
              member: issue.name, id: file.id, file: file.name, kind: file.kind, layer: file.layer,
              component: file.component, line: issue.line, before: oldFile.id, after: newFile.id });
          }
        }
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
