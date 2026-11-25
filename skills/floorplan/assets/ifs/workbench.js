'use strict';

const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat();
const fmt = value => number.format(value);
const initial = new URLSearchParams(location.search);
const state = { release: -1, generation: 0, view: 'explore', offset: 0, focus: null, info: null,
  traceFrom: null, traceTo: null, offsets: {}, resultRequest: 0, detailRequest: 0, sourceRequest: 0 };
const labels = { AMBIGUOUS: 'Ambiguous reference', UNRESOLVED: 'Unresolved reference', INCLUDE_CYCLE: 'Fragment include cycle',
  LAYER_MISMATCH: 'Layer mismatch', OVERRIDE_BASE_MISSING: 'Previous base member missing',
  OVERRIDE_SIGNATURE_CHANGED: 'Override signature changed', OVERTAKEN_BODY_CHANGED: 'Overtaken body changed',
  ATTRIBUTE_COLLISION: 'Attribute collision', DEPENDENCY_LOST: 'Dependency lost' };
const relations = ['', 'include', 'projection', 'binding', 'entity', 'enumeration', 'implementation', 'implements-model',
  'action-implementation', 'action', 'call', 'read', 'write', 'layers', 'component', 'client', 'rest-test'];

function el(name, value, className) {
  const node = document.createElement(name);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function button(text, click, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function anchor(text, href, className = 'button') {
  const node = el('a', text, className);
  node.href = href;
  return node;
}

function option(value, title = value) {
  const item = el('option', title);
  item.value = value;
  return item;
}

function choose(title, options, initialValue) {
  const label = el('label', title);
  const input = el('select');
  input.append(...options.map(([value, title]) => option(value, title)));
  input.value = initialValue;
  label.append(input);
  return { label, input };
}

function url(route, options = {}, release = state.release) {
  const query = new URLSearchParams({ release, generation: state.generation });
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, value);
  }
  return route + '?' + query;
}

