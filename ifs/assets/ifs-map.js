(() => {
  const map = window.Floorplan;
  const cfg = map.graph.ifs;
  const nav = window.ifsMapNavigation;
  const source = typeof location === 'undefined' ? null : new URLSearchParams(location.search);
  const review = source?.get('findingType');
  const fromFinding = ['diagnostic', 'upgrade', 'forecast'].includes(review) &&
    /^\d+$/.test(source.get('finding') ?? '') && /^\d+$/.test(source.get('reviewRelease') ?? '') &&
    /^\d+$/.test(source.get('id') ?? '');
  const parentMap = nav?.parent(cfg) || (cfg.fileScope ? nav.mapUrl(cfg, {}, { s: 'n:component-' + cfg.fileScope.component }) :
    cfg.focus ? nav.mapUrl(cfg, { level: 'files', mode: 'continuous', component: cfg.focus.component }, { file: cfg.focus.id }) : null);
  const backLabel = fromFinding ? 'Back to finding' : parentMap ? nav.parentLabel(parentMap) : 'IFS workbench';
  const back = map.addHeaderButton({ label: backLabel, icon: fromFinding || parentMap ? 'left' : 'home',
    title: fromFinding ? 'Return to this finding and its source evidence' : backLabel, onClick() {
      if (!fromFinding && parentMap) { location.assign(parentMap); return; }
      if (!fromFinding) { location.assign(cfg.home); return; }
      const params = new URLSearchParams({ release: source.get('reviewRelease'), generation: cfg.generation,
        view: { diagnostic: 'issues', upgrade: 'changes', forecast: 'replay' }[review], findingType: review, finding: source.get('finding') });
      if (review === 'diagnostic') params.set('id', source.get('id'));
      location.assign('/?' + params);
    } });
  if (back) {
    const style = document.createElement('style');
    style.textContent = `
      header .hr { max-width:100% }
      @media (min-width:1000px) {
        header { display:flex; flex-wrap:wrap; height:auto; min-height:64px; padding-block:6px; gap:4px 12px }
        header .hl { flex:1 1 160px; overflow:hidden }
        header .brand { flex:none }
        header .hc { flex:1 1 190px; min-width:60px; max-width:460px }
        header #search-btn { width:100%; min-width:0 }
        header #search-btn .st { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
        header .hr { flex:0 1 auto; flex-wrap:wrap; margin-left:auto }
      }`;
    document.head.append(style);
  }
  if (cfg.fileScope) {
    const scope = cfg.fileScope;
    const current = new URL(location.href);
    map.addHeaderButton({ label: 'Continuous canvas', icon: 'feature', title: 'Explore every matching file and direct external neighbor', onClick() {
      const url = new URL(location.href);
      url.searchParams.set('mode', 'continuous');
      url.searchParams.delete('page');
      const file = cfg.filesByNode[map.state.selected];
      url.hash = file === undefined ? '' : 'file=' + file;
      location.assign(url);
    } });
    const visit = (url, page) => {
      url.searchParams.set('page', String(page));
      url.hash = '';
      location.assign(url);
    };
    map.addHeaderButton({ label: 'File filters', icon: 'search', onClick() {
      const panel = map.modal({ title: scope.component + ' file map', html: '<form class="ifs-map-filters"></form>',
        actions: [{ label: 'Apply filters', primary: true, onClick: () => form.requestSubmit() }] });
      const form = panel.el.querySelector('form');
      const field = (title, control) => {
        const label = document.createElement('label');
        label.append(title, control);
        form.append(label);
        return control;
      };
      const query = field('File name or path', document.createElement('input'));
      query.type = 'search';
      query.value = current.searchParams.get('q') || '';
      const select = (title, key, choices, multi = false) => {
        const el = field(title, document.createElement('select'));
        el.multiple = multi;
        if (multi) el.size = Math.min(6, Math.max(2, choices.length));
        const values = (current.searchParams.get(key) || '').split(',');
        for (const [value, label] of choices) el.add(new Option(label, value, false, values.includes(value)));
        return el;
      };
      const layer = select('Source scope', 'layer', [['', 'All code'], ['touched', 'Touched by Cust'], ['Cust', 'Cust only'], ['Core', 'Core only']]);
      const any = values => [['', 'All'], ...values.map(value => [value, value])];
      const kinds = select('File types', 'kinds', any(scope.kinds), true);
      const relations = select('Relationships on this page', 'relations', any(scope.relationKinds), true);
      const neighbors = field('Include direct external neighbors', document.createElement('input'));
      neighbors.type = 'checkbox';
      neighbors.checked = current.searchParams.get('neighbors') !== '0';
      form.onsubmit = event => {
        event.preventDefault();
        const url = new URL(current);
        const values = el => [...el.selectedOptions].map(option => option.value).filter(Boolean).join(',');
        for (const [key, value] of Object.entries({ q: query.value.trim(), layer: layer.value, kinds: values(kinds),
          relations: values(relations), neighbors: neighbors.checked ? '' : '0' })) {
          if (value) url.searchParams.set(key, value);
          else url.searchParams.delete(key);
        }
        visit(url, 0);
      };
      query.focus();
    } });
    const css = document.createElement('style');
    css.textContent = '.ifs-map-filters{display:grid;gap:12px}.ifs-map-filters label{display:grid;gap:4px}.ifs-map-filters :is(input,select){font:inherit;color:var(--text);background:var(--surface);padding:6px;border:1px solid var(--hair-2);border-radius:5px}.ifs-map-filters label:last-child{display:flex;align-items:center;gap:8px}';
    document.head.append(css);
    if (scope.page > 0) map.addHeaderButton({ label: 'Previous files', icon: 'left', onClick: () => visit(new URL(current), scope.page - 1) });
    if (scope.page < scope.lastPage) map.addHeaderButton({ label: 'Next files', icon: 'right', onClick: () => visit(new URL(current), scope.page + 1) });
  }
  map.addHeaderButton({ label: 'Export', svg: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>', title: 'Download an offline copy of this graph', onClick() {
    const local = new URL(location.href); local.searchParams.set('export', '1'); local.hash = '';
    local.searchParams.delete('parentMap');
    location.assign(local);
  } });
  function drill(target) {
    if (!cfg.items[target]) return null;
    const file = cfg.filesByNode[target];
    if (file === undefined && target.startsWith('n:component-')) return { label: 'Open file map',
      href: nav.child(cfg, { component: target.slice('n:component-'.length), level: 'files' }) };
    if (file !== undefined && (target.startsWith('n:object-') || file !== cfg.focus?.id)) return { label: 'Open file impact map',
      href: nav.child(cfg, { id: file, direction: 'both' }, { s: 'n:artifact-' + file }) };
    return null;
  }
  map.setItemOpener?.(target => {
    const next = drill(target);
    if (next) { location.assign(next.href); return true; }
    const file = cfg.filesByNode[target];
    if (file === undefined) return false;
    nav.preview(cfg, file, cfg.linesByNode[target] || 1);
    return true;
  });
  map.addPanelSection('item', target => {
    const item = cfg.items[target];
    if (!item) return null;
    const file = cfg.filesByNode[target];
    const next = drill(target);
    return { top: true, html: '<div class="sec ifs-map-inspector-actions"><div class="ifs-map-actions">' +
      (next ? '<a class="btn primary" data-ifs-drill></a>' : '') +
      (file !== undefined ? '<button class="btn ' + (next ? 'soft' : 'primary') + '" data-ifs-source>View source</button>' +
        '<button class="btn soft" data-ifs-editor>Open in VS Code</button><button class="btn soft" data-ifs-walk>Follow file links</button>' : '') +
      '<button class="btn soft" data-ifs-detail>Open in IFS Workbench</button></div><p role="status" data-ifs-source-status></p></div>',
      bind(el) {
        if (next) {
          const link = el.querySelector('[data-ifs-drill]');
          link.href = next.href;
          link.textContent = next.label;
          // Highlight controls can update the address without rebuilding the inspector.
          link.onclick = () => { link.href = drill(target).href; };
        }
        el.querySelector('[data-ifs-detail]').onclick = () => location.assign(item);
        if (file !== undefined) {
          nav.bindSource(el, cfg, file, cfg.linesByNode[target] || 1);
          el.querySelector('[data-ifs-walk]').onclick = () => window.ifsFileWalk(file, map.query.brief(target)?.name);
        }
      } };
  });
  let provider = cfg.aiProvider, revision = cfg.aiRevision;
  const hasSourceNodes = Object.keys(cfg.filesByNode).length > 0;
  function askScope(target) {
    const id = cfg.filesByNode[target];
    if (id === undefined) return {};
    if (target.startsWith('n:object-') && cfg.items[target]) {
      const params = new URL(cfg.items[target], location.origin).searchParams;
      const ref = params.get('object');
      if (ref && !ref.endsWith('/')) return { id, ref, execution: params.get('execution') || 'source' };
    }
    return { id };
  }
  let reloadLink, renderDisclosure;
  function matches(current, destination, version) {
    return current.aiRevision === version && ['kind', 'baseUrl', 'port', 'model'].every(key =>
      destination?.[key] === current.aiProvider?.[key]);
  }
  async function readSession(signal) {
    const response = await fetch('/api/state', { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('The workbench session is unavailable. Reopen this map.');
    const current = await response.json();
    if (current.generation !== cfg.generation) {
      if (reloadLink) reloadLink.hidden = false;
      throw new Error('The release index changed. Reopen this map from the Workbench.');
    }
    if (Number.isInteger(current.aiRevision) && current.aiRevision >= revision && !matches(current, provider, revision)) {
      revision = current.aiRevision;
      provider = current.aiProvider;
      renderDisclosure?.();
      registerProvider();
    }
    return current;
  }
  if (typeof document !== 'undefined') {
    const form = document.getElementById('ask-form');
    const note = document.createElement('div');
    note.className = 'ifs-ask-destination glass'; note.id = 'ifs-ask-destination';
    const settings = document.createElement('a');
    const params = new URLSearchParams({ view: 'assistant', settings: 'provider', release: cfg.release, generation: cfg.generation });
    function settingsUrl() {
      const scope = askScope(map.state.selected);
      return '/?' + new URLSearchParams({ ...Object.fromEntries(params),
        ...(cfg.focus && { id: cfg.focus.id }), ...scope });
    }
    settings.href = settingsUrl(); settings.onclick = () => { settings.href = settingsUrl(); };
    reloadLink = document.createElement('a');
    reloadLink.href = cfg.home; reloadLink.textContent = 'Reopen Workbench'; reloadLink.hidden = true;
    const disclosure = document.createElement('span');
    disclosure.setAttribute('aria-live', 'polite');
    renderDisclosure = () => {
      settings.textContent = provider ? 'Provider settings' : 'Choose AI provider';
      const scope = hasSourceNodes ? provider ? aiDisclosure(provider) : 'Using the local graph.' :
        'Questions on this component map use the local graph. Open a source node on a file or object map for a model answer.';
      disclosure.textContent = 'Map Ask shares the Workbench provider. ' + scope;
    };
    renderDisclosure();
    note.append(disclosure, ' ', settings, ' ', reloadLink);
    form.before(note);
    document.getElementById('ask-input').setAttribute('aria-describedby', note.id);
    const refresh = () => { readSession().catch(() => {}); };
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    if (typeof BroadcastChannel === 'function') {
      const changes = new BroadcastChannel('ifs-ai-provider');
      changes.onmessage = refresh;
    }
  }
  function registerProvider() {
    map.setAskProvider(provider && hasSourceNodes ? aiProviderNames[provider.kind] : 'IFS index', ask);
  }
  async function ask({ question, context, mode, progress, signal }) {
    const destination = provider, version = revision;
    function restoreDraft() {
      if (typeof document === 'undefined') return;
      const input = document.getElementById('ask-input');
      if (!input.value) input.value = question;
      for (const id of context) map.addAskContext(id);
    }
    const index = map.query;
    const selected = typeof map.state.selected === 'string' ? [map.state.selected] : [];
    if (mode === 'flow') {
      const names = /(?:\bfrom\s+(.+?)\s+to\s+(.+)|\bde\s+(.+?)\s+à\s+(.+))$/i.exec(question.trim());
      const source = names ? index.find(names[1] ?? names[3])[0] : index.find(question)[0];
      const target = names ? index.find((names[2] ?? names[4]).replace(/[?!]$/, ''))[0] : null;
      if (!source || (names && !target)) return { steps: [] };
      if (target) {
        const path = index.path(source.id, target.id);
        return { title: source.name + ' → ' + target.name, description: 'Resolved dependency path',
          steps: path.found ? [{ id: source.id, note: 'Start here.' }, ...path.hops.map(hop => ({ id: hop.to.id, note: hop.via }))] : [] };
      }
      const steps = [{ id: source.id, note: 'Start here.' }];
      for (const step of steps) {
        if (steps.length >= 6) break;
        const next = (index.show(step.id).dependsOn ?? []).find(item => !steps.some(s => s.id === item.id));
        if (next) steps.push({ id: next.id, note: next.via });
      }
      return { title: source.name + ' dependencies', steps };
    }
    const items = [...new Set([...selected, ...context, ...index.find(question).map(i => i.id)])].filter(index.exists).slice(0, 12);
    if (!items.length && cfg.focus) {
      const focus = Object.keys(cfg.filesByNode).find(key => cfg.filesByNode[key] === cfg.focus.id);
      if (focus) items.push(focus);
    }
    const target = items.find(id => cfg.filesByNode[id] !== undefined);
    let current;
    if (target !== undefined) {
      progress('Reading local index evidence');
      current = await readSession(signal);
      if (!Number.isInteger(version) || revision !== version || !matches(current, destination, version)) {
        restoreDraft();
        throw new Error('The session provider changed. Review the destination above and select Ask again.');
      }
    }
    if (destination && target !== undefined) {
      const options = new URLSearchParams({ ...askScope(target), release: cfg.release, generation: cfg.generation });
      const response = await fetch('/api/ask?' + options, { method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'x-ifs-token': current.token },
        body: JSON.stringify({ question: question.slice(0, 1200), providerRevision: version }) });
      const model = await response.json();
      if (!response.ok) {
        if (response.status === 409) { restoreDraft(); await readSession(signal); }
        throw new Error(model.error ?? 'The selected provider is unavailable.');
      }
      const refs = new Set(model.citations.cited);
      const fallback = model.responseKind === 'index-fallback';
      const evidence = model.evidence.filter(e => fallback || refs.has(e.ref)).map(e =>
        '- [' + e.ref + '] ' + e.layer + ' · ' + e.file + ' · L' + e.line + ' · ' + e.text);
      const heading = fallback ? 'Facts supplied for this question' : 'Cited evidence';
      const sections = [model.answer, model.citations.note, evidence.length ? heading + '\n' + evidence.join('\n') : ''];
      return { title: fallback ? 'Indexed evidence' : aiProviderNames[destination.kind] + ' answer', answer: sections.filter(Boolean).join('\n\n'),
        items: items.map(id => ({ id, note: index.brief(id).description })) };
    }
    const evidence = [];
    for (const id of items.slice(0, 5)) {
      const info = index.show(id);
      const incoming = info.usedBy ?? [];
      const outgoing = info.dependsOn ?? [];
      evidence.push('- ' + info.name + ' · ' + info.description);
      if (incoming.length) evidence.push('  Used by ' + incoming.map(x => x.name).slice(0, 4).join(', '));
      if (outgoing.length) evidence.push('  Uses ' + outgoing.map(x => x.name).slice(0, 4).join(', '));
    }
    return { title: 'Indexed evidence', answer: evidence.length ? evidence.join('\n') :
      'Select a card or ask using a component, artifact or declaration name from this view.',
    items: items.map(id => ({ id, note: index.brief(id).description })) };
  }
  registerProvider();
  map.refreshPanel();
})();
