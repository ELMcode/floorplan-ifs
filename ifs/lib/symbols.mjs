import { dbName, keyForMember } from './parse.mjs';
import { inLayer } from './queries.mjs';

const kindsWithPackages = new Set(['plsql', 'plsvc', 'api', 'apy']);
export const symbolRef = (id, key = '') => id + '/' + key;

function resolveObject(index, reference) {
  const [raw, ...rest] = String(reference ?? '').split('/');
  const key = rest.join('/');
  if (!/^\d+$/.test(raw)) return null;
  const file = index.files[Number(raw)];
  if (!file) return null;
  const member = key ? file.members.find(m => keyForMember(m) === key) : null;
  if (key && !member) return null;
  return object(file, member);
}

function object(file, member) {
  return { ref: symbolRef(file.id, member ? keyForMember(member) : ''), id: file.id,
    name: member?.name ?? file.name, kind: member?.relationKind ?? member?.kind ?? file.kind, artifact: file.name,
    artifactKind: file.kind, layer: file.layer, component: file.component, path: file.path,
    line: member?.line ?? file.line,
    ...(member ? { member: keyForMember(member), endLine: member.endLine, signature: member.signature,
      annotation: member.annotation, scope: member.scope, inferred: member.inferred, usageOnly: member.usageOnly } : {}) };
}

export function searchSymbols(index, options = {}) {
  const query = (options.q ?? '').trim().toUpperCase();
  const names = query.split('.');
  const qualified = names.length === 2;
  const limit = number(options.limit, 50, 200);
  const offset = number(options.offset, 0);
  const files = options.component ? (index.components.get(options.component.toUpperCase()) ?? []).map(id => index.files[id]) : index.ordered;
  const buckets = [[], [], []];
  let total = 0;
  const routines = options.routines === '1';
  for (const file of files) {
    if (options.artifactKind && options.artifactKind !== file.kind) continue;
    if (routines && !kindsWithPackages.has(file.kind)) continue;
    if (!inLayer(index, file, options.layer)) continue;
    if (qualified && file.name.toUpperCase() !== names[0] &&
      !(kindsWithPackages.has(file.kind) && (file.packages?.some(p => p.toUpperCase() === names[0]) ||
        dbName(file.name) + (file.kind === 'plsvc' ? '_SVC' : '_API') === names[0])) &&
      !(file.kind === 'entity' && dbName(file.name) + '_API' === names[0])) continue;
    const packageMatch = routines && !qualified && (file.name.toUpperCase() === query ||
      file.packages?.some(name => name.toUpperCase() === query) || dbName(file.name) + (file.kind === 'plsvc' ? '_SVC' : '_API') === query);
    const pattern = qualified ? names[1] : packageMatch ? '' : query;
    for (const m of file.members) {
      if (m.reference) continue;
      if (routines && (m.declaration || !['procedure', 'function'].includes(m.kind))) continue;
      if (options.kind && options.kind !== m.kind && options.kind !== m.relationKind) continue;
      const name = m.name.toUpperCase();
      const rank = !pattern || name === pattern ? 0 : name.startsWith(pattern) ? 1 : name.includes(pattern) ? 2 : -1;
      if (rank < 0) continue;
      total++;
      if (!query && options.preview === '1' && total > offset + limit) {
        return { offset, hasMore: true, items: buckets[0].slice(offset, offset + limit).map(([f, m]) => object(f, m)) };
      }
      const bucket = buckets[rank];
      if (bucket.length < offset + limit) bucket.push([file, m]);
    }
  }
  const all = buckets.flat();
  return { total, offset, items: all.slice(offset, offset + limit).map(([f, m]) => object(f, m)) };
}