async function request(address, options) {
  const response = await fetch(address, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The local request failed.');
  return data;
}

function fillTable(columns, rows) {
  const container = el('div', undefined, 'table-scroll');
  const table = el('table'), head = el('thead'), header = el('tr'), body = el('tbody');
  for (const col of columns) {
    const cell = el('th', col);
    cell.scope = 'col';
    header.append(cell);
  }
  for (const row of rows) {
    const tr = el('tr');
    if (row.active) tr.dataset.active = 'true';
    for (const item of row.cells) {
      const cell = el('td');
      if (typeof item === 'string') cell.textContent = item;
      else cell.append(item);
      tr.append(cell);
    }
    if (row.id !== undefined) tr.dataset.artifact = row.id;
    body.append(tr);
  }
  head.append(header);
  table.append(head, body);
  container.append(table);
  return container;
}

function artifactName(file, line) {
  const label = file.path.split('/').at(-1);
  const box = el('div');
  box.append(button(label, () => selectArtifact(file.id, state.release, line), 'link'),
    el('small', file.path + (file.match ? ' · ' + file.match.name + ' L' + file.match.line : '')));
  return box;
}

function statusLayer(layer) {
  return el('span', layer, 'layer ' + layer.toLowerCase());
}

async function renderResults() {
  if (state.release < 0) return;
  const current = ++state.resultRequest;
  const root = $('results');
  root.setAttribute('aria-busy', 'true');
  try {
    if (state.view === 'trace') {
      await renderTrace(current);
      return;
    }
    const filters = { q: $('search').value, offset: state.offset, limit: 35, layer: $('layer').value };
    let route, columns, row;
    if (state.view === 'explore') {
      route = '/api/search';
      Object.assign(filters, { component: $('component').value, kind: $('kind').value, symbols: $('symbols').checked ? '1' : undefined });
      columns = ['Artifact', 'Component', 'Layer', 'Type'];
      row = item => ({ id: item.id, active: state.focus?.id === item.id && state.focus?.release === state.release,
        cells: [artifactName(item, item.match?.line), item.component, statusLayer(item.layer), item.kind] });
    } else if (state.view === 'issues') {
      route = '/api/issues';
      filters.layer ||= 'all';
      filters.component = $('component').value;
      filters.code = $('status-filter').value;
      columns = ['Finding', 'Artifact', 'Layer', 'Evidence'];
      row = item => ({ cells: [labels[item.code] ?? item.code, button(item.file, () => selectArtifact(item.id), 'link'),
        statusLayer(item.layer), button(item.name + ' · L' + item.line, () => showSource(item.id, item.line), 'link')] });
    } else {
      route = '/api/changes';
      filters.view = $('compare').value;
      filters.status = $('status-filter').value;
      if (filters.view === 'risks') {
        columns = ['Risk', 'Cust artifact', 'Evidence'];
        row = item => {
          const risk = el('div', labels[item.code] ?? item.code);
          risk.append(el('small', item.reason));
          const actions = el('div', undefined, 'row-actions');
          actions.append(button('Cust · L' + item.line, () => showSource(item.id, item.line, 1), 'link'));
          if (item.before !== null) actions.append(button('Before', () => selectArtifact(item.before, 0), 'link'));
          if (item.after !== null) actions.append(button('After', () => selectArtifact(item.after, 1), 'link'));
          if (item.before !== null || item.after !== null) actions.append(button('Diff', () => showDiff(item), 'link'));
          return { cells: [risk, button(item.file + ' · ' + item.member, () => selectArtifact(item.id, 1), 'link'), actions] };
        };
      } else {
        columns = ['Change', 'Artifact', 'Layer', 'Versions'];
        row = item => {
          const name = el('div', item.name + '.' + item.kind);
          name.append(el('small', item.component));
          const actions = el('div', undefined, 'row-actions');
          if (item.before !== null) actions.append(button('Before', () => selectArtifact(item.before, 0), 'link'));
          if (item.after !== null) actions.append(button('After', () => selectArtifact(item.after, 1), 'link'));
          actions.append(button('Diff', () => showDiff(item), 'link'));
          return { cells: [item.status, name, statusLayer(item.layer), actions] };
        };
      }
    }
    const data = await request(url(route, filters));
    if (current !== state.resultRequest) return;
    const output = [];
    if (route === '/api/changes') output.push(el('p', data.before + ' → ' + data.after + ' · ' + fmt(data.changeCount) +
      ' file changes · ' + fmt(data.riskCount) + ' upgrade risks', 'pagination'));
    if (!data.total) output.push(el('p', 'No results match these filters.', 'empty'));
    else {
      output.push(fillTable(columns, data.items.map(row)));
      const controls = el('div', undefined, 'row-actions');
      const nav = el('div', undefined, 'pagination');
      const previous = button('Previous', () => { state.offset -= filters.limit; renderResults(); });
      const next = button('Next', () => { state.offset += filters.limit; renderResults(); });
      previous.disabled = !data.offset;
      next.disabled = data.offset + data.items.length >= data.total;
      controls.append(previous, next);
      nav.append(el('span', fmt(data.offset + 1) + '–' + fmt(data.offset + data.items.length) + ' of ' + fmt(data.total)), controls);
      output.push(nav);
    }
    root.replaceChildren(...output);
  } catch (error) {
    if (current === state.resultRequest) root.replaceChildren(el('p', error.message, 'empty'));
  } finally {
    if (current === state.resultRequest) root.removeAttribute('aria-busy');
  }
}

function setView(view) {
  state.view = view;
  state.offset = 0;
  for (const tab of $('views').querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));
  $('filters').hidden = view === 'trace';
  $('component-control').hidden = !['explore', 'issues'].includes(view);
  $('kind-control').hidden = view !== 'explore';
  $('symbols-control').hidden = view !== 'explore';
  $('compare-control').hidden = view !== 'changes';
  $('search').placeholder = view === 'issues' ? 'Search findings' : view === 'changes' ? 'Search changes' : 'Search artifacts';
  $('layer').value = view === 'issues' ? 'Cust' : '';
  updateStatuses();
  renderResults();
}

function updateStatuses() {
  const view = state.view;
  $('status-control').hidden = view !== 'changes' && view !== 'issues';
  const keys = Object.keys(labels);
  const items = view === 'issues' ? keys.slice(0, 4) : $('compare').value === 'risks' ? keys.slice(4) :
    ['added', 'removed', 'modified', 'moved'];
  $('status-filter').replaceChildren(option('', 'All results'), ...items.map(value => option(value, labels[value] ?? value)));
}

