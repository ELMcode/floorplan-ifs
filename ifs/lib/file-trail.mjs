const compare = (a, b) => a.localeCompare(b, 'en');
const pageSize = 20;

// File IDs and their directions belong to one index generation.
export function verifiedFileTrail(index, start, encoded) {
  if (!index.files[start] || typeof encoded !== 'string' || encoded.length > 400) return null;
  const hops = encoded.split(',');
  if (hops.length > 32) return null;
  const nodes = [start], links = [], steps = [];
  for (const hop of hops) {
    const match = /^([io])(0|[1-9]\d*)$/.exec(hop);
    if (!match) return null;
    const id = Number(match[2]), from = nodes.at(-1);
    if (!index.files[id] || nodes.includes(id)) return null;
    const incoming = match[1] === 'i';
    const edges = (incoming ? index.incoming[from] : index.out[from])
      .filter(edge => (incoming ? edge.source : edge.target) === id);
    if (!edges.length) return null;
    nodes.push(id);
    for (const edge of edges) links.push(edge);
    const first = edges[0];
    steps.push((incoming ? 'Used by' : 'Uses') + ' · ' + first.kind + ' · ' +
      index.files[first.source].path + ' · L' + first.line + (edges.length > 1 ? ' · ' + edges.length + ' occurrences' : ''));
  }
  return { nodes, links, steps };
}

export function fileNeighbors(index, id, options) {
  if (!index.files[id]) return null;
  const incoming = options.direction === 'incoming';
  const query = (options.q ?? '').trim().toLowerCase();
  const matches = new Map();
  for (const edge of incoming ? index.incoming[id] : index.out[id]) {
    const peer = incoming ? edge.source : edge.target;
    if (peer === id) continue;
    let group = matches.get(peer);
    if (!group) {
      const { name, path, component, layer, kind } = index.files[peer];
      group = { id: peer, name, path, component, layer, kind, relations: new Set(), count: 0 };
      matches.set(peer, group);
    }
    group.count++;
    group.relations.add(edge.kind);
  }
  const filtered = [...matches.values()].filter(peer => !query ||
    [peer.name, peer.path, peer.layer, peer.component, ...peer.relations].join(' ').toLowerCase().includes(query))
    .sort((a, b) => compare(a.name, b.name) || compare(a.path, b.path) || a.id - b.id);
  const offset = Math.max(0, Math.min(Number.parseInt(options.offset, 10) || 0, filtered.length));
  return { total: filtered.length, offset, pageSize, items: filtered.slice(offset, offset + pageSize)
    .map(row => ({ ...row, relations: [...row.relations].sort() })) };
}
