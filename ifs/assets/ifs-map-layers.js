(() => {
  'use strict';
  const map = window.Floorplan;
  const { nodes, pairs } = map.graph.ifs.architecture;
  const title = new Map([
    ['client', 'Client'], ['projection', 'Projection'], ['service', 'Service'],
    ['plsql', 'PL/SQL'], ['data', 'Data'], ['fragment', 'Shared fragments'], ['support', 'Supporting artifacts'],
  ]);
  const scope = new URL(location.href);
  let layers = scope.searchParams.get('layout') === 'layers';
  const initialDirection = scope.searchParams.get('highlightDirection');
  let direction = ['incoming', 'outgoing'].includes(initialDirection) ? initialDirection : 'both';
  let extent = scope.searchParams.get('highlight') === 'full' ? 'full' : 'direct';

  function updateAddress(values) {
    const url = new URL(location.href);
    for (const [key, value] of Object.entries(values)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    history.replaceState(history.state, '', url);
  }

  function graphContext(origin, edges) {
    const nodes = new Set([origin]), selectedEdges = new Set();
    for (const side of ['incoming', 'outgoing']) {
      if (direction !== 'both' && side !== direction) continue;
      const from = side === 'outgoing' ? 'a' : 'b', to = from === 'a' ? 'b' : 'a';
      const next = new Map();
      for (const edge of edges) {
        if (!next.has(edge[from])) next.set(edge[from], []);
        next.get(edge[from]).push(edge);
      }
      const visited = new Set([origin]), queue = [origin];
      for (const id of queue) for (const edge of next.get(id) ?? []) {
        selectedEdges.add(edge.id);
        const other = edge[to];
        nodes.add(other);
        if (extent === 'full' && !visited.has(other)) { visited.add(other); queue.push(other); }
      }
    }
    return { nodes, edges: selectedEdges };
  }

  function layeredCoordinates(view, children) {
    const byId = new Map(children.map(child => [child.id, child]));
    const groups = new Map([...title.keys()].map(key => [key, []]));
    for (const child of children) groups.get(nodes[child.id]?.lane ?? 'support').push(child);
    const placed = new Map(), guides = [], ordered = [];
    const paired = new Map(pairs.filter(({ cust, base }) => byId.has(cust) && byId.has(base))
      .flatMap(pair => [[pair.cust, pair], [pair.base, pair]]));
    const width = Math.max(300, ...children.map(child => child.width));
    const gutter = 112, margin = 45;
    let column = 0, bottom = 89;
    for (const [lane, members] of groups) {
      if (!members.length) continue;
      const x = margin + column * (width + gutter);
      const insertAt = guides.length;
      let y = 100;
      const place = child => {
        const position = { ...child, x, y };
        placed.set(child.id, { ...position, column, ports: [] });
        ordered.push(position);
        y += child.height + 24;
      };
      for (const child of members) {
        if (placed.has(child.id)) continue;
        const pair = paired.get(child.id);
        if (pair) {
          const top = y;
          y += 24;
          place(byId.get(pair.cust));
          place(byId.get(pair.base));
          guides.push({ kind: 'pair', label: 'Cust / Core pair', x: x - 10, y: top - 4, width: width + 20, height: y - top - 8 });
          y += 14;
        } else place(child);
      }
      guides.splice(insertAt, 0, { kind: 'lane', label: title.get(lane), x: x - 20, y: 40, width: width + 40, height: y - 36 });
      bottom = Math.max(bottom, y + 4);
      column++;
    }
    for (const edge of view.edges) {
      placed.get(edge.a)?.ports.push(edge.id + ':out');
      placed.get(edge.b)?.ports.push(edge.id + ':in');
    }
    const rows = new Map(), routes = [];
    const port = (node, side, key) => {
      const last = node.ports.length - 1;
      const step = Math.min(7, Math.max(0, node.height - 24) / Math.max(1, last));
      return { x: side === 1 ? node.x + node.width : node.x,
        y: node.y + node.height / 2 + step * (node.ports.indexOf(key) - last / 2) };
    };
    const slot = key => {
      const count = rows.get(key) ?? 0;
      rows.set(key, count + 1);
      return count;
    };
    let longest = bottom;
    for (const edge of view.edges) {
      const a = placed.get(edge.a), b = placed.get(edge.b);
      if (!a || !b) continue;
      const diff = b.column - a.column;
      const start = port(a, diff < 0 ? -1 : 1, edge.id + ':out');
      const end = port(b, diff > 0 ? -1 : 1, edge.id + ':in');
      const channel = 28 + 4 * (slot(Math.min(a.column, b.column)) % 14);
      let bendPoints;
      if (Math.abs(diff) <= 1) {
        const x = (diff === 0 ? Math.max(start.x, end.x) : Math.min(start.x, end.x)) + channel;
        bendPoints = [{ x, y: start.y }, { x, y: end.y }];
      } else {
        const step = Math.sign(diff);
        const x = start.x + step * channel, x2 = end.x - step * channel;
        const y = bottom + 22 + 7 * (slot('outer') % 24);
        longest = Math.max(longest, y);
        bendPoints = [{ x, y: start.y }, { x, y }, { x: x2, y }, { x: x2, y: end.y }];
      }
      routes.push({ id: edge.id, sections: [{ startPoint: start, bendPoints, endPoint: end }] });
    }
    return { children: ordered, edges: routes, guides, directed: true,
      width: Math.max(160, margin + column * (width + gutter) + 10), height: longest + 40 };
  }

  map.setPresentation({
    layout: (view, children) => layers && view.container === 'root' ? layeredCoordinates(view, children) : null,
    context: (origin, view) => view?.container === 'root' && nodes[origin] ? graphContext(origin, view.edges) : null,
  });
  const control = map.addHeaderButton({ id: 'ifs-layer-layout', label: 'IFS layers', icon: 'feature',
    title: 'Arrange the current map by IFS application layer', onClick(_event, button) {
      layers = !layers;
      button.setAttribute('aria-pressed', String(layers));
      if (!layers) jump.hidden = true;
      updateAddress({ layout: layers ? 'layers' : '' });
      if (map.state.container !== 'root') map.go('root', { select: typeof map.state.selected === 'string' ? map.state.selected : null });
      else map.render({ keepTransform: false });
    } });
  control.setAttribute('aria-pressed', String(layers));
  const jump = document.createElement('select');
  jump.className = 'ifs-layer-jump';
  jump.setAttribute('aria-label', 'Jump to layer');
  jump.hidden = true;
  control.after(jump);
  const choices = new Map();
  const option = (value, label) => Object.assign(document.createElement('option'), { value, textContent: label });
  jump.addEventListener('change', () => {
    const lane = jump.value;
    jump.value = '';
    if (lane === 'fit') { map.fit(true); return; }
    const entries = choices.get(lane);
    if (!entries?.length) return;
    const selected = map.state.selected;
    const target = entries.includes(selected) ? selected : entries[0];
    if (target !== selected) map.select(target);
    map.zoomToItem(target);
    map.state.chipEls.get(target)?.focus({ preventScroll: true });
  });

  const css = document.createElement('style');
  css.textContent = `
    #ifs-layer-layout[aria-pressed="true"] { background: var(--well); box-shadow: inset 0 0 0 1px var(--hair-2); }
    .ifs-layer-jump { max-width: min(188px, 46vw); min-height: 36px; border: 1px solid var(--hair-2); border-radius: 7px;
      padding: 0 6px; background: var(--surface); color: var(--text); font: inherit; }
    .ifs-layer-jump[hidden] { display: none; }
    @media (max-width: 999px), (pointer: coarse) { .ifs-layer-jump { min-height: 44px; } }
    .view-guide.lane rect { fill: rgba(var(--ink), .032); stroke: var(--hair-2); }
    .view-guide.lane text { fill: var(--text); font-size: 17px; font-weight: 650; }
    .view-guide.pair rect { fill: none; stroke: var(--hair-2); stroke-dasharray: 5 4; }
    .view-guide.pair text { fill: var(--text-2); font-size: 12px; }
    .node[tabindex]:focus-visible .card { outline: 2px solid var(--ring); outline-offset: 4px; }
    .edge .direction { pointer-events: none; }
    .ifs-context-controls { display: flex; flex-wrap: wrap; gap: 8px 12px; }
    .ifs-context-controls label { flex: 1 1 108px; display: grid; gap: 4px; color: var(--text-2); }
    .ifs-context-controls select { width: 100%; min-height: 36px; padding: 6px; border: 1px solid var(--hair-2); border-radius: 6px;
      background: var(--surface); color: var(--text); font: inherit; }
    .ifs-context-count { display: block; margin-top: 8px; color: var(--text-3); }
  `;
  document.head.append(css);

  const pairIds = new Set(pairs.flatMap(({ cust, base }) => [cust, base]));
  function updateKeyboard(selected = map.state.selected) {
    if (map.state.container !== 'root') return;
    for (const [id, card] of map.state.chipEls ?? []) {
      const node = nodes[id];
      if (!node) continue;
      card.setAttribute('aria-pressed', String(id === selected));
      if (card.hasAttribute('tabindex')) continue;
      card.setAttribute('tabindex', '0');
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', [map.info(id).name, title.get(node.lane), node.layer,
        pairIds.has(id) ? 'Paired Cust and Core sources' : ''].filter(Boolean).join(', '));
      card.addEventListener('focus', () => { if (card.matches(':focus-visible')) map.bringIntoView(id); });
      card.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        map.select(id);
      });
    }
  }
  map.on('render', ({ view } = {}) => {
    updateKeyboard();
    choices.clear();
    for (const item of map.state.layout?.children ?? []) {
      const lane = nodes[item.id]?.lane;
      if (!lane) continue;
      if (!choices.has(lane)) choices.set(lane, []);
      choices.get(lane).push(item.id);
    }
    jump.hidden = !layers || view?.container !== 'root' || !choices.size;
    if (!jump.hidden) {
      jump.replaceChildren(option('', 'Jump to layer'), ...[...title].filter(([lane]) => choices.has(lane))
        .map(([lane, label]) => option(lane, label + ' (' + choices.get(lane).length + ')')), option('fit', 'Fit entire map'));
    }
  });
  map.on('panel', ({ selected }) => updateKeyboard(selected));
  map.addPanelSection('item', target => {
    if (map.state.container !== 'root' || !nodes[target]) return null;
    return { top: true, html: `<div class="sec"><h4>Highlight links in this map</h4>
      <div class="ifs-context-controls"><label>Direction<select data-direction><option value="both">Both</option>
      <option value="incoming">Incoming / used by</option><option value="outgoing">Outgoing / uses</option></select></label>
      <label>Depth<select data-extent><option value="direct">Direct links</option><option value="full">Full chain</option></select></label></div>
      <small class="ifs-context-count" role="status"></small></div>`,
    bind(element) {
      const side = element.querySelector('[data-direction]'), walk = element.querySelector('[data-extent]');
      const status = element.querySelector('[role=status]');
      side.value = direction; walk.value = extent;
      const announce = () => {
        const context = graphContext(target, map.state.view?.edges ?? []);
        status.textContent = map.plural(context.nodes.size - 1, 'related item') + ' · ' + map.plural(context.edges.size, 'link');
      };
      const change = () => {
        direction = side.value; extent = walk.value;
        updateAddress({ highlightDirection: direction === 'both' ? '' : direction, highlight: extent === 'full' ? 'full' : '' });
        map.refreshSelection();
        announce();
      };
      side.addEventListener('change', change);
      walk.addEventListener('change', change);
      announce();
    } };
  });
})();