function closeDetail() {
  state.detailRequest++;
  state.focus = null;
  $('detail').hidden = true;
  for (const row of $('results').querySelectorAll('[data-active]')) delete row.dataset.active;
}

async function selectArtifact(id, release = state.release, line) {
  state.focus = { id, release };
  state.offsets = {};
  if (state.view === 'explore') for (const row of $('results').querySelectorAll('[data-artifact]')) {
    row.dataset.active = String(Number(row.dataset.artifact) === id && release === state.release);
  }
  await loadDetail();
  if (line !== undefined) showSource(id, line, release);
  else if (matchMedia('(max-width: 850px)').matches) $('detail').scrollIntoView({ block: 'nearest' });
}

function detailSection(title, key, data, row) {
  const section = el('section');
  section.append(el('h3', title + ' · ' + fmt(data.total)));
  if (!data.total) return section;
  const list = el('ul', undefined, 'detail-list');
  list.append(...data.items.map(row));
  const page = el('div', undefined, 'row-actions more');
  if (data.offset) page.append(button('Previous', () => { state.offsets[key] -= 10; loadDetail(key); }));
  if (data.offset + data.items.length < data.total) page.append(button('Next', () => {
    state.offsets[key] = data.offset + data.items.length;
    loadDetail(key);
  }));
  section.id = key;
  section.append(list, page);
  return section;
}

function detailRow(title, caption, action) {
  const row = el('li'), a = el('div');
  a.append(title, el('small', caption));
  row.append(a, action);
  return row;
}

async function loadDetail(sectionId) {
  const { id, release } = state.focus;
  const current = ++state.detailRequest;
  const root = $('detail');
  root.hidden = false;
  root.setAttribute('aria-busy', 'true');
  try {
    const data = await request(url('/api/artifact', { id, limit: 10, ...state.offsets }, release));
    if (current !== state.detailRequest) return;
    const { file } = data;
    const heading = el('div', undefined, 'detail-heading'), title = el('div');
    title.append(el('h2', file.name + '.' + file.kind),
      el('p', state.info.releases[release].label + ' · ' + file.component + ' · ' + file.layer + ' · ' + file.path));
    heading.append(title, button('Close', closeDetail));
    const actions = el('div', undefined, 'controls');
    actions.append(button('Source', () => showSource(id, file.line, release)),
      button('Start path here', () => { setTrace('from', file, release); }),
      button('End path here', () => { setTrace('to', file, release); }));
    const graphControls = el('section', undefined, 'controls');
    const dir = choose('Direction', [['both', 'Both'], ['outgoing', 'Dependencies'], ['incoming', 'Dependents']], 'both');
    const depth = choose('Depth', ['1','2','3','4','5'].map(x => [x, x]), '2');
    const kind = choose('Link', relations.map(k => [k, k || 'All']), '');
    const graph = anchor('Open impact graph', '#', 'button primary');
    const graphUrl = () => { graph.href = url('/map', { id, direction: dir.input.value, depth: depth.input.value, kind: kind.input.value }, release); };
    [dir, depth, kind].forEach(x => x.input.addEventListener('change', graphUrl));
    graphUrl();
    graphControls.append(dir.label, depth.label, kind.label, graph);
    const related = (e, incoming) => detailRow(button(e.file.name + '.' + e.file.kind,
      () => selectArtifact(e.file.id, release), 'link'),
      e.kind + ' · ' + e.name + ' · ' + e.file.layer + (e.inferred ? ' · inferred' : ''),
      button('L' + e.line, () => showSource(incoming ? e.source : id, e.line, release), 'link'));
    const member = m => detailRow(el('span', m.name), m.kind + (m.annotation ? ' · @' + m.annotation : '') +
      (m.signature ? ' · ' + m.signature : ''), button('L' + m.line, () => showSource(id, m.line, release), 'link'));
    const issue = i => {
      const title = el('div', labels[i.code] ?? i.code);
      for (const candidate of i.candidates ?? []) {
        title.append(el('br'), button('Inspect candidate #' + candidate, () => selectArtifact(candidate, release), 'link'));
      }
      return detailRow(title, i.name, button('L' + i.line, () => showSource(id, i.line, release), 'link'));
    };
    root.replaceChildren(heading, actions, graphControls,
      ...(state.info.localAi ? [askPanel(id, release)] : []),
      detailSection('Dependencies', 'outOffset', data.outgoing, e => related(e, false)),
      detailSection('Dependents', 'inOffset', data.incoming, e => related(e, true)),
      detailSection('Declarations', 'memberOffset', data.members, member),
      detailSection('Findings', 'issueOffset', data.issues, issue));
    if (sectionId) $(sectionId)?.scrollIntoView({ block: 'nearest' });
    else root.scrollTop = 0;
  } catch (error) {
    if (current === state.detailRequest) root.replaceChildren(el('p', error.message, 'empty'), button('Close', closeDetail));
  } finally {
    if (current === state.detailRequest) root.removeAttribute('aria-busy');
  }
}

