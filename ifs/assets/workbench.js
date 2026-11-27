'use strict';

const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat();
const fmt = value => number.format(value);
const initial = new URLSearchParams(location.search);
const state = { release: -1, generation: 0, view: 'explore', offset: 0, focus: null, info: null,
  findingSeverity: '',
  traceFrom: null, traceTo: null, offsets: {}, searches: {}, resultRequest: 0, detailRequest: 0, sourceRequest: 0,
  replayView: ['edits', 'delivery-continuity'].includes(initial.get('report')) ? initial.get('report') : 'forecasts',
  objectExecution: initial.get('execution') === 'source' ? 'source' : 'effective' };
const labels = { AMBIGUOUS: 'Ambiguous reference', UNRESOLVED: 'Unresolved reference', INCLUDE_CYCLE: 'Fragment include cycle',
  LAYER_MISMATCH: 'Layer mismatch', OVERRIDE_BASE_MISSING: 'Previous base member missing',
  OVERRIDE_SIGNATURE_CHANGED: 'Override signature changed', OVERTAKEN_BODY_CHANGED: 'Overtaken body changed',
  ATTRIBUTE_COLLISION: 'Attribute collision', DEPENDENCY_LOST: 'Dependency lost',
  CUST_INCLUDE_CYCLE: 'Cycle introduced by Cust', DUPLICATE_DEFINITION: 'Duplicate definition',
  MISSING_OVERRIDE: 'Override annotation missing', OVERRIDE_NO_BASE: 'No visible base declaration',
  CONNECTION_MISSING: 'Component connection missing', DYNAMIC_NOT_GUARDED: 'Optional component needs a guard',
  COLUMN_AMBIGUOUS: 'Unqualified Oracle column became ambiguous', DATATYPE_MISMATCH: 'Derived datatype mismatch',
  CORE_COLUMN_AMBIGUITY: 'Changed Core query conflicts with a Cust column',
  CORE_COUNTERPART_ADDED: 'Review new Core counterpart',
  CALL_ARITY_MISMATCH: 'Call argument count does not match the declared routines',
  PLSQL_NULL_COMPARISON: 'Equality comparison with NULL',
  CORE_DECLARATION_CHANGED: 'Core declaration changed', ENTITY_MODEL_CHANGED: 'Core attributes changed',
  NEW_DIAGNOSTIC: 'New target finding', SEARCH_ANCHOR_LOST: 'Search anchor lost or ambiguous',
  REFERENCED_SIGNATURE_CHANGED: 'Referenced signature changed', REFERENCED_MEMBER_MISSING: 'Referenced declaration missing' };
const issueTypes = ['AMBIGUOUS', 'UNRESOLVED', 'INCLUDE_CYCLE', 'LAYER_MISMATCH', 'CUST_INCLUDE_CYCLE', 'DUPLICATE_DEFINITION',
  'MISSING_OVERRIDE', 'OVERRIDE_NO_BASE', 'CONNECTION_MISSING', 'DYNAMIC_NOT_GUARDED', 'COLUMN_AMBIGUOUS',
  'DATATYPE_MISMATCH', 'CALL_ARITY_MISMATCH', 'PLSQL_NULL_COMPARISON'];
const advancedViews = new Set(['objects', 'screens', 'routine', 'replay', 'blueprint']);
const viewTitles = { index: 'Source index', explore: 'Artifacts', components: 'Components', objects: 'Objects', screens: 'Screens & API', issues: 'Findings',
  changes: 'Release comparison', contributors: 'Change history', assistant: 'Ask & AI', trace: 'Dependency paths', routine: 'PL/SQL trace', replay: 'Upgrade replay', evidence: 'Upgrade evidence', blueprint: 'Blueprint' };
const relations = ['', 'include', 'projection', 'binding', 'entity', 'enumeration', 'implementation', 'implements-model',
  'action-implementation', 'action', 'call', 'local-call', 'generated-call', 'read', 'write', 'layers', 'overrides', 'component', 'client', 'rest-test'];

