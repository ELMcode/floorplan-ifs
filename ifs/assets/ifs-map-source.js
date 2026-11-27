(() => {
  'use strict';

  // Keep the parent selection, filters and page on the link itself. A copied
  // map link can therefore restore its parent in another tab.
  function mapUrl(scope, params = {}, selection = {}) {
    const address = new URL('/map', location.origin);
    address.search = new URLSearchParams({ ...params, release: scope.release, generation: scope.generation });
    address.hash = new URLSearchParams(selection).toString();
    return address;
  }

  function parent(scope) {
    const raw = new URL(location.href).searchParams.get('parentMap');
    if (!raw || raw.length > 4096 || !raw.startsWith('/map?')) return null;
    const url = new URL(raw, location.origin);
    if (url.origin !== location.origin || url.pathname !== '/map' || url.searchParams.has('export') ||
        url.searchParams.get('release') !== String(scope.release) || url.searchParams.get('generation') !== String(scope.generation)) return null;
    return url;
  }

  function child(scope, params, selection) {
    const current = new URL(location.href);
    current.searchParams.set('release', scope.release);
    current.searchParams.set('generation', scope.generation);
    if ((current.pathname + current.search + current.hash).length > 4096) current.searchParams.delete('parentMap');
    const url = mapUrl(scope, params, selection);
    url.searchParams.set('parentMap', current.pathname + current.search + current.hash);
    return url.pathname + url.search + url.hash;
  }

  function parentLabel(url) {
    if (url.searchParams.get('level') === 'objects') return 'Back to object map';
    if (url.searchParams.get('level') === 'files') return 'Back to file map';
    if (url.searchParams.has('id') || url.searchParams.has('ref')) return 'Back to impact map';
    return 'Back to component map';
  }

  async function source(scope, id, line) {
    const params = new URLSearchParams({ release: scope.release, generation: scope.generation, id, line });
    const response = await fetch('/api/source?' + params, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unable to read the indexed source.');
    return data;
  }

  function editorUrl(data) {
    try {
      const url = new URL(data.editor);
      if (url.protocol === 'vscode:' && url.host === 'file' && !url.username && !url.password &&
          !url.search && !url.hash && url.pathname.endsWith(':' + data.line)) return url.href;
    } catch { /* Only the verified local source response may supply an editor link. */ }
    throw new Error('The source has no valid VS Code link.');
  }

  function preview(scope, id, firstLine) {
    const dialog = document.createElement('dialog');
    dialog.className = 'ifs-source-dialog';
    dialog.setAttribute('aria-label', 'Source preview');
    dialog.innerHTML = '<div class="ifs-source-heading"><div><h2>Source preview</h2><p data-path></p></div>' +
      '<button class="btn soft" data-close autofocus>Close</button></div><p data-status role="status">Reading indexed source…</p>' +
      '<pre data-code tabindex="0" aria-label="Numbered source lines"></pre>' +
      '<form><label>Line <input type="number" min="1" required></label><button class="btn soft" type="submit">Go to line</button>' +
      '<button class="btn soft" type="button" data-editor>Open in VS Code</button></form>';
    const path = dialog.querySelector('[data-path]'), code = dialog.querySelector('[data-code]');
    const status = dialog.querySelector('[data-status]'), input = dialog.querySelector('input');
    const form = dialog.querySelector('form'), editor = dialog.querySelector('[data-editor]');
    let serial = 0;
    async function read(line) {
      const request = ++serial;
      code.replaceChildren();
      path.textContent = '';
      form.hidden = true;
      status.textContent = 'Reading indexed source…';
      try {
        const data = await source(scope, id, line);
        if (!dialog.open || request !== serial) return;
        path.textContent = data.path;
        status.textContent = 'Lines ' + data.start + '–' + (data.start + data.lines.length - 1) + ' of ' + data.totalLines;
        dialog.style.setProperty('--ifs-source-digits', Math.max(4, String(data.totalLines).length) + 'ch');
        for (const [index, value] of data.lines.entries()) {
          const row = document.createElement('span'), number = document.createElement('span'), text = document.createElement('span');
          number.className = 'ifs-line-number';
          number.textContent = String(data.start + index);
          text.textContent = value;
          row.append(number, text);
          if (data.start + index === data.line) row.setAttribute('aria-current', 'location');
          code.append(row);
        }
        input.value = data.line;
        input.max = data.totalLines;
        form.hidden = false;
        editor.onclick = () => openEditor(scope, id, data.line, status, () => dialog.open && serial === request);
        code.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
      } catch (error) { if (dialog.open && request === serial) status.textContent = error.message; }
    }
    form.onsubmit = event => { event.preventDefault(); read(input.valueAsNumber); };
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    dialog.onkeydown = event => event.stopPropagation();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    read(firstLine);
  }

  async function openEditor(scope, id, line, status, current) {
    status.textContent = 'Checking indexed source…';
    try {
      const data = await source(scope, id, line);
      if (!current()) return;
      location.assign(editorUrl(data));
      status.textContent = 'Requested VS Code at line ' + data.line + '.';
    } catch (error) { if (current()) status.textContent = error.message; }
  }

  function bindSource(container, scope, id, line = 1) {
    const show = container.querySelector('[data-ifs-source]'), editor = container.querySelector('[data-ifs-editor]');
    const status = container.querySelector('[data-ifs-source-status]');
    status.textContent = '';
    show.onclick = () => preview(scope, id, line);
    const open = () => openEditor(scope, id, line, status, () => editor.isConnected && editor.onclick === open && !editor.closest('[hidden]'));
    editor.onclick = open;
  }

  // Keep the investigation and its conversation open beneath the numbered source.
  if (typeof document !== 'undefined') document.addEventListener('ifs-investigation-source', event => {
    const { release, generation, id, line } = event.detail;
    event.preventDefault();
    preview({ release, generation }, id, line);
  });

  window.ifsMapNavigation = { mapUrl, parent, parentLabel, child, bindSource, preview };
})();