function askPanel(id, release) {
  const section = el('section', undefined, 'ask-panel');
  const label = el('label', 'Ask local AI');
  const input = el('textarea');
  input.placeholder = 'What does this artifact depend on?';
  input.maxLength = 1200;
  input.rows = 2;
  label.append(input);
  const output = el('div');
  output.setAttribute('role', 'status');
  const send = button('Ask', async () => {
    const question = input.value.trim();
    if (!question) { input.focus(); return; }
    send.disabled = true;
    output.replaceChildren(el('p', 'Waiting for the local model…'));
    try {
      const result = await request(url('/api/ask', { id }, release), { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-ifs-token': state.info.token }, body: JSON.stringify({ question }) });
      const evidence = el('details');
      const references = el('ul', undefined, 'detail-list');
      for (const ref of result.evidence) {
        references.append(detailRow(el('span', '[' + ref.ref + ']'), ref.text,
          button('L' + ref.line, () => showSource(ref.artifact, ref.line, release), 'link')));
      }
      evidence.append(el('summary', 'Index evidence'), references);
      output.replaceChildren(el('p', result.answer, 'model-answer'), evidence);
    } catch (error) { output.replaceChildren(el('p', error.message)); }
    finally { send.disabled = false; }
  });
  section.append(label, send, output);
  return section;
}

async function showSource(id, line, release = state.release) {
  const serial = ++state.sourceRequest;
  const dialog = $('source'), editor = $('editor'), list = $('source-lines');
  $('source-path').textContent = '';
  $('source-title').textContent = 'Source evidence';
  editor.hidden = true;
  list.replaceChildren(el('p', 'Loading source…', 'empty'));
  if (!dialog.open) dialog.showModal();
  try {
    const data = await request(url('/api/source', { id, line }, release));
    if (serial !== state.sourceRequest || !dialog.open) return;
    $('source-path').textContent = data.path + ' · L' + data.line;
    if (data.editor.startsWith('vscode://file/')) { editor.href = data.editor; editor.hidden = false; }
    list.replaceChildren(...data.lines.map((value, offset) => {
      const n = offset + data.start;
      const row = el('div', undefined, 'source-line' + (n === data.line ? ' active' : ''));
      row.append(el('span', n), el('code', value));
      return row;
    }));
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (serial === state.sourceRequest) list.replaceChildren(el('p', error.message, 'empty'));
  }
}

async function showDiff(item) {
  const serial = ++state.sourceRequest;
  const dialog = $('source'), list = $('source-lines');
  $('source-title').textContent = 'Source comparison';
  $('source-path').textContent = '';
  $('editor').hidden = true;
  list.replaceChildren(el('p', 'Loading comparison…', 'empty'));
  if (!dialog.open) dialog.showModal();
  try {
    const data = await request(url('/api/diff', { before: item.before, after: item.after,
      beforeLine: item.beforeLine, afterLine: item.afterLine }));
    if (serial !== state.sourceRequest || !dialog.open) return;
    $('source-path').textContent = (data.before ?? 'Added') + ' → ' + (data.after ?? 'Removed');
    if (!data.changed) { list.replaceChildren(el('p', 'The displayed text is identical.', 'empty')); return; }
    const rows = data.rows.map(item => {
      const row = el('div', undefined, 'source-line diff-' + item.kind);
      row.append(el('span', item.before ?? ' '), el('span', item.after ?? ' '),
        el('span', item.kind === 'add' ? '+' : item.kind === 'remove' ? '−' : ' '), el('code', item.text));
      return row;
    });
    if (data.clipped) rows.unshift(el('p', 'Showing a bounded window around the first change or selected declaration.', 'empty'));
    list.replaceChildren(...rows);
    list.querySelector('.diff-add, .diff-remove')?.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (serial === state.sourceRequest) list.replaceChildren(el('p', error.message, 'empty'));
  }
}

function setTrace(end, file, release) {
  const field = end === 'from' ? 'traceFrom' : 'traceTo';
  const other = end === 'from' ? 'traceTo' : 'traceFrom';
  state[field] = { id: file.id, name: file.name + '.' + file.kind, release };
  if (state[other]?.release !== release) state[other] = null;
  setView('trace');
}

function tracePicker(name, end, picked) {
  const label = el('label', name + ' ');
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Find an artifact';
  input.value = picked?.name ?? '';
  label.append(input);
  const results = el('div', undefined, 'row-actions');
  let timer, serial = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const current = ++serial;
    const text = input.value.trim();
    results.replaceChildren();
    if (text.length < 2) return;
    timer = setTimeout(async () => {
      try {
        const release = state.traceFrom?.release ?? state.traceTo?.release ?? state.release;
        const data = await request(url('/api/search', { q: text, limit: 7 }, release));
        if (current !== serial) return;
        results.replaceChildren(...data.items.map(f => button(f.name + '.' + f.kind + ' · ' + f.component + ' · ' + f.layer,
          () => setTrace(end, f, release))));
        if (!data.items.length) results.append(el('p', 'No matches.'));
      } catch (error) { if (current === serial) results.replaceChildren(el('p', error.message)); }
    }, 180);
  });
  return [label, results];
}

