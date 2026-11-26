export const rowHeight = 88;
export const cardHeight = 64;
const inset = 24, gap = 26;

// Directional walks are independent, so following both never turns around
// at a shared dependency and accidentally selects its unrelated callers.
export function adjacency(links) {
  const incoming = new Map(), outgoing = new Map();
  const add = (map, id, edge) => {
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(edge);
  };
  for (const edge of links) {
    add(outgoing, edge[0], edge);
    add(incoming, edge[1], edge);
  }
  return { incoming, outgoing };
}

export function fileContext(origin, graph, direction, depth) {
  const files = new Set([origin]), links = new Set();
  for (const side of ['outgoing', 'incoming']) {
    if (side !== direction && direction !== 'both') continue;
    const queue = [origin], visited = new Set(queue);
    const target = side === 'outgoing' ? 1 : 0;
    for (const id of queue) for (const edge of graph[side].get(id) ?? []) {
      links.add(edge);
      const next = edge[target];
      files.add(next);
      if (depth === 'full' && !visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return { files, links };
}

export function canvasLayout(files, component, viewportWidth, widthFactor, origin) {
  const width = Math.max(250, Math.floor(viewportWidth * widthFactor));
  const columns = Math.max(1, Math.floor((width - inset * 2 + gap) / (204 + gap)));
  const pitch = (width - inset * 2 + gap) / columns;
  const bands = new Map(), positions = new Map();
  for (const file of files) {
    const external = file.external ?? (file.component !== component);
    const selected = file.id === origin;
    const key = selected ? (file.ref ? 'Selected object' : 'Selected file') :
      file.band ? file.band + ' · ' + file.layer + ' / ' + file.kind : (external ? 'External neighbors' : component) + ' / ' + file.kind;
    if (!bands.has(key)) bands.set(key, { key, external, selected, files: [] });
    bands.get(key).files.push(file);
  }
  let y = 0;
  const ordered = [...bands.values()].sort((a, b) => Number(b.selected) - Number(a.selected) ||
    Number(a.external) - Number(b.external) || a.key.localeCompare(b.key, 'en'));
  for (const band of ordered) {
    band.top = y;
    band.start = y + 46;
    for (let i = 0; i < band.files.length; i++) {
      positions.set(band.files[i].id, { x: inset + i % columns * pitch, y: band.start + Math.floor(i / columns) * rowHeight });
    }
    y = band.start + Math.ceil(band.files.length / columns) * rowHeight + 6;
    band.bottom = y;
  }
  return { bands: ordered, positions, width, columns, pitch, cardWidth: pitch - gap, height: y };
}

export function windowFiles(layout, left, top, width, height) {
  const files = [], headings = [];
  const firstCol = Math.max(0, Math.floor((left - inset) / layout.pitch) - 1);
  const lastCol = Math.min(layout.columns, Math.ceil((left + width - inset) / layout.pitch) + 1);
  for (const band of layout.bands) {
    if (band.bottom < top - rowHeight) continue;
    if (band.top > top + height + rowHeight) break;
    if (band.start >= top - rowHeight) headings.push(band);
    const first = Math.max(0, Math.floor((top - band.start) / rowHeight) - 1);
    const last = Math.min(Math.ceil(band.files.length / layout.columns), Math.ceil((top + height - band.start) / rowHeight) + 1);
    for (let row = first; row < last; row++) {
      for (let col = firstCol; col < lastCol; col++) {
        const file = band.files[row * layout.columns + col];
        if (file) files.push(file);
      }
    }
  }
  return { files, headings };
}