const number = (value, fallback, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(+value) && +value >= 0 ? Math.min(+value, max) : fallback;

const dispatchKinds = new Set(['call', 'local-call', 'action-implementation']);
const flowKinds = new Set([...dispatchKinds, 'action', 'generated-call', 'overrides']);
const memberTargets = edge => edge.targetMember ? [edge.targetMember] : edge.targetMembers?.length ? edge.targetMembers : [''];

export function dispatched(index, edge, effective) {
  if (!effective || !edge.targetMember || !dispatchKinds.has(edge.kind)) return edge;
  const baselineTarget = symbolRef(edge.target, edge.targetMember);
  const target = index.runtimeOverrides?.get(baselineTarget);
  if (!target) return edge;
  const source = symbolRef(edge.source, edge.sourceMember);
  if (source === baselineTarget || source === symbolRef(target.source, target.sourceMember)) return edge;
  return { ...edge, target: target.source, targetMember: target.sourceMember, baselineTarget, runtimeDispatch: true };
}

function incomingEdges(index, item, effective) {
  const extra = index.objectIncoming?.[item.id];
  const incoming = extra?.length ? [...index.incoming[item.id], ...extra] : index.incoming[item.id];
  if (!effective || !index.runtimeOverrides?.size || item.layer !== 'Cust') return incoming;
  let result;
  for (const base of index.out[item.id]) {
    if (base.kind !== 'overrides' || (item.member && base.sourceMember !== item.member)) continue;
    const dispatch = index.runtimeOverrides.get(symbolRef(base.target, base.targetMember));
    if (dispatch?.source !== item.id || dispatch.sourceMember !== base.sourceMember) continue;
    result ??= new Set(incoming);
    for (const edge of index.incoming[base.target]) {
      if (edge.targetMember === base.targetMember && dispatchKinds.has(edge.kind)) result.add(edge);
    }
  }
  return result ?? incoming;
}

export function objectEdges(index, reference, direction = 'both', execution = 'baseline') {
  const item = resolveObject(index, reference);
  if (!item) return null;
  const effective = execution === 'effective';
  const edges = [];
  const extra = index.objectOut?.[item.id];
  const outgoing = extra?.length ? [...index.out[item.id], ...extra] : index.out[item.id];
  if (direction !== 'incoming') for (const edge of outgoing) {
    if (edge.effectiveOnly && !effective) continue;
    if (item.member && item.member !== edge.sourceMember) continue;
    const e = dispatched(index, edge, effective);
    const targets = memberTargets(e);
    for (const t of targets) edges.push({ ...e, from: symbolRef(e.source, e.sourceMember || ''), to: symbolRef(e.target, t),
      other: resolveObject(index, symbolRef(e.target, t)), direction: 'outgoing', ...(targets.length > 1 ? { ambiguous: true } : {}) });
  }
  if (direction !== 'outgoing') for (const edge of incomingEdges(index, item, effective)) {
    if (edge.effectiveOnly && !effective) continue;
    const e = dispatched(index, edge, effective);
    if (e.target !== item.id) continue;
    const targets = memberTargets(e);
    if (item.member && !targets.includes(item.member)) continue;
    const from = symbolRef(e.source, e.sourceMember || '');
    const to = symbolRef(e.target, item.member || e.targetMember || '');
    edges.push({ ...e, from, to, other: resolveObject(index, from), direction: 'incoming', ...(targets.length > 1 ? { ambiguous: true } : {}) });
  }
  return { item, edges: edges.filter(e => e.other) };
}

export function inspectObject(index, reference, options = {}) {
  const data = objectEdges(index, reference, options.direction, options.execution);
  if (!data) return null;
  const list = data.edges.filter(e => !options.kind || options.kind === e.kind);
  const offset = number(options.offset, 0);
  return { item: data.item, total: list.length, offset, items: list.slice(offset, offset + number(options.limit, 50, 200)) };
}

export function objectImpact(index, reference, options = {}) {
  const first = resolveObject(index, reference);
  if (!first) return null;
  const max = Math.max(1, number(options.limit, 70, 140));
  const depth = number(options.depth, 2, 15);
  const nodes = [{ ...first, distance: 0 }];
  const seen = new Set([first.ref]);
  const links = new Map();
  let truncated = false;
  function admit(edge, origin, distance) {
    if (!seen.has(edge.other.ref)) {
      if (nodes.length >= max) { truncated = true; return; }
      seen.add(edge.other.ref);
      nodes.push({ ...edge.other, distance });
    }
    const from = edge.direction === 'incoming' ? edge.other.ref : origin;
    const to = edge.direction === 'incoming' ? origin : edge.other.ref;
    const key = [from, to, edge.kind, edge.name, edge.line].join('|');
    if (links.size < max * 5) links.set(key, from === edge.from && to === edge.to ? edge : { ...edge, from, to });
    else if (!links.has(key)) truncated = true;
  }
  for (let firstInWave = 0, distance = 1; firstInWave < nodes.length && distance <= depth; distance++) {
    const boundary = nodes.length;
    const supporting = [];
    for (; firstInWave < boundary; firstInWave++) {
      const origin = nodes[firstInWave].ref;
      const edges = objectEdges(index, origin, options.direction, options.execution)?.edges ?? [];
      for (const edge of edges) {
        if (options.kind && options.kind !== edge.kind) continue;
        // A wide datasource at this depth must not crowd out executable paths from adjacent nodes.
        if (flowKinds.has(edge.kind)) admit(edge, origin, distance);
        else supporting.push([edge, origin]);
      }
    }
    for (const [edge, origin] of supporting) admit(edge, origin, distance);
  }
  return { nodes, links: [...links.values()], depth, truncated };
}