async function renderTrace(current) {
  const box = el('div', undefined, 'trace');
  const from = state.traceFrom, to = state.traceTo;
  box.append(el('h2', 'Find a dependency path'), el('p', 'Find the shortest directed path between two artifacts in a release.'),
    ...tracePicker('From', 'from', from), ...tracePicker('To', 'to', to));
  $('results').replaceChildren(box);
  if (!from || !to || from.release !== to.release) return;
  const loading = el('p', 'Searching the graph…');
  box.append(loading);
  const data = await request(url('/api/trace', { id: from.id, target: to.id }, from.release));
  if (current !== state.resultRequest) return;
  loading.remove();
  if (!data.nodes) { box.append(el('p', 'No resolved directed path connects these artifacts.')); return; }
  const steps = el('ol');
  for (const [i, id] of data.nodes.entries()) {
    const step = el('li');
    step.append(button(data.names[i], () => selectArtifact(id, from.release), 'link'));
    if (i < data.links.length) {
      const e = data.links[i];
      step.append(document.createTextNode(' · ' + e.kind + ' · ' + e.name + ' · '),
        button('L' + e.line, () => showSource(id, e.line, from.release), 'link'));
    }
    steps.append(step);
  }
  box.append(steps, anchor('Open path in Floorplan', url('/map', { id: from.id, target: to.id }, from.release), 'button primary'));
}

