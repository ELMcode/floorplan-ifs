import { inLayer } from './queries.mjs';

const pageSize = 40;
const neighborLimit = 24;

export function componentFileMap(index, options) {
  const component = (options.component ?? '').toUpperCase();
  const owned = index.components.get(component);
  if (!owned) return null;
  const selectedKinds = new Set((options.kinds ?? '').split(',').filter(Boolean));
  const relations = new Set((options.relations ?? '').split(',').filter(Boolean));
  const query = (options.q ?? '').trim().toLowerCase();
  const layer = options.layer || 'all';
  const includeNeighbors = options.neighbors !== '0';
  const kinds = new Set();
  const matchesScope = file => inLayer(index, file, layer) && (!selectedKinds.size || selectedKinds.has(file.kind));
  const matches = owned.map(id => index.files[id]).filter(file => {
    kinds.add(file.kind);
    return matchesScope(file) && (!query || file.path.toLowerCase().includes(query) || file.name.toLowerCase().includes(query));
  }).sort((a, b) => a.name.localeCompare(b.name, 'en') || a.path.localeCompare(b.path, 'en') || a.id - b.id);
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const page = Math.min(lastPage, Math.max(0, Math.floor(Number(options.page) || 0)));
  const continuous = options.mode === 'continuous';
  const focus = continuous ? matches : matches.slice(page * pageSize, (page + 1) * pageSize);
  const selected = new Set(focus.map(file => file.id));
  const outside = new Map();
  const edges = [];
  const relationKinds = new Set(relations);
  const seeEdge = (edge, peer) => {
    const file = index.files[peer];
    if (!selected.has(peer) && (!includeNeighbors || file.component === component || !matchesScope(file))) return;
    relationKinds.add(edge.kind);
    if (relations.size && !relations.has(edge.kind)) return;
    if (!selected.has(peer)) outside.set(peer, (outside.get(peer) ?? 0) + 1);
    edges.push(edge);
  };
  for (const file of focus) {
    for (const edge of index.out[file.id]) seeEdge(edge, edge.target);
    // Outgoing edges already cover both endpoints when both are on this page.
    for (const edge of index.incoming[file.id]) if (!selected.has(edge.source)) seeEdge(edge, edge.source);
  }
  const ranked = [...outside].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const neighbors = continuous ? ranked : ranked.slice(0, neighborLimit);
  for (const [id] of neighbors) selected.add(id);
  return { files: [...focus, ...neighbors.map(([id]) => index.files[id])],
    edges: edges.filter(edge => selected.has(edge.source) && selected.has(edge.target)),
    scope: { component, total: matches.length, start: focus.length ? (continuous ? 1 : page * pageSize + 1) : 0,
      end: continuous ? matches.length : page * pageSize + focus.length, page: continuous ? 0 : page,
      lastPage: continuous ? 0 : lastPage, neighbors: neighbors.length, neighborTotal: outside.size,
      kinds: [...kinds].sort(), relationKinds: [...relationKinds].sort() } };
}

// Only file metadata crosses the browser boundary. Collapse repeated references
// between two files by relation kind and retain the evidence count.
export function continuousFileGraph(index, options) {
  const graph = componentFileMap(index, { ...options, mode: 'continuous' });
  if (!graph) return null;
  const links = new Map();
  for (const edge of graph.edges) {
    const key = edge.source + '/' + edge.target + '/' + edge.kind;
    const link = links.get(key);
    if (link) link[3]++;
    else links.set(key, [edge.source, edge.target, edge.kind, 1]);
  }
  return { scope: graph.scope, files: graph.files.map(({ id, path, layer, kind, component }) =>
    ({ id, path, layer, kind, component })), links: [...links.values()] };
}