function el(name, value, className) {
  const node = document.createElement(name);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function button(text, click, className) {
  const node = el('button', text, controlClass(className));
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function anchor(text, href, className = 'button') {
  const node = el('a', text, controlClass(className));
  node.href = href;
  return node;
}

function controlClass(name) {
  return name === 'link' ? name : ['btn', 'soft', ...(name ?? '').split(' ').filter(part => part && part !== 'button')].join(' ');
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function updateViewCount(value, label = 'results') {
  const output = $('view-count');
  output.hidden = !Number.isInteger(value);
  output.textContent = output.hidden ? '' : fmt(value) + ' ' + label;
}

function option(value, title = value) {
  const item = el('option', title);
  item.value = value;
  return item;
}

function choose(title, options, initialValue) {
  const label = el('label', title);
  const input = el('select');
  input.setAttribute('aria-label', title);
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
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'The local request failed.'), { status: response.status });
  return data;
}

function fillTable(columns, rows) {
  const container = el('div', undefined, 'table-scroll');
  const table = el('table'), head = el('thead'), header = el('tr'), body = el('tbody');
  table.dataset.view = state.view;
  for (const col of columns) {
    const cell = el('th', col);
    cell.scope = 'col';
    header.append(cell);
  }
  for (const row of rows) {
    const tr = el('tr');
    if (row.active) tr.dataset.active = 'true';
    for (const [column, item] of row.cells.entries()) {
      const cell = el('td');
      cell.dataset.label = columns[column];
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
  const entry = button(label, () => selectArtifact(file.id), 'link');
  entry.classList.add('file-link');
  entry.prepend(icon(['client', 'app'].includes(file.kind) ? 'screen' : ['plsql', 'plsvc'].includes(file.kind) ? 'trace' : 'files'));
  const path = el('small', file.path);
  if (line && file.match) path.append(' · ', button(file.match.name + ' · L' + line, () => showSource(file.id, line), 'link'));
  box.append(entry, path);
  return box;
}

function statusLayer(layer) {
  return el('span', layer, 'layer ' + layer.toLowerCase());
}

function findingLabel(item, release = state.release) {
  const caption = (labels[item.code] ?? item.code) + (item.dismissed ? ' · dismissed' : '');
  const main = el('div');
  main.append(findingEntry(caption, 'diagnostic', item.issueIndex, release, item.id));
  if (item.severity) main.append(el('span', item.severity, 'severity ' + item.severity));
  return main;
}

function renderTriage(counts, preparation = false, referenceWarnings = 0) {
  const box = $('triage');
  const prior = box.contains(document.activeElement) ? document.activeElement.dataset.severity : undefined;
  const total = counts.error + counts.warning + counts.info;
  const nodes = preparation ? [el('span', 'Source findings · ' + (findingsLayer() ? 'Touched by Cust' : 'All layers'), 'triage-scope')] : [];
  for (const [value, caption, count] of [['', 'All', total], ['error', 'Errors', counts.error], ['warning', 'Warnings', counts.warning], ['info', 'Info', counts.info]]) {
    const control = button(caption, () => {
      state.findingSeverity = value;
      state.offset = 0;
      if (preparation) {
        state.searches.issues = '';
        $('component').value = '';
        $('dismissed').checked = false;
        updateMap();
        setView('issues');
      } else renderResults();
    }, 'triage-choice');
    control.dataset.severity = value;
    control.append(el('span', fmt(count), 'triage-count'));
    control.setAttribute('aria-label', caption + ' findings, ' + fmt(count));
    if (!preparation) control.setAttribute('aria-pressed', String(state.findingSeverity === value));
    nodes.push(control);
  }
  if (!preparation && referenceWarnings && (!state.findingSeverity || state.findingSeverity === 'warning')) {
    const specific = counts.warning - referenceWarnings;
    nodes.push(el('small', 'Warnings · ' + fmt(specific) + ' specific · ' + fmt(referenceWarnings) +
      ' unresolved or ambiguous references', 'triage-scope'));
  }
  box.replaceChildren(...nodes);
  box.hidden = false;
  if (prior !== undefined) box.querySelector('[data-severity="' + prior + '"]')?.focus({ preventScroll: true });
}

function findingsLayer() {
  return state.info.releases[state.release].layers.includes('Cust') ? 'touched' : '';
}

async function prepareTriage() {
  const release = state.release, generation = state.generation;
  try {
    const { counts } = await request(url('/api/issues', { layer: findingsLayer() || 'all', counts: '1', limit: 1 }));
    if (state.release === release && state.generation === generation && state.view === 'changes') renderTriage(counts, true);
  } catch { /* The comparison works independently of the diagnostic summary. */ }
}

async function renderResults() {
  if (state.release < 0) return;
  const current = ++state.resultRequest;
  const root = $('results');
  root.setAttribute('aria-busy', 'true');
  try {
    if (state.view === 'index') { root.replaceChildren(); return; }
    if (state.view === 'evidence') {
      const { evidenceWorkspace } = await import('/upgrade-evidence.mjs');
      if (current !== state.resultRequest) return;
      root.replaceChildren(evidenceWorkspace({
        release: state.release, generation: state.generation, info: state.info,
        showSource, selectArtifact, openFinding, setView, openEngines: () => $('engines').click()
      }));
      return;
    }
    if (state.view === 'components') { await renderComponents(current); return; }
    if (state.view === 'contributors') { renderChangeHistory(); return; }
    if (state.view === 'assistant') { renderAssistant(); return; }
    if (state.view === 'trace') {
      await renderTrace(current);
      return;
    }
    if (advancedViews.has(state.view)) { await renderAdvanced(current); return; }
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
      const findingType = $('status-filter').value;
      if (findingType === 'reference-warnings') filters.warningGroup = 'reference';
      else filters.code = findingType;
      filters.triage = '1';
      filters.severity = state.findingSeverity;
      filters.withIssueIndex = '1';
      filters.dismissed = $('dismissed').checked ? '1' : undefined;
      columns = ['Finding', 'Artifact', 'Layer', 'Evidence'];
      row = item => {
        const evidence = el('div', undefined, 'finding-evidence-actions');
        const source = button('L' + item.line, () => showSource(item.id, item.line), 'link');
        source.setAttribute('aria-label', 'Source for ' + item.name + ' at line ' + item.line);
        const map = anchor('Map', findingMapUrl(item.id, 'diagnostic', item.issueIndex, state.release), 'link');
        map.setAttribute('aria-label', 'Impact map for ' + item.name);
        evidence.append(source, map);
        const pair = findingEvidencePair(item, item.id);
        if (pair) evidence.append(button('Compare evidence', () => showEvidenceComparison(pair, state.release), 'link'));
        const title = findingLabel(item);
        title.append(el('small', item.name));
        return { cells: [title, button(item.file, () => selectArtifact(item.id), 'link'), statusLayer(item.layer), evidence] };
      };
    } else {
      route = '/api/changes';
      filters.view = $('compare').value;
      if (filters.view === 'recent') { filters.view = 'changes'; filters.layer = 'Cust'; }
      filters.status = $('status-filter').value;
      if (filters.view === 'risks') {
        filters.withFindingIndex = '1';
        columns = ['Risk', 'Cust artifact', 'Evidence'];
        row = item => {
          const risk = el('div');
          risk.append(findingEntry(forecastLabel(item), 'upgrade', item.findingIndex, 1), el('small', item.reason));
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
    if (state.view === 'issues') renderTriage(data.counts, false, data.referenceWarnings);
    updateViewCount(data.total, state.view === 'explore' ? 'artifacts' : state.view === 'issues' ? 'findings' : 'results');
    const output = [];
    if (route === '/api/changes') output.push(el('p', data.before + ' → ' + data.after + ' · ' + fmt(data.changeCount) +
      ' file changes · ' + fmt(data.riskCount) + ' upgrade risks', 'pagination'));
    if (!data.total) output.push(el('p', state.view === 'issues' && !state.findingSeverity ? 'No findings match the current scope.' :
      'No results match these filters.', 'empty'));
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

async function renderComponents(current) {
  const directory = await request(url('/api/component-directory'));
  if (current !== state.resultRequest) return;
  const search = $('search').value.trim().toLowerCase();
  const entries = directory.filter(item => [item.name, item.description].join(' ').toLowerCase().includes(search));
  const groups = { cust: 'Cust components', customized: 'Core with customizations', linked: 'Referenced by Cust code', core: 'Other Core components' };
  const result = document.createDocumentFragment();
  for (const [key, label] of Object.entries(groups)) {
    const items = entries.filter(item => item.group === key);
    if (!items.length) continue;
    const section = el('section', undefined, 'component-group');
    section.append(el('h3', label + ' · ' + fmt(items.length)));
    section.append(fillTable(['Component', 'Core files', 'Cust files', 'Map'], items.map(item => {
      const name = el('div');
      name.append(button(item.name, () => selectComponent(item.name, item.description), 'link'));
      if (item.description) name.append(el('small', item.description));
      const map = anchor('View connections', url('/map', { component: item.name }), 'link');
      return { cells: [name, fmt(item.core), fmt(item.cust), map] };
    })));
    result.append(section);
  }
  if (!entries.length) result.append(el('p', 'No components match this search.', 'empty'));
  updateViewCount(entries.length, 'components');
  $('results').replaceChildren(result);
}

function setView(view) {
  if (view !== 'contributors') state.contributorController?.abort();
  closeDetail();
  if (view !== state.view) {
    state.searches[state.view] = $('search').value;
    $('search').value = state.searches[view] ?? '';
  }
  state.view = view;
  placeIndexTools();
  $('triage').hidden = true;
  if (view === 'changes' && state.info.upgradeStage === 'preparation') prepareTriage();
  state.offset = 0;
  $('view-title').textContent = view === 'changes' && state.info.upgradeStage === 'preparation' ? 'Pre-upgrade assessment' : viewTitles[view];
  $('upgrade-guide').hidden = view !== 'changes' || !state.info.upgradeStage;
  if (!$('upgrade-guide').hidden) {
    $('attach-delivery').hidden = state.info.upgradeStage !== 'preparation';
    $('delivery-browse').hidden = !state.info.canBrowseFolders;
    $('upgrade-stage-description').textContent = state.info.upgradeStage === 'preparation' ?
      'The same current Cust is indexed against both Core releases. Review these risks before adapting Cust. When a delivery is ready, add it here to check the outcome.' :
      'This comparison uses the delivered Cust. Open Upgrade replay to see what could have been predicted with the original Cust.';
  }
  $('compare').querySelector('[value="recent"]').hidden = state.info.upgradeStage === 'preparation';
  if (state.info.upgradeStage === 'preparation' && $('compare').value === 'recent') $('compare').value = 'risks';
  updateViewCount();
  for (const tab of $('views').querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));
  const mobile = $('mobile-view');
  const viewGroups = [];
  for (const group of $('views').querySelectorAll('.nav-group')) {
    const choices = [...group.querySelectorAll('button:not([hidden])')];
    if (!choices.length) continue;
    const menu = el('optgroup');
    menu.label = group.getAttribute('aria-label');
    menu.append(...choices.map(tab => option(tab.dataset.view, tab.textContent.trim())));
    viewGroups.push(menu);
  }
  mobile.replaceChildren(...viewGroups);
  mobile.value = view;
  $('filters').hidden = ['index', 'assistant', 'trace', 'routine', 'blueprint', 'evidence', 'contributors'].includes(view) || (view === 'replay' && !state.info.replay?.ready);
  $('more-filters').open = false;
  $('more-filters').hidden = view === 'components' || view === 'replay';
  $('component-control').hidden = !['explore', 'issues', 'objects', 'screens'].includes(view);
  $('layer-control').hidden = view === 'components' || view === 'replay';
  $('kind-control').hidden = view !== 'explore';
  $('symbols-control').hidden = view !== 'explore';
  $('dismissed-control').hidden = view !== 'issues';
  $('compare-control').hidden = view !== 'changes';
  $('search').placeholder = ({ issues: 'Search findings', changes: 'Search changes', objects: 'Search declarations',
    screens: 'Search screens and API', components: 'Search component names or descriptions', replay: 'Search upgrade evidence' })[view] ?? 'Search artifacts';
  $('layer').value = view === 'issues' ? findingsLayer() : '';
  $('layer').querySelector('[value="touched"]').hidden = view === 'changes' || view === 'replay';
  updateStatuses();
  updateFilterCount();
  renderResults();
}

function updateFilterCount() {
  const active = [...$('more-filters').querySelectorAll('label:not([hidden]) input, label:not([hidden]) select')]
    .filter(input => input.type === 'checkbox' ? input.checked : input.value);
  $('filter-count').textContent = active.length ? ' · ' + active.length : '';
}

function updateStatuses() {
  const view = state.view;
  $('status-control').hidden = view !== 'changes' && view !== 'issues';
  const keys = Object.keys(labels);
  const items = view === 'issues' ? issueTypes : $('compare').value === 'risks' ? keys.filter(k => !issueTypes.includes(k)) :
    ['added', 'removed', 'modified', 'moved'];
  $('status-filter').replaceChildren(option('', 'All results'),
    ...(view === 'issues' ? [option('reference-warnings', 'Unresolved or ambiguous reference warnings')] : []),
    ...items.map(value => option(value, labels[value] ?? value)));
}

let inspectionSession, inspectionFrames = [], inspectionIndex = -1, inspectionOrigin;

function hideInspection(restore) {
  state.detailRequest++;
  state.focus = null;
  inspectionIndex = -1;
  document.body.classList.remove('inspecting');
  $('detail').hidden = true;
  $('detail').replaceChildren();
  for (const row of $('results').querySelectorAll('[data-active]')) delete row.dataset.active;
  if (restore && inspectionOrigin) {
    const focus = inspectionOrigin.element?.isConnected ? inspectionOrigin.element : $('workspace');
    focus.focus({ preventScroll: true });
    window.scrollTo(0, inspectionOrigin.y);
  }
}

function closeDetail() {
  hideInspection(false);
  inspectionSession = undefined;
  inspectionFrames = [];
}

function beginInspection(next) {
  const prior = state.focus;
  if (prior && prior.kind === next.kind && prior.release === next.release && prior.id === next.id && prior.ref === next.ref &&
      prior.finding === next.finding && prior.findingType === next.findingType && prior.component === next.component) return prior;
  if (!prior) {
    inspectionOrigin = { element: document.activeElement, y: window.scrollY };
    inspectionSession = crypto.randomUUID();
    history.replaceState({ ...history.state, inspectionSession, position: -1 }, '');
    inspectionFrames = [];
  }
  inspectionFrames.splice(++inspectionIndex);
  const frame = { ...next, offsets: {} };
  inspectionFrames.push(frame);
  history.pushState({ ...history.state, inspectionSession, position: inspectionIndex }, '');
  state.focus = frame;
  state.offsets = frame.offsets;
  document.body.classList.add('inspecting');
  const panel = $('detail');
  panel.hidden = false;
  panel.replaceChildren(el('p', 'Opening source details…', 'empty'));
  panel.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  return frame;
}

function backToResults() {
  if (inspectionIndex >= 0) history.go(-(inspectionIndex + 1));
}

function inspectorNavigation() {
  const nav = el('nav', undefined, 'inspection-trail');
  nav.setAttribute('aria-label', 'Inspector navigation');
  const results = button('Back to ' + viewTitles[state.view].toLowerCase(), backToResults, 'link');
  nav.append(results);
  if (inspectionIndex > 0) {
    const previous = inspectionFrames[inspectionIndex - 1];
    nav.append(el('span', '/', 'trail-separator'), button('Back to ' + (previous.title || 'previous item'), () => history.back(), 'link'));
  }
  return nav;
}

window.addEventListener('popstate', event => {
  if (!inspectionSession || event.state?.inspectionSession !== inspectionSession) {
    if (state.focus) closeDetail();
    if (event.state?.routineReview && $('source').open) $('source').close();
    restoreRoutineHistory(event.state?.routineReview);
    return;
  }
  if ($('source').open) $('source').close();
  const pos = event.state.position;
  if (pos === -1) { hideInspection(true); return; }
  const frame = inspectionFrames[pos];
  if (!frame) return;
  inspectionIndex = pos;
  state.focus = frame;
  state.offsets = frame.offsets;
  document.body.classList.add('inspecting');
  $('detail').hidden = false;
  $('detail').focus({ preventScroll: true });
  if (frame.kind === 'object') selectObject(frame, frame.release, frame.options);
  else if (frame.kind === 'component') loadComponentDetails(frame);
  else if (frame.kind === 'finding') loadFindingContext(frame, true);
  else loadDetail();
});

function inspectorHeading(name, file, release, kind) {
  state.focus.title = name;
  const header = el('header', undefined, 'inspection-heading');
  const meta = el('div', undefined, 'inspection-meta');
  meta.append(statusLayer(file.layer), el('span', file.component), el('span', state.info.releases[release].label));
  if (kind) meta.append(el('span', kind));
  header.append(meta, el('h2', name), el('p', file.path, 'inspection-path'));
  return header;
}

async function selectArtifact(id, release = state.release, line) {
  const frame = beginInspection({ id, release, kind: 'artifact' });
  if (state.view === 'explore') for (const row of $('results').querySelectorAll('[data-artifact]')) {
    row.dataset.active = String(Number(row.dataset.artifact) === id && release === state.release);
  }
  await loadDetail();
  if (line !== undefined && state.focus === frame) showSource(id, line, release);
}

function detailSection(title, key, data, row) {
  const section = el('section');
  section.id = key;
  if (!data.total) {
    section.append(el('p', 'No ' + title.toLowerCase() + ' recorded for this file.', 'inspection-empty'));
    return section;
  }
  const list = el('ul', undefined, 'detail-list');
  list.append(...data.items.map(row));
  const page = el('div', undefined, 'row-actions more');
  if (data.offset) page.append(button('Previous', () => { state.offsets[key] -= 10; loadDetail(key); }));
  if (data.offset + data.items.length < data.total) page.append(button('Next', () => {
    state.offsets[key] = data.offset + data.items.length;
    loadDetail(key);
  }));
  section.append(list, page);
  return section;
}

function inspectionTabs(groups, frame, label = 'File details', idPrefix = 'inspection') {
  const container = el('div', undefined, 'inspection-tabs');
  const list = el('div', undefined, 'inspection-tablist');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', label);
  const buttons = [];
  function activate(value, focus) {
    frame.tab = value;
    for (const [i, group] of groups.entries()) {
      const active = group.name === value;
      buttons[i].setAttribute('aria-selected', String(active));
      buttons[i].tabIndex = active ? 0 : -1;
      group.panel.hidden = !active;
      if (focus && active) buttons[i].focus();
    }
    groups.find(group => group.name === value)?.load?.();
  }
  container.append(list);
  for (const [i, group] of groups.entries()) {
    const tab = button(group.name, () => activate(group.name, false), 'link');
    tab.id = idPrefix + '-tab-' + i;
    const panel = group.panel;
    panel.id ||= idPrefix + '-panel-' + i;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    if (group.count !== undefined) tab.append(el('span', fmt(group.count), 'tab-count'));
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    tab.addEventListener('keydown', event => {
      const target = { ArrowRight: (i + 1) % groups.length, ArrowLeft: (i + groups.length - 1) % groups.length,
        Home: 0, End: groups.length - 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      activate(groups[target].name, true);
    });
    buttons.push(tab);
    list.append(tab);
    container.append(panel);
  }
  activate(frame.tab ?? (state.view === 'issues' ? 'Findings' : groups[0].name), false);
  return container;
}

function detailRow(title, caption, action) {
  const row = el('li'), a = el('div');
  a.append(title, el('small', caption));
  row.append(a, action);
  return row;
}

function relationshipRow(group, direction, id, release) {
  const file = group.file;
  const name = file.path.split('/').at(-1);
  const heading = file.id === id ? el('strong', 'Within this file') :
    button(name, () => selectArtifact(file.id, release), 'link');
  const lineLink = edge => {
    const link = button('Line ' + edge.line, () => showSource(edge.source, edge.line, release), 'link');
    link.setAttribute('aria-label', 'Open ' + edge.name + ' at line ' + edge.line);
    return link;
  };
  const caption = [file.component, file.layer, ...group.kinds].join(' · ');
  if (group.count === 1) return detailRow(heading, caption + ' · ' + group.first.name, lineLink(group.first));
  const references = el('details', undefined, 'reference-group');
  references.append(el('summary', fmt(group.count) + ' references'));
  const content = el('div');
  const list = el('ul');
  let offset = 0, loading = false;
  const more = button('Show more references', () => load());
  const status = el('span');
  status.setAttribute('role', 'status');
  async function load() {
    if (loading) return;
    loading = true;
    more.disabled = true;
    try {
      const result = await request(url('/api/link-occurrences', { id, peer: file.id, direction, offset, limit: 10 }, release));
      for (const edge of result.items) {
        const row = el('li');
        row.append(el('span', edge.name + ' · ' + edge.kind + (edge.inferred ? ' · inferred' : '')), lineLink(edge));
        list.append(row);
      }
      offset += result.items.length;
      more.hidden = offset >= result.total;
      status.textContent = '';
    } catch (error) { status.textContent = error.message; }
    finally { more.disabled = false; loading = false; }
  }
  references.addEventListener('toggle', () => { if (references.open && !offset) load(); });
  content.append(list, more, status);
  references.append(content);
  const row = detailRow(heading, caption, references);
  row.classList.add('reference-row');
  return row;
}

function forecastLabel(item) {
  const name = labels[item.code] ?? item.code;
  return item.severity === 'info' ? 'Info · ' + name : name;
}

function studioPanel(file, release, target) {
  const panel = el('section');
  const status = el('p', target + ' · Validates the selected artifact with locally available dependencies.');
  status.setAttribute('role', 'status');
  const results = el('ul', undefined, 'detail-list');
  const run = button('Run IFS validation', async () => {
    run.disabled = true;
    results.replaceChildren();
    status.textContent = 'Waiting for the local IFS engine…';
    try {
      const data = await request(url('/api/studio', { id: file.id }, release), {
        method: 'POST', headers: { 'x-ifs-token': state.info.token },
      });
      status.textContent = data.target + (data.build ? ' · ' + data.build : '') + (data.verified ? ' · Verified engine' : '') + ' · ' +
        fmt(data.files) + (data.files === 1 ? ' source file' : ' source files') + ' supplied · ' +
        (data.diagnostics.length ? fmt(data.diagnostics.length) + (data.diagnostics.length === 1 ? ' diagnostic' : ' diagnostics') :
          'No diagnostics returned for this check') +
        (data.limited ? ' · Context limit reached' : '') + (data.truncated ? ' · Diagnostic list is limited' : '');
      for (const diagnostic of data.diagnostics) {
        results.append(detailRow(el('span', diagnostic.message),
          [diagnostic.severity, diagnostic.code].filter(Boolean).join(' · '),
          button('L' + diagnostic.line, () => showSource(diagnostic.id, diagnostic.line, release), 'link')));
      }
    } catch (error) { status.textContent = error.message; }
    finally { run.disabled = false; }
  });
  panel.append(el('h3', 'IFS engine diagnostics'), status, run, results);
  return panel;
}

function studioReviewPanel(file, release, target) {
  const panel = el('section');
  const desktop = state.info.releases[release].studioDesktop;
  const installed = desktop?.launchAvailable;
  const instructions = el('p', 'The review project targets ' + target + '. Open its folder in offline Developer Studio and run Static Code Analysis on the selected file.');
  if (file.layer === 'Cust') instructions.append(' Cross-component checks may need a complete matching Core copy.');
  const status = el('p');
  status.setAttribute('role', 'status');
  const location = el('div', undefined, 'studio-location');
  const controls = el('div', undefined, 'controls');
  if (installed) {
    const offline = el('input');
    offline.type = 'checkbox';
    offline.checked = Boolean(desktop.offlineProject);
    const consent = el('label');
    consent.append(offline, ' Studio is isolated from the network. Open the project and file directly.');
    const open = button(desktop.offlineProject ? 'Open review project in offline Studio' : 'Prepare copy and open Studio', async () => {
      open.disabled = true;
      status.textContent = 'Preparing a local review folder…';
      try {
        const data = await request(url('/api/studio/open', { id: file.id, offlineProject: offline.checked ? '1' : undefined }, release), {
          method: 'POST', headers: { 'x-ifs-token': state.info.token },
        });
        status.textContent = ({ opened: 'The Studio guide is open.', 'already-open': 'Studio is already open.',
          'project-opened': 'Studio launched with the review project and selected file.',
          'not-opened': 'Your copy is ready. Open Developer Studio manually.' })[data.launchStatus] +
          ' Use the review folder for ' + data.target + '.' + (data.limited ? ' See README.txt for context requirements.' : '');
        const folder = el('input');
        folder.type = 'text'; folder.readOnly = true; folder.value = data.folder;
        const label = el('label', 'Review folder');
        label.append(folder);
        const copy = button('Copy path', async () => {
          try { await navigator.clipboard.writeText(data.folder); copy.textContent = 'Copied'; }
          catch { folder.focus(); folder.select(); }
        });
        location.replaceChildren(label, copy, el('p', data.entry, 'inspection-path'));
      } catch (error) { status.textContent = error.message; }
      finally { open.disabled = false; }
    }, 'primary');
    offline.addEventListener('change', () => { open.textContent = offline.checked ? 'Open review project in offline Studio' : 'Prepare copy and open Studio'; });
    if (!desktop.offlineProject) controls.append(consent);
    controls.append(open);
  }
  const download = button('Download Studio review copy', async () => {
    download.disabled = true;
    try {
      const response = await fetch(url('/api/studio/review', { id: file.id }, release), {
        method: 'POST', headers: { 'x-ifs-token': state.info.token },
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = el('a');
      link.href = objectUrl;
      link.download = 'floorplan-studio-' + target + '.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
      status.textContent = 'Review copy downloaded. Extract it locally, follow the included instructions and confirm ' + target + ' in the IDE.';
      if (response.headers.get('X-IFS-Context-Limited') === '1') status.textContent += ' The source context is incomplete. See README.txt for details.';
    } catch (error) { status.textContent = error.message; }
    finally { download.disabled = false; }
  });
  controls.append(download);
  const report = el('details', undefined, 'studio-report');
  const choose = el('input');
  choose.type = 'file';
  choose.accept = '.txt,text/plain';
  const label = el('label', 'Saved Studio output ');
  label.append(choose);
  const feedback = el('p');
  feedback.setAttribute('role', 'status');
  const findings = el('ul', undefined, 'detail-list');
  choose.addEventListener('change', async () => {
    const saved = choose.files[0];
    findings.replaceChildren();
    feedback.textContent = '';
    if (!saved) return;
    try {
      if (saved.size > 256 * 1024) throw new Error('Choose a Studio text report up to 256 KiB.');
      const { readStudioOutput } = await import('/studio-output.mjs');
      const result = readStudioOutput(await saved.text(), file.path.split('/').at(-1));
      if (choose.files[0] !== saved) return;
      const counts = result.counts;
      feedback.textContent = counts ? 'Imported Studio output · Errors ' + counts.errors + ' · Warnings ' + counts.warnings +
        ' · Info ' + counts.info + ' · Linked lines ' + result.diagnostics.length :
        'Studio included this file without an explicit diagnostic count.';
      for (const diag of result.diagnostics) findings.append(detailRow(el('span', diag.message), 'Priority ' + diag.priority +
        ' · ' + diag.name, button('L' + diag.line, () => showSource(file.id, diag.line, release), 'link')));
    } catch (error) { if (choose.files[0] === saved) feedback.textContent = error.message; }
  });
  const form = el('div', undefined, 'tool-form');
  form.append(el('p', 'In Static Code Analysis output choose Save As. Select the text from this artifact and target. Studio identifies the file by name only.'), label, feedback, findings);
  report.append(el('summary', 'Import Studio output'), form);
  panel.append(el('h3', 'Developer Studio'), instructions, controls, status, location, report);
  return panel;
}

async function loadDetail(sectionId) {
  const { id, release } = state.focus;
  const current = ++state.detailRequest;
  const root = $('detail');
  root.hidden = false;
  root.setAttribute('aria-busy', 'true');
  try {
    const data = await request(url('/api/artifact', { id, limit: 10, groupLinks: 1, ...state.offsets }, release));
    const metadataTool = data.file.kind === 'projection' ? await import('/projection-metadata.mjs') : undefined;
    if (current !== state.detailRequest) return;
    const { file } = data;
    const heading = inspectorHeading(file.path.split('/').at(-1), file, release);
    const actions = el('div', undefined, 'controls');
    const tools = el('div', undefined, 'inspection-tools');
    const pathActions = el('section');
    const pathButtons = el('div', undefined, 'controls');
    pathButtons.append(button('Start path here', () => { setTrace('from', file, release); }),
      button('End path here', () => { setTrace('to', file, release); }));
    const inspectedGeneration = state.generation;
    pathButtons.append(button('Add to blueprint', () => addBlueprintStep(file, release, inspectedGeneration)));
    const graphControls = el('section', undefined, 'controls');
    const settings = state.focus.map ??= { direction: 'both', depth: '2', kind: '' };
    const dir = choose('Direction', [['both', 'Both'], ['outgoing', 'Dependencies'], ['incoming', 'Dependents']], settings.direction);
    const depth = choose('Depth', ['1','2','3','4','5'].map(x => [x, x]), settings.depth);
    const kind = choose('Link', relations.map(k => [k, k || 'All']), settings.kind);
    const graph = anchor('Open impact graph', '#', 'button primary');
    const graphUrl = () => {
      Object.assign(settings, { direction: dir.input.value, depth: depth.input.value, kind: kind.input.value });
      graph.href = url('/map', { id, ...settings }, release);
    };
    [dir, depth, kind].forEach(x => x.input.addEventListener('change', graphUrl));
    graphUrl();
    actions.append(graph, button('View source', () => showSource(id, file.line, release)),
      button('Ask about this artifact', () => openArtifactAssistant(file, release)));
    graphControls.append(dir.label, depth.label, kind.label);
    const mapOptions = el('details', undefined, 'map-options');
    mapOptions.append(el('summary', 'Map options'), graphControls);
    actions.append(mapOptions);
    pathActions.append(el('h3', 'Paths and planning'), pathButtons);
    const member = m => detailRow(button(m.name, () => selectObject({ id, ref: id + '/' + [m.line,m.kind,m.name.toUpperCase()].join(':'),
      name: m.name, line: m.line, kind: m.kind }, release), 'link'), m.kind + (m.annotation ? ' · @' + m.annotation : '') +
      (m.signature ? ' · ' + m.signature : ''), button('L' + m.line, () => showSource(id, m.line, release), 'link'));
    const issue = (i, position) => {
      const title = el('div');
      title.append(findingEntry(labels[i.code] ?? i.code, 'diagnostic', data.issues.offset + position, release, id));
      if (i.severity || i.reason || i.message) title.append(el('small', [i.severity, i.reason ?? i.message].filter(Boolean).join(' · ')));
      const evidenceLinks = el('div', undefined, 'row-actions');
      for (const e of i.evidence ?? []) {
        evidenceLinks.append(button((e.message ?? e.name ?? 'Related evidence') + ' · L' + e.line,
          () => showSource(e.id ?? id, e.line, release), 'link'));
      }
      const pair = findingEvidencePair(i, id);
      if (pair) evidenceLinks.append(button('Compare evidence', () => showEvidenceComparison(pair, release), 'link'));
      if (evidenceLinks.childElementCount) title.append(evidenceLinks);
      if (i.relatedFiles?.length) {
        const related = el('details', undefined, 'reference-group');
        related.append(el('summary', 'Related files · ' + fmt(i.relatedFiles.length)));
        for (const target of i.relatedFiles) {
          const link = button(target.path.split('/').at(-1) + ' · ' + target.layer, () => selectArtifact(target.id, release), 'link');
          link.title = target.path;
          const item = el('div');
          item.append(link);
          related.append(item);
        }
        title.append(related);
      }
      const guide = findingReviewBlock(i, file, false);
      if (guide) title.append(guide);
      const toggle = button(i.dismissed ? 'Restore finding' : 'Dismiss finding', async () => {
        toggle.disabled = true;
        try {
          await saveReview(id, release, i.dismissed ? null : '', { code: i.code, name: i.name, line: i.line });
          loadDetail('issueOffset');
          if (state.view === 'issues') renderResults();
        } catch (error) { title.append(el('small', error.message)); toggle.disabled = false; }
      }, 'link');
      title.append(el('br'), toggle);
      return detailRow(title, i.name, button('L' + i.line, () => showSource(id, i.line, release), 'link'));
    };
    const database = el('section');
    if (data.databaseRelations?.length) {
      database.append(el('h3', 'Oracle relations'));
      for (const r of data.databaseRelations) database.append(el('p', r.name + ' · ' + r.kind + (r.generated ? ' · generated' : '') + (r.table ? ' · ' + r.table : '')));
    }
    tools.append(
      button('File history and change comments', () => openChangeHistory(file, release)),
      ...(data.studio ? [studioPanel(file, release, data.studio)] : []),
      ...(data.studioReviewTarget ? [studioReviewPanel(file, release, data.studioReviewTarget)] : []),
      ...(data.oracleTargets?.length ? [oracleEvidencePanel(data.oracleTargets)] : []),
      ...(metadataTool ? [metadataTool.projectionMetadataPanel(data.projectionContract, line => showSource(id, line, release), { el, button, fillTable })] : []),
      pathActions,
      ...(state.info.aiProvider ? [askPanel(id, release)] : []),
      button('Open in Ask & AI', () => openArtifactAssistant(file, release), 'link'),
      notePanel(id, release, data.reviewNote));
    const declarations = detailSection('Declarations', 'memberOffset', data.members, member);
    if (data.databaseRelations?.length) declarations.append(database);
    root.replaceChildren(inspectorNavigation(), heading, actions, inspectionTabs([
      { name: 'Dependencies', count: data.outgoing.total, panel: detailSection('Dependencies', 'outOffset', data.outgoing, e => relationshipRow(e, 'outgoing', id, release)) },
      { name: 'Used by', count: data.incoming.total, panel: detailSection('Dependents', 'inOffset', data.incoming, e => relationshipRow(e, 'incoming', id, release)) },
      { name: 'Declarations', count: data.members.total, panel: declarations },
      { name: 'Findings', count: data.issues.total, panel: detailSection('Findings', 'issueOffset', data.issues, issue) },
      { name: 'Tools', panel: tools },
    ], state.focus));
    if (sectionId) $(sectionId)?.focus({ preventScroll: true });
  } catch (error) {
    if (current === state.detailRequest) root.replaceChildren(inspectorNavigation(), el('p', error.message, 'empty'));
  } finally {
    if (current === state.detailRequest) root.removeAttribute('aria-busy');
  }
}

function saveReview(id, release, note, finding) {
  return request(url('/api/review', { id }, release), { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-ifs-token': state.info.token }, body: JSON.stringify({ note, finding }) });
}

function notePanel(id, release, value) {
  const section = el('section', undefined, 'ask-panel');
  const details = el('details');
  details.append(el('summary', value ? 'Consultant note · pinned' : 'Consultant note'));
  const label = el('label', state.info.persistentReview ? 'Saved in the local workbench cache' : 'Saved for this session');
  const input = el('textarea');
  input.maxLength = 2000; input.rows = 2; input.value = value ?? '';
  label.append(input);
  const status = el('small'); status.setAttribute('role', 'status');
  const save = button('Save note', async () => {
    save.disabled = true;
    try { await saveReview(id, release, input.value.trim() || null); status.textContent = 'Saved locally.'; }
    catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  });
  details.append(label, save, status);
  section.append(details);
  return section;
}

function askPanel(id, release, evidenceShown = false, { aiProvider, aiRevision, token } = state.info, scope = {}) {
  const generation = state.generation;
  const section = el('section', undefined, 'ask-panel');
  const label = el('label', 'Your question');
  const input = el('textarea');
  input.placeholder = scope.locations ? 'Which files reference this change?' : scope.ref ? 'What uses this declaration?' : 'What does this artifact depend on?';
  input.maxLength = 1200;
  input.rows = 2;
  label.append(input);
  const output = el('div');
  output.setAttribute('role', 'status');
  const send = button('Ask', async () => {
    const question = input.value.trim();
    if (!question) { input.focus(); return; }
    send.disabled = true;
    output.replaceChildren(el('p', 'Waiting for ' + aiProviderNames[aiProvider.kind] + '…'));
    try {
      const result = await request(url('/api/ask', { id, ...scope, generation }, release), { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-ifs-token': token },
        body: JSON.stringify({ question, providerRevision: aiRevision }) });
      output.replaceChildren(el('p', result.answer, 'model-answer'));
      if (result.citations.note) output.append(el('p', result.citations.note, 'evidence-note'));
      const sources = el('div', undefined, 'row-actions');
      for (const key of result.citations.cited) {
        const ref = result.evidence.find(item => item.ref === key);
        sources.append(button('[' + key + '] ' + ref.layer + ' · ' + ref.file + ' · L' + ref.line,
          () => showSource(ref.artifact, ref.line, release, generation), 'link'));
      }
      if (sources.childElementCount) output.append(sources);
      if (evidenceShown && result.responseKind !== 'index-fallback') return;
      const evidence = el('details');
      evidence.open = result.responseKind === 'index-fallback';
      const references = el('ul', undefined, 'detail-list');
      for (const ref of result.evidence) {
        references.append(detailRow(el('span', '[' + ref.ref + ']'), ref.text,
          button(ref.layer + ' · ' + ref.file + ' · L' + ref.line,
            () => showSource(ref.artifact, ref.line, release, generation), 'link')));
      }
      evidence.append(el('summary', 'Facts supplied for this question'), references);
      output.append(evidence);
    } catch (error) { output.replaceChildren(el('p', error.message),
      anchor('Review provider settings', url('/', { view: 'assistant', settings: 'provider', id, ...scope, generation }, release), 'link')); }
    finally { send.disabled = false; }
  });
  section.append(el('p', aiDisclosure(aiProvider, scope)), label, send, output);
  return section;
}

async function showSource(id, line, release = state.release, generation = state.generation) {
  const { list, current } = beginSourceView('Source evidence', 'Loading source…');
  try {
    const data = await request(url('/api/source', { id, line, generation }, release));
    if (!current()) return;
    const editor = $('editor');
    $('source-path').textContent = data.path + ' · L' + data.line;
    if (data.editor?.startsWith('vscode://file/')) { editor.href = data.editor; editor.hidden = false; }
    list.replaceChildren(...sourceExcerptRows(data));
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (current()) list.replaceChildren(el('p', error.message, 'empty'));
  }
}

function setTrace(end, file, release, peer) {
  const field = end === 'from' ? 'traceFrom' : 'traceTo';
  const other = end === 'from' ? 'traceTo' : 'traceFrom';
  const selection = artifact => ({ id: artifact.id, release,
    name: [artifact.path?.split('/').at(-1) || artifact.name + '.' + artifact.kind, artifact.component, artifact.layer].filter(Boolean).join(' · ') });
  state[field] = selection(file);
  if (peer) state[other] = selection(peer);
  else if (state[other]?.release !== release) state[other] = null;
  setView('trace');
}

async function renderTrace(current) {
  const box = el('div', undefined, 'trace dependency-view');
  const from = state.traceFrom, to = state.traceTo;
  const release = from?.release ?? to?.release ?? state.release;
  const endpoints = el('div', undefined, 'dependency-endpoints');
  box.append(el('h2', 'Find a dependency path'),
    el('p', 'Before changing a package or entity, check whether a screen, projection or calling package depends on it. Start with the consumer and choose the artifact you plan to change as the destination.'));
  box.append(indexedTraceExample({ kind: 'dependency', release,
    describe: ({ from, to }) => from.path.split('/').at(-1) + ' → ' + to.path.split('/').at(-1),
    pick: ({ from, to }, release) => setTrace('from', from, release, to) }));
  endpoints.append(
    indexPicker({ title: 'Starting artifact', browseLabel: 'Browse starting artifacts', browseText: 'Browse', selected: from?.name, release,
      pick: (file, release) => setTrace('from', file, release) }),
    indexPicker({ title: 'Destination artifact', browseLabel: 'Browse destination artifacts', browseText: 'Browse', selected: to?.name, release,
      pick: (file, release) => setTrace('to', file, release) }));
  box.append(endpoints);
  $('results').replaceChildren(box);
  if (!from || !to || from.release !== to.release) return;
  const loading = el('p', 'Searching the graph…');
  box.append(loading);
  const data = await request(url('/api/trace', { id: from.id, target: to.id }, from.release));
  if (current !== state.resultRequest) return;
  loading.remove();
  const result = el('section', undefined, 'dependency-result');
  box.append(result);
  if (!data.nodes) {
    result.append(el('h3', 'No dependency path'), el('p', 'The index found no chain of references in this direction. Check that the starting artifact is the consumer and that both selections use the intended layers.'));
    return;
  }
  const steps = el('ol');
  for (const [i, id] of data.nodes.entries()) {
    const step = el('li');
    step.append(button(data.names[i], () => selectArtifact(id, from.release), 'link'));
    if (i < data.links.length) {
      const e = data.links[i];
      step.append(document.createTextNode(' · ' + e.kind + (e.inferred ? ' (inferred)' : '') + ' · ' + e.name));
      if (e.line > 0) step.append(document.createTextNode(' · '), button('L' + e.line, () => showSource(id, e.line, from.release), 'link'));
    }
    steps.append(step);
  }
  result.append(el('h3', 'Shortest path'), el('p', data.links.length ?
    'Select an artifact to inspect it or a line number to open its source.' : 'Both selections refer to the same indexed artifact.'), steps,
    anchor('Open path in Floorplan', url('/map', { id: from.id, target: to.id }, from.release), 'button primary'));
}

async function setRelease(release) {
  state.release = release;
  state.offset = 0;
  state.traceFrom = null;
  state.traceTo = null;
  state.assistantArtifact = null;
  state.historyArtifact = null;
  resetRoutineReview();
  closeDetail();
  const info = state.info.releases[release], stats = info.stats;
  $('release').value = release;
  $('summary').textContent = info.label + (info.layers?.length === 1 ? ' · ' + info.layers[0] + ' only' : '') +
    ' · Indexed in ' + (stats.ms.total / 1000).toFixed(1) + ' s' +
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
  if (['contributors', 'history', 'change-history'].includes(initial.get('view')) && (initial.has('component') || initial.has('layer'))) {
    const layers = state.info.releases[release].layers;
    const layer = initial.get('layer');
    state.contributorScope = { release, generation: state.generation,
      layer: layer === 'all' || layers.includes(layer) ? layer : layers.includes('Cust') ? 'Cust' : 'Core',
      component: components.find(item => item.name === initial.get('component'))?.name ?? '' };
    initial.delete('component');
    initial.delete('layer');
  }
  if (initial.has('component')) {
    $('component').value = initial.get('component');
    initial.delete('component');
    updateMap();
  }
  const opening = initial.has('id') ? 'explore' : state.info.upgradeStage === 'preparation' ? 'changes' : 'issues';
  const requestedView = ['history', 'change-history'].includes(initial.get('view')) ? 'contributors' : initial.get('view') ?? (state.openedWorkspace ? state.view : opening);
  state.openedWorkspace = true;
  const tab = [...$('views').querySelectorAll('button')].find(node => node.dataset.view === requestedView);
  setView(tab && !tab.hidden ? requestedView : 'explore');
  initial.delete('view');
  if (requestedView === 'components' && initial.has('inspectComponent')) {
    const component = components.find(item => item.name === initial.get('inspectComponent'));
    if (component) selectComponent(component.name);
    initial.delete('inspectComponent');
  }
  if (initial.has('object') && Number(initial.get('generation')) === state.generation) {
    const ref = initial.get('object');
    const generation = state.generation;
    request(url('/api/object', { ref })).then(data => {
      if (state.generation === generation && state.release === release) selectObject(data.item);
    }).catch(() => {});
  }
  initial.delete('object');
  if (Number(initial.get('generation')) === state.generation) {
    const id = /^\d+$/.test(initial.get('id') ?? '') ? Number(initial.get('id')) : undefined;
    const finding = /^\d+$/.test(initial.get('finding') ?? '') ? Number(initial.get('finding')) : undefined;
    const findingType = initial.get('findingType');
    if (Number.isSafeInteger(finding) && ['upgrade', 'forecast'].includes(findingType)) openFinding(findingType, finding, release);
    else if (Number.isSafeInteger(id)) {
      if (requestedView === 'assistant') {
        await restoreAssistant(id, release, state.generation);
      } else if (Number.isSafeInteger(finding)) openFinding('diagnostic', finding, release, id);
      else selectArtifact(id);
    }
  }
  initial.delete('id');
  initial.delete('settings');
  initial.delete('finding');
  initial.delete('findingType');
}

function updateMap() {
  $('components-map').href = url('/map', { component: $('component').value });
}

function bindTheme() {
  const theme = window.floorplanTheme, toggle = $('workbench-theme');
  if (!theme) { toggle.hidden = true; return; }
  const order = ['auto', 'light', 'dark'];
  const label = choice => choice[0].toUpperCase() + choice.slice(1);
  const next = () => order[(order.indexOf(theme.get()) + 1) % order.length];
  const render = () => {
    const text = 'Theme: ' + label(theme.get()) + '. Press for ' + label(next()) + '.';
    toggle.setAttribute('aria-label', text);
    toggle.title = text;
    toggle.querySelector('use').setAttribute('href', '#i-' + theme.get());
  };
  toggle.addEventListener('click', () => {
    theme.set(next());
    $('theme-status').textContent = 'Theme is now ' + label(theme.get()) + '.';
  });
  window.addEventListener('floorplan-theme-change', render);
  render();
}

function updateEngineIndicator() {
  const current = state.info?.releases[state.release];
  $('engines').dataset.engineState = current?.studio ? 'available' : current ? 'unavailable' : 'pending';
}

async function poll() {
  let delay = 1600;
  try {
    const data = await request('/api/state');
    state.info = data;
    $('workbench-version').textContent = 'Floorplan for IFS Cloud ' + data.workbenchVersion;
    if ($('engine-dialog').open) syncEngineDialog();
    $('cancel-scan').hidden = !data.canCancel;
    $('reveal-cache').hidden = !data.hasCache;
    if (!data.canCancel) $('cancel-scan').disabled = false;
    $('refresh').disabled = Boolean(data.progress) || ['checking', 'writing'].includes(data.snapshot);
    $('freshness').disabled = Boolean(data.progress) || !data.releases.length;
    if (data.progress && !data.releases.length) {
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
    } else if (data.snapshot === 'cancelled' && !data.releases.length) {
      $('summary').textContent = 'Scan cancelled. Choose Reindex to scan again.';
      $('workspace').hidden = true;
      $('metrics').hidden = true;
      $('components-map').hidden = true;
      $('release').disabled = true;
      state.release = -1;
      closeDetail();
    } else if (data.error) {
      $('summary').textContent = 'Indexing failed (' + data.error + '). Verify the configured paths and retry.';
      delay = 3000;
    } else if (data.releases.length && (state.release < 0 || data.generation !== state.generation)) {
      state.generation = data.generation;
      $('release').replaceChildren(...data.releases.map((r, i) => option(i, r.label)));
      $('release').disabled = false;
      $('views').querySelector('[data-view="changes"]').hidden = !data.comparison;
      $('views').querySelector('[data-view="replay"]').hidden = !data.replay;
      const requested = Number(initial.get('release'));
      const release = initial.has('release') && data.releases[requested] ? requested : data.releases.length - 1;
      initial.delete('release');
      await setRelease(release);
    }
    if (data.releases.length && state.release >= 0) {
      const note = { checking: 'Saved graph · checking source metadata…', refreshing: 'Saved graph · reindexing changed inputs…',
        'write-failed': 'Index ready · the saved graph could not be written.' }[data.snapshot];
      if (note) $('summary').textContent = data.releases[state.release].label + ' · ' + note;
      else if (state.lastSnapshot && ['checking', 'refreshing', 'writing'].includes(state.lastSnapshot)) {
        const result = data.releases[state.release];
        $('summary').textContent = result.label + ' · Index ready · ' + fmt(result.stats.files) + ' artifacts';
      }
      state.lastSnapshot = data.snapshot;
    }
    updateEngineIndicator();
  } catch (error) { $('summary').textContent = error.message; }
  placeIndexTools();
  setTimeout(poll, delay);
}

let debounce;
function placeIndexTools() {
  const indexed = !$('workspace').hidden;
  const host = $(indexed ? 'index-view' : 'index-startup');
  const panel = $('index-tools');
  if (panel.parentElement !== host) host.append(panel);
  panel.hidden = indexed && state.view !== 'index';
}
$('reveal-cache').addEventListener('click', async () => {
  try { await request('/api/reveal-cache', { method: 'POST', headers: { 'x-ifs-token': state.info.token } }); }
  catch (error) { $('summary').textContent = error.message; }
});
$('cancel-scan').addEventListener('click', async () => {
  $('cancel-scan').disabled = true;
  try {
    await request('/api/cancel-scan', { method: 'POST', headers: { 'x-ifs-token': state.info.token } });
    $('summary').textContent = 'Finishing the current batch…';
  } catch (error) { $('summary').textContent = error.message; }
});
$('search').addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => { state.offset = 0; renderResults(); }, 180);
});
for (const input of ['component', 'kind', 'layer', 'symbols', 'dismissed', 'compare', 'status-filter']) $(input).addEventListener('change', () => {
  state.offset = 0;
  if (input === 'component') updateMap();
  if (input === 'compare') updateStatuses();
  updateFilterCount();
  renderResults();
});
document.addEventListener('click', event => {
  const details = $('more-filters');
  if (details.open && !details.contains(event.target)) details.open = false;
});
$('more-filters').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    $('more-filters').open = false;
    $('more-filters').querySelector('summary').focus();
  }
});
function navigateView(view) {
  if (view === 'contributors') state.historyArtifact = null;
  setView(view);
}
for (const tab of $('views').querySelectorAll('button')) tab.addEventListener('click', () => navigateView(tab.dataset.view));
$('mobile-view').addEventListener('change', event => navigateView(event.target.value));
$('compare-evidence').addEventListener('click', () => setView('evidence'));
document.addEventListener('keydown', event => {
  if (state.focus && event.key === 'Escape' && !$('source').open && !$('engine-dialog').open &&
      !event.target.closest?.('input, select, textarea, [contenteditable]')) {
    event.preventDefault();
    history.back();
    return;
  }
  if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented ||
      event.target.closest?.('input, select, textarea, [contenteditable]') || state.focus || $('workspace').hidden || $('filters').hidden ||
      $('source').open || $('engine-dialog').open) return;
  event.preventDefault();
  $('search').focus();
});
$('engines').addEventListener('click', () => {
  renderEngines(state.release);
  $('engine-dialog').showModal();
});
$('delivery-browse').addEventListener('click', async () => {
  $('delivery-browse').disabled = true;
  try {
    const chosen = await request('/api/delivery-browse', { method: 'POST', headers: { 'x-ifs-token': state.info.token } });
    if (chosen.path) $('delivery-path').value = chosen.path;
  } catch (error) { $('delivery-feedback').textContent = error.message; }
  finally { $('delivery-browse').disabled = false; }
});
$('delivery-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button');
  submit.disabled = true;
  try {
    await request(url('/api/delivered-cust'), { method: 'POST', headers: { 'x-ifs-token': state.info.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cust: $('delivery-path').value.trim().replace(/^"(.*)"$/, '$1') }) });
    location.assign('/?view=replay');
  } catch (error) { $('delivery-feedback').textContent = error.message; submit.disabled = false; }
});
$('close-engines').addEventListener('click', () => $('engine-dialog').close());
$('release').addEventListener('change', () => setRelease(Number($('release').value)).catch(error => {
  $('summary').textContent = error.message;
}));
$('close-source').addEventListener('click', () => $('source').close());
$('refresh').addEventListener('click', async () => {
  $('refresh').disabled = true;
  try { await request('/api/refresh', { method: 'POST', headers: { 'x-ifs-token': state.info.token } }); }
  catch (error) { $('summary').textContent = error.message; $('refresh').disabled = false; }
});
$('freshness').addEventListener('click', async () => {
  const btn = $('freshness');
  btn.disabled = true;
  try {
    const report = await request(url('/api/snapshot-status'));
    $('index-feedback').textContent = report.fresh ? 'Indexed source metadata is current.' :
      [report.changed + ' changed', report.added + ' added', report.removed + ' removed', report.inaccessible + ' unavailable'].join(' · ');
  } catch (error) { $('summary').textContent = error.message; }
  finally { btn.disabled = false; }
});
bindTheme();
poll();