async function setRelease(release) {
  state.release = release;
  state.offset = 0;
  state.traceFrom = null;
  state.traceTo = null;
  closeDetail();
  const info = state.info.releases[release], stats = info.stats;
  $('release').value = release;
  $('summary').textContent = info.label + ' · Indexed in ' + (stats.ms.total / 1000).toFixed(1) + ' s' +
    (stats.reused ? ' · ' + fmt(stats.reused) + ' cached artifacts reused' : '');
  $('metrics').replaceChildren(...[['Components', stats.components], ['Artifacts', stats.files],
    ['Resolved links', stats.edges], ['Declarations', stats.members]].map(([key, value]) => {
    const item = el('div');
    item.append(el('dt', key), el('dd', fmt(value)));
    return item;
  }));
  $('metrics').hidden = false;
  $('warnings').hidden = !stats.skippedFiles && !stats.skippedLinks && !stats.cacheWriteFailed;
  if (!$('warnings').hidden) {
    const details = el('details');
    details.append(el('summary', fmt(stats.skippedFiles) + ' unread items · ' + fmt(stats.skippedLinks) + ' skipped links'));
    if (stats.cacheWriteFailed) details.append(el('p', 'The index is available. The optional cache could not be saved.'));
    const warnings = el('ul');
    warnings.append(...stats.warnings.map(w => el('li', w.layer + ' · ' + w.path + ' · ' + w.code)));
    details.append(warnings);
    $('warnings').replaceChildren(details);
  }
  $('kind').replaceChildren(option('', 'All types'), ...info.kinds.map(x => option(x)));
  const components = await request(url('/api/components'));
  if (release !== state.release) return;
  $('component').replaceChildren(option('', 'All components'),
    ...components.map(c => option(c.name, c.name + (c.cust ? ' · ' + fmt(c.cust) + ' Cust' : ''))));
  $('components-map').hidden = !components.length;
  updateMap();
  $('workspace').hidden = false;
  if (initial.has('component')) {
    $('component').value = initial.get('component');
    initial.delete('component');
    updateMap();
  }
  setView('explore');
  if (initial.has('id') && Number(initial.get('generation')) === state.generation) {
    const id = Number(initial.get('id'));
    if (Number.isSafeInteger(id) && id >= 0) selectArtifact(id);
  }
  initial.delete('id');
}

function updateMap() {
  $('components-map').href = url('/map', { component: $('component').value });
}

async function poll() {
  let delay = 1600;
  try {
    const data = await request('/api/state');
    state.info = data;
    $('refresh').disabled = Boolean(data.progress);
    if (data.progress) {
      const { phase, indexed, total, label } = data.progress;
      $('summary').textContent = phase === 'compare' ? 'Comparing the releases…' :
        (label ? label + ' · ' : '') + (phase === 'parse' ? 'Indexing ' + fmt(indexed) + ' / ' + fmt(total) + ' artifacts…' :
          { discover: 'Discovering source files…', resolve: 'Resolving dependencies…', cache: 'Loading the local cache…',
            'cache-write': 'Saving the local cache…' }[phase]);
      $('workspace').hidden = true;
      $('metrics').hidden = true;
      $('components-map').hidden = true;
      $('release').disabled = true;
      state.release = -1;
      delay = 700;
    } else if (data.error) {
      $('summary').textContent = 'Indexing failed (' + data.error + '). Verify the configured paths and retry.';
      delay = 3000;
    } else if (data.releases.length && (state.release < 0 || data.generation !== state.generation)) {
      state.generation = data.generation;
      $('release').replaceChildren(...data.releases.map((r, i) => option(i, r.label)));
      $('release').disabled = false;
      $('views').querySelector('[data-view="changes"]').hidden = !data.comparison;
      const requested = Number(initial.get('release'));
      const release = initial.has('release') && data.releases[requested] ? requested : data.releases.length - 1;
      initial.delete('release');
      await setRelease(release);
    }
  } catch (error) { $('summary').textContent = error.message; }
  setTimeout(poll, delay);
}

let debounce;
$('search').addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => { state.offset = 0; renderResults(); }, 180);
});
for (const input of ['component', 'kind', 'layer', 'symbols', 'compare', 'status-filter']) $(input).addEventListener('change', () => {
  state.offset = 0;
  if (input === 'component') updateMap();
  if (input === 'compare') updateStatuses();
  renderResults();
});
for (const tab of $('views').querySelectorAll('button')) tab.addEventListener('click', () => setView(tab.dataset.view));
$('release').addEventListener('change', () => setRelease(Number($('release').value)).catch(error => {
  $('summary').textContent = error.message;
}));
$('close-source').addEventListener('click', () => $('source').close());
$('refresh').addEventListener('click', async () => {
  $('refresh').disabled = true;
  try { await request('/api/refresh', { method: 'POST', headers: { 'x-ifs-token': state.info.token } }); }
  catch (error) { $('summary').textContent = error.message; $('refresh').disabled = false; }
});
poll();
