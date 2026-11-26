(() => {
  const map = window.Floorplan;
  const cfg = map.graph.ifs;
  const css = document.createElement('style');
  css.textContent = `
    .ifs-walk { display:grid; gap:12px; min-width:0 }
    .ifs-walk [hidden] { display:none }
    .ifs-walk :is(input,select) { font:inherit; color:var(--text); background:var(--surface); border:1px solid var(--hair-2); border-radius:6px; padding:7px; min-width:0 }
    .ifs-walk-crumbs,.ifs-walk-nav,.ifs-walk-tools { display:flex; align-items:center; flex-wrap:wrap; gap:6px }
    .ifs-walk-tools input { flex:1; min-width:9em }
    .ifs-walk-rows { display:grid; max-height:35vh; overflow:auto; min-height:2em }
    .ifs-walk-rows button { font:inherit; text-align:left; padding:8px; color:var(--text); background:transparent; border:0; border-bottom:1px solid var(--hair-2); cursor:pointer }
    .ifs-walk-rows button:hover,.ifs-walk-rows button:focus-visible { background:var(--raise) }
    .ifs-walk-rows small { display:block; color:var(--text-2); overflow-wrap:anywhere }
    .ifs-walk-status { color:var(--text-2) }
  `;
  document.head.append(css);
  window.ifsFileWalk = (id, title, initialDirection = 'outgoing') => {
    if (!Number.isSafeInteger(id)) return;
    const element = (tag, text) => {
      const el = document.createElement(tag);
      if (text !== undefined) el.textContent = text;
      return el;
    };
    const button = (label, click) => {
      const b = element('button', label);
      b.type = 'button';
      b.className = 'btn soft';
      b.onclick = click;
      return b;
    };
    const panel = map.modal({ title: 'Follow file links', html: '<div class="ifs-walk"></div>' });
    const root = panel.el.querySelector('.ifs-walk');
    const crumbs = element('nav');
    crumbs.className = 'ifs-walk-crumbs';
    crumbs.setAttribute('aria-label', 'Selected path');
    const tools = element('div');
    tools.className = 'ifs-walk-tools';
    const direction = element('select');
    direction.setAttribute('aria-label', 'Link direction');
    direction.add(new Option('Uses', 'outgoing'));
    direction.add(new Option('Used by', 'incoming'));
    direction.value = initialDirection === 'incoming' ? 'incoming' : 'outgoing';
    const search = element('input');
    search.type = 'search';
    search.placeholder = 'Find a connected file…';
    search.setAttribute('aria-label', 'Find a connected file in the index');
    tools.append(direction, search);
    const status = element('div'), rows = element('div'), nav = element('div');
    status.setAttribute('role', 'status');
    status.className = 'ifs-walk-status';
    rows.className = 'ifs-walk-rows';
    nav.className = 'ifs-walk-nav';
    const path = [{ id, label: title || 'Selected file' }];
    const previous = button('Previous', () => load(Math.max(0, offset - size)));
    const next = button('Next', () => load(offset + size));
    const draw = button('Map this path', () => {
      location.assign(window.ifsMapNavigation.child(cfg, { id: path[0].id,
        trail: path.slice(1).map(step => step.hop).join(',') }, { s: 'n:artifact-' + path[0].id }));
    });
    const restart = button('Start here', () => { path.splice(0, path.length - 1); reset(); });
    nav.append(previous, next, draw, restart);
    root.append(crumbs, tools, status, rows, nav);
    let offset = 0, size = 20, request = 0, timer;
    function reset() {
      clearTimeout(timer);
      crumbs.replaceChildren();
      path.forEach((step, i) => {
        if (i) crumbs.append(element('span', step.hop[0] === 'i' ? '←' : '→'));
        const item = button(step.label, () => { path.splice(i + 1); reset(); });
        if (i === path.length - 1) { item.disabled = true; item.setAttribute('aria-current', 'step'); }
        crumbs.append(item);
      });
      draw.hidden = restart.hidden = path.length < 2;
      search.value = '';
      load(0);
    }
    async function load(start) {
      const active = ++request;
      offset = start;
      status.textContent = 'Reading links from the full release index…';
      rows.replaceChildren();
      previous.hidden = next.hidden = true;
      const params = new URLSearchParams({ release: cfg.release, generation: cfg.generation, id: path.at(-1).id,
        direction: direction.value, q: search.value, offset });
      try {
        const response = await fetch('/api/file-neighbors?' + params);
        if (!response.ok) throw new Error(response.status === 409 ? 'The index changed. Reopen this map from the workbench.' : 'Could not load indexed links.');
        const data = await response.json();
        if (active !== request || !root.isConnected) return;
        size = data.pageSize;
        status.textContent = data.total ? (offset + 1) + '–' + (offset + data.items.length) + ' of ' + data.total + ' connected files in the full index' :
          'No matching file links in this direction.';
        if (path.length >= 33) status.textContent += ' · Choose Start here to continue beyond 32 steps.';
        for (const peer of data.items) {
          const label = peer.path.split('/').pop();
          const visited = path.findIndex(step => step.id === peer.id);
          const go = button(label, () => {
            if (visited >= 0) path.splice(visited + 1);
            else path.push({ id: peer.id, label, hop: (direction.value === 'incoming' ? 'i' : 'o') + peer.id });
            reset();
            search.focus();
          });
          go.disabled = visited < 0 && path.length >= 33;
          go.append(element('small', [peer.layer, peer.path, peer.relations.join(', '), peer.count + (peer.count === 1 ? ' occurrence' : ' occurrences'),
            ...(visited >= 0 ? ['return to earlier step'] : [])].join(' · ')));
          rows.append(go);
        }
        previous.hidden = !offset;
        next.hidden = offset + data.items.length >= data.total;
      } catch (error) {
        if (active === request && root.isConnected) {
          status.textContent = error.message;
          rows.replaceChildren(button('Retry', () => load(offset)));
        }
      }
    }
    direction.onchange = () => load(0);
    search.oninput = () => { clearTimeout(timer); request++; rows.replaceChildren(); timer = setTimeout(() => load(0), 150); };
    reset();
    search.focus();
  };
})();
