(() => {
  const map = window.Floorplan;
  const cfg = map.graph.ifs, level = map.graph.meta.ifsMapLevel;
  const objectIds = new Map();
  if (level === 'objects') for (const [id, url] of Object.entries(cfg.items)) {
    objectIds.set(new URL(url, location.href).searchParams.get('object'), id);
  }

  function browse(id, direction) {
    const name = map.info(id).name;
    if (level === 'files') { window.ifsFileWalk(cfg.filesByNode[id], name, direction); return; }
    const components = level === 'components';
    const itemUrl = new URL(cfg.items[id], location.href);
    const query = new URLSearchParams({ release: cfg.release, generation: cfg.generation, direction, limit: 20 });
    if (components) query.set('component', name);
    else {
      query.set('ref', itemUrl.searchParams.get('object'));
      query.set('execution', itemUrl.searchParams.get('execution') || 'source');
    }
    const title = (direction === 'incoming' ? 'Used by' : 'Depends on') + ' · ' + name;
    const dialog = map.modal({ title, html: '<p role="status" class="pd"></p><div class="list relation-index-list"></div>' +
      '<div class="actions"><button type="button" class="btn soft" data-prev hidden>Previous</button>' +
      '<button type="button" class="btn soft" data-next hidden>Next</button></div>' });
    const status = dialog.el.querySelector('[role="status"]'), rows = dialog.el.querySelector('.list');
    const prev = dialog.el.querySelector('[data-prev]'), next = dialog.el.querySelector('[data-next]');
    let current = 0;
    function row(link) {
      const peer = components ? 'n:component-' + link.component : objectIds.get(link.other.ref);
      const here = peer && map.exists(peer);
      const target = document.createElement('a');
      target.className = 'row';
      const detail = document.createElement('span'), title = document.createElement('span'), note = document.createElement('span');
      detail.className = 'rt'; title.className = 'rn'; note.className = 'rd';
      title.textContent = components ? link.component : link.other.name;
      note.textContent = components ? Object.entries(link.relations).sort(([a], [b]) => a.localeCompare(b))
        .map(([kind, count]) => map.relationName(kind) + ' · ' + count.toLocaleString()).join(' / ') : [map.relationName(link.kind), link.other.layer, link.other.path].join(' · ');
      detail.append(title, note);
      target.append(detail);
      if (here) {
        target.href = '#s=' + encodeURIComponent(peer);
        target.onclick = event => { event.preventDefault(); dialog.close(); map.reveal(peer); };
      } else {
        const fields = components ? { component: link.component } : { ref: link.other.ref, execution: query.get('execution') };
        target.href = window.ifsMapNavigation.child(cfg, fields, { s: components ? 'n:component-' + link.component : 'n:object-0' });
        note.append(document.createTextNode(' · Open focused map'));
      }
      return target;
    }
    async function load(offset, focusRows = false) {
      const request = ++current;
      rows.replaceChildren();
      status.textContent = 'Reading the full release index…';
      prev.hidden = next.hidden = true;
      query.set('offset', offset);
      try {
        const api = components ? '/api/component-neighbors?' : '/api/object?';
        const response = await fetch(api + query);
        if (!response.ok) throw new Error(response.status === 409 ? 'The index changed. Reopen this map from the workbench.' : 'Could not load the indexed relationships.');
        const data = await response.json();
        if (!rows.isConnected || current !== request) return;
        const unit = components ? 'component' : 'object reference';
        status.textContent = data.total ? (data.offset + 1) + '–' + (data.offset + data.items.length) + ' of ' +
          map.plural(data.total, unit) + ' in the full release index' : 'No ' + unit + 's in this direction in the full release index.';
        rows.replaceChildren(...data.items.map(row));
        prev.hidden = data.offset === 0;
        next.hidden = data.offset + data.items.length >= data.total;
        prev.onclick = () => load(Math.max(0, data.offset - 20), true);
        next.onclick = () => load(data.offset + data.items.length, true);
        if (focusRows) rows.firstElementChild?.focus();
      } catch (error) {
        if (!rows.isConnected || current !== request) return;
        status.textContent = error.message;
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'btn soft'; retry.textContent = 'Retry';
        retry.onclick = () => load(offset, true);
        rows.replaceChildren(retry);
      }
    }
    load(0);
  }

  map.on('panel', () => {
    for (const button of document.querySelectorAll('#panel [data-index-direction]')) {
      button.onclick = () => browse(button.dataset.indexItem, button.dataset.indexDirection);
    }
  });
  map.refreshPanel();
})();
