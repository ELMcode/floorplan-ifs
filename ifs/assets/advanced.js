'use strict';

const objectKinds = ['page', 'entityset', 'singleton', 'command', 'action', 'function', 'procedure',
  'generated-method', 'attribute', 'entity', 'relation', 'structure', 'query', 'virtual', 'method'];
const apiModelKinds = new Map([
  ['projection', 'Projections'], ['entity', 'Entity models'], ['outbound', 'Outbound models'],
]);
const screenKinds = [...apiModelKinds, ['page', 'Pages'], ['entityset', 'Entity sets'],
  ['singleton', 'Singletons'], ['action', 'Projection actions'], ['function', 'Projection functions']];

const replayStatuses = { addressed: 'No longer reported after a Cust edit', 'still-reported': 'Still reported after a Cust edit',
  unchanged: 'Unchanged Cust', removed: 'Cust artifact removed', edited: 'Edited with related findings', ambiguous: 'Ambiguous artifact identity' };
const editStatuses = { 'forecast-alert': 'Forecast alert', 'added-cust': 'New Cust artifact', 'core-changed': 'Underlying Core changed',
  'dependency-changed': 'Referenced Core changed', 'no-observed-link': 'No matching static evidence',
  'comment-or-format-only': 'Equivalent instructions', 'empty-layer-placeholder': 'Empty layer removed',
  'companion-forecast': 'Forecast on a related artifact' };

function resultNavigation(data, size = 35) {
  const controls = el('div', undefined, 'row-actions');
  const wrap = el('div', undefined, 'pagination');
  const previous = button('Previous', () => { state.offset = Math.max(0, state.offset - size); renderResults(); });
  const next = button('Next', () => { state.offset += size; renderResults(); });
  previous.disabled = !data.offset;
  next.disabled = data.offset + data.items.length >= data.total;
  controls.append(previous, next);
  wrap.append(el('span', data.total ? fmt(data.offset + 1) + '–' + fmt(data.offset + data.items.length) + ' of ' + fmt(data.total) : 'No results'), controls);
  return wrap;
}

function objectKindControl(screen) {
  const options = screen ? screenKinds : [''].concat(objectKinds).map(kind => [kind, kind || 'All declarations']);
  const initial = screen ? state.screenKind ?? 'projection' : state.objectKind ?? '';
  const { label, input } = choose(screen ? 'Browse' : 'Declaration', options, initial);
  input.addEventListener('change', () => {
    if (screen) state.screenKind = input.value;
    else state.objectKind = input.value;
    state.offset = 0;
    renderResults();
  });
  const optionsRow = el('div', undefined, 'pagination');
  optionsRow.append(label);
  if (screen && initial === 'projection') {
    const filters = el('div', undefined, 'controls api-filters');
    for (const [key, title, values] of [
      ['apiCategory', 'Source category', ['Users', 'Integration', 'ExternalB2B', 'NativeMobile']],
      ['apiClass', 'Source API class', ['Premium', 'Standard', 'Discouraged']],
    ]) {
      const filter = choose(title, [['', 'All'], ...values.map(value => [value, value])], state[key] ?? '');
      filter.input.addEventListener('change', () => { state[key] = filter.input.value; state.offset = 0; renderResults(); });
      filters.append(filter.label);
    }
    const deprecated = el('input');
    deprecated.type = 'checkbox';
    deprecated.checked = Boolean(state.apiDeprecated);
    deprecated.addEventListener('change', () => { state.apiDeprecated = deprecated.checked; state.offset = 0; renderResults(); });
    const deprecatedLabel = el('label');
    deprecatedLabel.append(deprecated, el('span', 'Deprecated only'));
    filters.append(deprecatedLabel);
    optionsRow.append(filters);
  }
  return optionsRow;
}

function renderApiModels(data, kind, results) {
  const columns = [kind === 'entity' ? 'Entity model' : kind === 'outbound' ? 'Outbound model' : 'Projection', 'Component', 'Layer'];
  if (kind === 'projection') columns.push('Source category', 'Source API class');
  const rows = data.items.map(file => {
    const name = el('div');
    name.append(button(file.name, () => selectArtifact(file.id), 'link'));
    if (file.api?.deprecated) name.append(el('small', 'Deprecated in source'));
    if (file.api?.businessObject) name.append(el('small', 'Business Object · ' + file.api.businessObject));
    const cells = [name, file.component, statusLayer(file.layer)];
    if (kind === 'projection') cells.push(file.api?.categories?.join(', ') || '—', file.api?.apiClass || '—');
    return { cells };
  });
  const description = {
    projection: 'Source declarations. Check API Explorer for deployed services, effective Core/Cust configuration and access.',
    entity: 'Indexed entity models. Check API Explorer for generated Entity Services and their activation.',
    outbound: 'Source models for outbound payloads. Check IFS Connect in your environment for routing and destinations.',
  };
  results.append(el('p', description[kind], 'api-catalog-hint'));
  if (rows.length) results.append(fillTable(columns, rows));
  else {
    const service = state.apiService;
    const exact = service?.release === state.release && service.kind === kind && $('search').value === service.name + '.svc';
    results.append(el('p', exact ? 'No matching source model in this release. Check the selected release and the service in API Explorer.' :
      'No indexed models match these filters.', 'empty'));
  }
  results.append(resultNavigation(data));
}

async function renderAdvanced(current) {
  if (state.view === 'blueprint') return renderBlueprintView();
  if (state.view === 'replay') return renderReplay(current);
  if (state.view === 'routine') return renderRoutine(current);
  const screen = state.view === 'screens';
  const kind = screen ? state.screenKind ?? 'projection' : state.objectKind ?? '';
  const model = screen && apiModelKinds.has(kind);
  const filters = { q: $('search').value, layer: $('layer').value, kind,
    component: $('component').value, limit: 35, offset: state.offset };
  if (screen && !model && kind !== 'page') filters.artifactKind = 'projection';
  if (model && kind === 'projection') Object.assign(filters, { apiCategory: state.apiCategory, apiClass: state.apiClass,
    apiDeprecated: state.apiDeprecated ? '1' : undefined });
  const [data, guide] = await Promise.all([request(url(model ? '/api/search' : '/api/symbols', filters)),
    screen ? import('/api-guide.mjs') : undefined]);
  if (current !== state.resultRequest) return;
  const results = $('results');
  const release = state.release;
  updateViewCount(data.total, model ? apiModelKinds.get(kind).toLowerCase() : screen ? 'entries' : 'declarations');
  results.replaceChildren(objectKindControl(screen));
  if (guide) {
    const resources = el('div', undefined, 'api-catalog-tools');
    const locate = site => {
      state.apiService = { ...site, release };
      state.screenKind = site.kind;
      state.apiCategory = state.apiClass = '';
      state.apiDeprecated = false;
      $('component').value = '';
      $('layer').value = 'all';
      $('search').value = site.name + '.svc';
      state.offset = 0;
      renderResults();
    };
    resources.append(guide.serviceLookup({ el, anchor, button, locate, initial: state.apiService?.release === release ? state.apiService : undefined }),
      guide.apiResources(state.info.releases[release], { el, anchor }));
    results.append(resources);
  }
  if (model) return renderApiModels(data, kind, results);
  results.append(fillTable(['Declaration', 'Artifact', 'Layer', 'Type'], data.items.map(item => {
    const label = el('div');
    label.append(button(item.name, () => selectObject(item), 'link'));
    if (item.signature || item.inferred) label.append(el('small', (item.inferred ? 'Generated · ' : '') + (item.signature ?? '')));
    const artifact = item.artifact + '.' + item.artifactKind;
    return { cells: [label, artifact, statusLayer(item.layer), item.kind] };
  })), resultNavigation(data));
}

const emptyStep = { name: '', component: '', kind: 'plsql', note: '', test: '', dependsOn: [] };
const blueprintSessionKey = 'floorplan.ifs.change-blueprint';
const newBlueprintStep = () => ({ ...emptyStep, dependsOn: [], targetRelease: state.info?.releases[state.release]?.label });
function blueprint() {
  state.blueprint ??= { title: '', summary: '', steps: [newBlueprintStep()] };
  return state.blueprint;
}

async function restoreBlueprint() {
  if (!state.blueprint) {
    const { readDraft } = await import('/blueprint-model.mjs');
    try { state.blueprint ??= readDraft(sessionStorage.getItem(blueprintSessionKey)); } catch { /* New tab or old session. */ }
  }
  return blueprint();
}

function changeBlueprint(mutate) {
  state.planUndo = structuredClone(blueprint());
  mutate(blueprint());
  renderResults();
}

async function addBlueprintStep(file, release, generation) {
  const current = await restoreBlueprint();
  if (generation !== state.generation) return;
  if (current.steps.length >= 40) { $('detail').append(el('p', 'The blueprint already contains 40 steps.')); return; }
  let source;
  try {
    source = await request(url('/api/blueprint-identity', { id: file.id, generation }, release));
  } catch (error) {
    $('detail').append(el('p', error.message));
    return;
  }
  if (generation !== state.generation || source.path !== file.path || source.layer !== file.layer ||
      source.component !== file.component || source.kind !== file.kind || state.focus?.release !== release || state.focus?.id !== file.id) return;
  const data = blueprint();
  const step = { ...emptyStep, name: file.name, component: file.component, kind: file.kind, layer: file.layer, targetRelease: source.release, source };
  state.planUndo = structuredClone(data);
  if (data.steps.length === 1 && Object.entries(emptyStep).every(([key, value]) =>
      JSON.stringify(data.steps[0][key]) === JSON.stringify(value)) && !data.steps[0].report &&
      !data.steps[0].plannedPath && !data.steps[0].testSource) data.steps[0] = step;
  else if (data.steps.length < 40) data.steps.push(step);
  setView('blueprint');
}

function planField(labelText, value, update, max, multi = false) {
  const label = el('label', labelText);
  const input = el(multi ? 'textarea' : 'input');
  input.value = value;
  input.maxLength = max;
  if (multi) input.rows = 2;
  input.addEventListener('input', () => update(input.value));
  label.append(input);
  return label;
}

async function renderBlueprintView() {
  const revision = state.resultRequest;
  const generation = state.generation;
  const [{ draftControls }, { blueprintStepFields }, { saveDraft }, model] = await Promise.all([
    import('/blueprint-draft.mjs'), import('/blueprint-step.mjs'), import('/blueprint-model.mjs'), restoreBlueprint()]);
  if (revision !== state.resultRequest || state.view !== 'blueprint') return;
  const persist = () => {
    try { sessionStorage.setItem(blueprintSessionKey, saveDraft(model)); } catch { /* Downloads remain available. */ }
  };
  persist();
  const box = el('div', undefined, 'trace blueprint-form');
  const directory = el('datalist');
  directory.id = 'blueprint-components';
  directory.append(...[...$('component').options].filter(item => item.value).map(item => option(item.value)));
  box.append(directory, el('h2', 'IFS change blueprint'), el('p', 'Plan changes using the ' + state.info.releases[state.release].label +
    ' index. Record expected behavior and results from your own test runs.'),
    planField('Title', model.title, text => { model.title = text; }, 120),
    planField('Project reference (optional)', model.reference || '', text => { model.reference = text; }, 80),
    planField('Objective', model.summary, text => { model.summary = text; }, 800, true));
  for (const [id, step] of model.steps.entries()) {
    const block = el('fieldset');
    const prerequisites = el('div', undefined, 'row-actions');
    for (const [i, candidate] of model.steps.entries()) {
      if (i === id) continue;
      const label = el('label', undefined, 'check');
      const checkbox = el('input');
      checkbox.type = 'checkbox'; checkbox.checked = step.dependsOn.includes(i);
      checkbox.addEventListener('change', () => {
        step.dependsOn = checkbox.checked ? [...step.dependsOn, i] : step.dependsOn.filter(j => j !== i);
      });
      label.append(checkbox, el('span', 'Requires ' + (candidate.name || 'step ' + (i + 1))));
      prerequisites.append(label);
    }
    const remove = button('Remove step', () => changeBlueprint(plan => {
      plan.steps.splice(id, 1);
      for (const child of plan.steps) child.dependsOn = child.dependsOn.filter(i => i !== id).map(i => i > id ? i - 1 : i);
    }));
    remove.disabled = model.steps.length === 1;
    block.append(el('legend', 'Step ' + (id + 1)), ...blueprintStepFields(step, {
      el, button, choose, planField, request, url, selectArtifact, anchor, directory, changeBlueprint,
      releaseLabel: state.info.releases[state.release].label, releases: state.info.releases.map(item => item.label), generation,
      current: () => revision === state.resultRequest && generation === state.generation && state.view === 'blueprint'
    }), prerequisites, remove);
    box.append(block);
  }
  const controls = el('div', undefined, 'row-actions');
  const add = button('Add step', () => changeBlueprint(plan => { plan.steps.push(newBlueprintStep()); }));
  add.disabled = model.steps.length >= 40;
  const undo = button('Undo', () => { state.blueprint = state.planUndo; state.planUndo = undefined; renderResults(); });
  undo.disabled = !state.planUndo;
  const output = el('div');
  output.setAttribute('role', 'status');
  const review = button('Review blueprint', async () => {
    review.disabled = true;
    try {
      const snapshot = JSON.stringify(model);
      const result = await request(url('/api/blueprint'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ifs-token': state.info.token },
        body: snapshot });
      if (revision !== state.resultRequest || snapshot !== JSON.stringify(model)) return;
      const findings = el('ul');
      for (const i of result.issues) findings.append(el('li', 'Step ' + (i.step + 1) + ' · ' + i.title + ' · ' + i.message));
      if (!result.issues.length) findings.append(el('li', 'Blueprint checks found no planning issues.'));
      output.replaceChildren(findings, anchor('Open blueprint map', result.url, 'button primary'),
        anchor('Download blueprint map', result.url + '&export=1'));
    } catch (error) { output.replaceChildren(el('p', error.message)); }
    finally { review.disabled = false; }
  }, 'primary');
  controls.append(add, undo, review);
  const edited = () => { persist(); output.replaceChildren(); };
  box.addEventListener('input', edited);
  box.addEventListener('change', edited);
  box.append(controls, output, draftControls({ model, el, button, replace(next) {
    state.planUndo = structuredClone(model);
    state.blueprint = next;
    renderResults();
  } }));
  $('results').replaceChildren(box);
}

async function selectObject(item, release = state.release, options = {}) {
  const frame = beginInspection({ id: item.id, ref: item.ref, release, kind: 'object' });
  frame.options = options;
  const serial = ++state.detailRequest;
  const root = $('detail');
  root.hidden = false;
  root.setAttribute('aria-busy', 'true');
  try {
    const execution = state.objectExecution;
    const data = await request(url('/api/object', {
      ref: item.ref, direction: options.direction, execution, limit: 16, offset: options.offset,
    }, release));
    if (serial !== state.detailRequest) return;
    item = data.item;
    const heading = inspectorHeading(item.name, item, release, item.kind);
    if (item.signature) heading.append(el('code', item.signature, 'inspection-signature'));
    const controls = el('div', undefined, 'controls');
    controls.append(button('Evidence', () => showSource(item.id, item.line, release)),
      button('Inspect file', () => selectArtifact(item.id, release)),
      copyContextButton({ release, ref: item.ref, execution }),
      anchor('Open object map', url('/map', { ref: item.ref, direction: 'both', execution }, release), 'button primary'));
    if (executable(item)) controls.append(button('Trace routine', () => openRoutine(item, release)));
    const area = el('section');
    area.append(el('h3', 'Object relationships · ' + fmt(data.total)));
    const direction = choose('Direction', [['both', 'Both'], ['incoming', 'Used by'], ['outgoing', 'Uses']], options.direction ?? 'both');
    direction.input.addEventListener('change', () => selectObject(item, release, { direction: direction.input.value }));
    const layer = choose('Resolution', [['effective', 'Effective with Cust'], ['source', 'Source layer']], execution);
    layer.input.addEventListener('change', () => {
      state.objectExecution = layer.input.value;
      selectObject(item, release, { direction: options.direction });
    });
    const filters = el('div', undefined, 'controls object-filters');
    filters.append(direction.label, layer.label);
    area.append(filters);
    const list = el('ul', undefined, 'detail-list');
    for (const e of data.items) {
      list.append(detailRow(button(e.other.name, () => selectObject(e.other, release), 'link'),
        e.direction + ' · ' + e.kind + ' · ' + e.other.artifact + ' · ' + e.other.layer +
          (e.ambiguous ? ' · possible overload' : e.inferred ? ' · inferred' : ''),
        button('L' + e.line, () => showSource(e.source, e.line, release), 'link')));
    }
    area.append(list);
    const page = el('div', undefined, 'row-actions more');
    if (data.offset) page.append(button('Previous', () => selectObject(item, release, { ...options, offset: data.offset - 16 })));
    if (data.offset + data.items.length < data.total) page.append(button('Next', () => selectObject(item, release, { ...options, offset: data.offset + 16 })));
    area.append(page);
    root.replaceChildren(inspectorNavigation(), heading, controls, area);
  } catch (error) {
    if (serial === state.detailRequest) root.replaceChildren(inspectorNavigation(), el('p', error.message, 'empty'));
  } finally { if (serial === state.detailRequest) root.removeAttribute('aria-busy'); }
}

const executable = item => ['procedure', 'function'].includes(item.kind) &&
  (!item.artifactKind || ['plsql', 'plsvc', 'api', 'apy'].includes(item.artifactKind));

const routineKey = (item, release) => [release, item.id, item.line].join(':');
const routineFilters = [['all', 'All effects'], ['call', 'Calls'], ['read', 'Reads'], ['write', 'Writes'],
  ['dynamic', 'Dynamic SQL'], ['error', 'Errors'], ['return', 'Returns']];

function routineEntry(item, release) {
  return { ...item, key: routineKey(item, release), release, selections: {}, effect: 'all' };
}

function addRoutine(item, release, origin) {
  const key = routineKey(item, release);
  const entries = state.routineStack ?? [];
  const existing = entries.find(entry => entry.key === key);
  if (existing) return existing;
  const entry = { ...routineEntry(item, release), origin, inlinePath: '', inline: new Map() };
  const protectedKeys = [state.routinePinned, state.routineComparison?.left, state.routineComparison?.right, key];
  if (state.routineColumnsOpen) protectedKeys.push(state.routineActive, ...state.routineColumns.map(column => column.key));
  const stack = [...entries, entry];
  if (stack.length > 12) {
    const index = stack.findIndex(candidate => !protectedKeys.includes(candidate.key));
    if (index < 0) return null;
    const [removed] = stack.splice(index, 1);
    removeRoutineColumn(removed.key);
  }
  state.routineStack = stack;
  return entry;
}

function routineFrame() {
  return { generation: state.generation, active: state.routineActive, pinned: state.routinePinned,
    comparison: state.routineComparison, columns: Boolean(state.routineColumnsOpen) };
}

function rememberRoutineFrame(previous) {
  if (typeof history === 'undefined') return;
  history.replaceState({ ...history.state, routineReview: previous }, '');
  history.pushState({ routineReview: routineFrame() }, '');
}

function restoreRoutineHistory(frame) {
  if (!frame || frame.generation !== state.generation) return false;
  const open = new Set((state.routineStack ?? []).map(entry => entry.key));
  if (!open.has(frame.active)) return false;
  state.routineActive = frame.active;
  state.routinePinned = open.has(frame.pinned) ? frame.pinned : undefined;
  const comparison = frame.comparison;
  state.routineComparison = comparison && open.has(comparison.left) && open.has(comparison.right) ? comparison : undefined;
  state.routineColumnsOpen = Boolean(frame.columns && state.routineColumns?.length);
  setView('routine');
  return true;
}

function resetRoutineReview() {
  if (state.routineGeneration === state.generation) return;
  state.routineGeneration = state.generation;
  state.routineStack = [];
  state.routineColumns = [];
  state.routineColumnsOpen = false;
  state.routineColumnFocus = undefined;
  state.routineColumnScroll = 0;
  state.routineActive = state.routinePinned = state.routineComparison = undefined;
  state.focusRoutineComparison = false;
}

function singleRoutine(key) {
  const previous = (state.routineComparison || state.routineColumnsOpen) && routineFrame();
  state.routineColumnsOpen = false;
  state.routineComparison = undefined;
  state.routineActive = key;
  if (previous) rememberRoutineFrame(previous);
}

function compareRoutines(left, right, type = 'pinned') {
  if (!left || !right || left.key === right.key) return;
  const previous = routineFrame();
  state.routineColumnsOpen = false;
  state.routineActive = left.key;
  state.routineComparison = { left: left.key, right: right.key, type };
  state.focusRoutineComparison = true;
  rememberRoutineFrame(previous);
  renderResults();
}

function compareCoreRoutine(entry, target) {
  const left = addRoutine(entry, entry.release, entry.origin);
  if (left !== entry && entry.inlinePath) {
    left.effect = entry.effect;
    Object.assign(left.selections, entry.selections);
  }
  compareRoutines(left, addRoutine(target, entry.release), 'core');
}

function openRoutine(item, release = state.release, origin) {
  if (state.view === 'routine' && state.routineColumnsOpen) {
    openRoutineColumn(item, release, origin);
    return;
  }
  state.routineColumnsOpen = false;
  singleRoutine(addRoutine(item, release, origin).key);
  setView('routine');
}

function activateRoutine(key) {
  singleRoutine(key);
  renderResults();
}

function closeRoutine(key) {
  const entries = state.routineStack;
  const index = entries.findIndex(entry => entry.key === key);
  if (index < 0) return;
  removeRoutineColumn(key);
  state.routineStack = entries.filter(entry => entry.key !== key);
  if (state.routinePinned === key) state.routinePinned = undefined;
  const comparison = state.routineComparison;
  if (comparison?.left === key || comparison?.right === key) {
    state.routineComparison = undefined;
    state.routineActive = comparison.left === key ? comparison.right : comparison.left;
  }
  if (state.routineActive === key) state.routineActive = (entries[index - 1] ?? entries[index + 1])?.key;
  renderResults();
}

function removeRoutineColumn(key) {
  if (!state.routineColumns) return;
  state.routineColumns = state.routineColumns.filter(column => column.key !== key);
  if (!state.routineColumns.length) state.routineColumnsOpen = false;
}

function includeRoutineColumn(key, origin) {
  const columns = state.routineColumns ??= [];
  const existing = columns.find(column => column.key === key);
  if (existing) return existing;
  const parent = columns.findIndex(column => column.key === origin?.key);
  const column = { key, origin, x: 0, y: 0 };
  columns.splice(parent < 0 ? columns.length : parent + 1, 0, column);
  return column;
}

function showRoutineColumns(entries) {
  const previous = routineFrame();
  for (const entry of entries) includeRoutineColumn(entry.key, entry.origin);
  state.routineColumnsOpen = true;
  state.routineColumnFocus = entries[0].key;
  rememberRoutineFrame(previous);
  renderResults();
}

function openRoutineColumn(item, release, origin) {
  const entry = addRoutine(item, release, origin);
  if (!entry) {
    $('routine-column-status').textContent = 'All 12 traces are in use. Remove a column to open another routine.';
    return;
  }
  includeRoutineColumn(entry.key, origin);
  state.routineColumnFocus = entry.key;
  renderResults();
}

function leaveRoutineColumns() {
  const previous = routineFrame();
  state.routineColumnsOpen = false;
  rememberRoutineFrame(previous);
  renderResults();
}

function moveRoutineColumn(columns, column, targetIndex) {
  const index = columns.indexOf(column);
  if (index === targetIndex) return;
  columns.splice(index, 1);
  columns.splice(targetIndex, 0, column);
}

function positionRoutineColumn(card, x, y) {
  card.style.left = x + 'px';
  card.style.marginTop = y + 'px';
}

function bindRoutineColumnHandle(handle, card, viewport, column, adjust, move, controls) {
  let drag, scrollFrame, suppressClick;
  const columns = state.routineColumns;
  const pitch = () => card.getBoundingClientRect().width + parseFloat(getComputedStyle(card.parentElement).columnGap);
  const position = () => {
    const dx = drag.clientX - drag.startX + viewport.scrollLeft - drag.scrollLeft;
    const dy = drag.clientY - drag.startY + viewport.scrollTop - drag.scrollTop;
    const minimum = -drag.index * drag.pitch;
    drag.x = Math.max(minimum, Math.min((columns.length - drag.index) * drag.pitch, column.x + dx));
    drag.y = Math.max(0, column.y + dy);
    positionRoutineColumn(card, drag.x, drag.y);
  };
  const scrollAtEdge = () => {
    const bounds = viewport.getBoundingClientRect();
    const direction = drag.clientX < bounds.left + 32 ? -1 : drag.clientX > bounds.right - 32 ? 1 : 0;
    const before = viewport.scrollLeft;
    viewport.scrollLeft += direction * 12;
    position();
    if (before !== viewport.scrollLeft) scrollFrame = requestAnimationFrame(scrollAtEdge);
  };
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    handle.setPointerCapture(event.pointerId);
    suppressClick = false;
    handle.focus({ preventScroll: true });
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, index: columns.indexOf(column),
      pitch: pitch(), scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop, x: column.x, y: column.y };
    card.classList.add('moving');
  });
  handle.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    if (!suppressClick && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
    suppressClick = true;
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    cancelAnimationFrame(scrollFrame);
    scrollAtEdge();
  });
  const finish = event => {
    if (drag?.id !== event.pointerId) return;
    cancelAnimationFrame(scrollFrame);
    card.classList.remove('moving');
    if (event.type === 'pointerup' && suppressClick) {
      const index = Math.max(0, Math.min(columns.length - 1, drag.index + Math.round(drag.x / drag.pitch)));
      column.x = Math.round(drag.x - (index - drag.index) * drag.pitch);
      column.y = Math.round(drag.y);
      move(index);
    }
    positionRoutineColumn(card, column.x, column.y);
    drag = undefined;
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('lostpointercapture', finish);
  handle.addEventListener('click', event => {
    if (!event.detail || !suppressClick) {
      controls.hidden = !controls.hidden;
      handle.setAttribute('aria-expanded', String(!controls.hidden));
    }
    suppressClick = false;
  });
  handle.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    adjust(event.key.slice('Arrow'.length));
  });
}

function renderRoutineColumns(box, entries, current) {
  const columns = state.routineColumns;
  const heading = el('div', undefined, 'routine-review-heading');
  const title = el('h3', 'Trace columns');
  const actions = el('div', undefined, 'row-actions');
  const viewport = el('div', undefined, 'routine-column-viewport');
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', 'Routine columns');
  const track = el('div', undefined, 'routine-column-track');
  const status = el('p', '', 'routine-column-status');
  status.id = 'routine-column-status';
  status.setAttribute('role', 'status');
  const hint = el('p', 'Drag a header to move its column. Select the header for move controls, or use its arrow keys.', 'routine-column-hint');
  hint.id = 'routine-column-hint';
  const cards = new Map();
  actions.append(button('Align columns', () => {
    for (const column of columns) {
      column.x = column.y = 0;
      positionRoutineColumn(cards.get(column.key), 0, 0);
    }
    status.textContent = 'Columns aligned.';
  }), button(state.routineComparison ? 'Return to comparison' : 'Return to single trace', leaveRoutineColumns));
  heading.append(title, actions);
  viewport.append(track);
  box.append(heading, hint, status, viewport);
  const panels = [];
  for (const column of columns) {
    const entry = entries.find(candidate => candidate.key === column.key);
    const card = el('section', undefined, 'routine-column routine-comparison-panel');
    card.setAttribute('aria-label', 'Trace column ' + entry.name);
    cards.set(column.key, card);
    const header = el('div', undefined, 'routine-column-heading');
    const name = [entry.name, entry.layer].filter(Boolean).join(' · ');
    const handle = el('button', '⠿ ' + name, 'routine-column-handle');
    handle.type = 'button';
    handle.setAttribute('aria-label', 'Move column ' + name);
    handle.setAttribute('aria-describedby', hint.id);
    const announce = () => {
      status.textContent = entry.name + ', column ' + (columns.indexOf(column) + 1) + ' of ' + columns.length +
        ', vertical offset ' + column.y + ' pixels.';
    };
    const move = targetIndex => {
      const index = columns.indexOf(column);
      if (targetIndex !== index) {
        const neighbor = cards.get(columns[targetIndex].key);
        moveRoutineColumn(columns, column, targetIndex);
        track.insertBefore(card, index < targetIndex ? neighbor.nextSibling : neighbor);
        const first = columns[0];
        if (first.x < 0) {
          first.x = 0;
          positionRoutineColumn(cards.get(first.key), first.x, first.y);
        }
        handle.focus({ preventScroll: true });
      }
      announce();
    };
    const adjust = direction => {
      const index = columns.indexOf(column);
      if (direction === 'Left' || direction === 'Right') {
        column.x = 0;
        move(Math.max(0, Math.min(columns.length - 1, index + (direction === 'Left' ? -1 : 1))));
      } else {
        column.y = Math.max(0, column.y + (direction === 'Up' ? -32 : 32));
        announce();
      }
      positionRoutineColumn(card, column.x, column.y);
      handle.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    const controls = el('div', undefined, 'row-actions routine-column-moves');
    controls.hidden = true;
    controls.id = 'routine-move-' + column.key;
    handle.setAttribute('aria-controls', controls.id);
    handle.setAttribute('aria-expanded', 'false');
    for (const direction of ['Left', 'Right', 'Up', 'Down']) {
      controls.append(button('Move ' + direction.toLowerCase(), () => adjust(direction)));
    }
    bindRoutineColumnHandle(handle, card, viewport, column, adjust, move, controls);
    const close = button('×', () => {
      const index = columns.indexOf(column);
      removeRoutineColumn(column.key);
      state.routineColumnFocus = (state.routineColumns[index] ?? state.routineColumns.at(-1))?.key;
      renderResults();
    }, 'link');
    close.setAttribute('aria-label', 'Remove column ' + name);
    header.append(handle, close);
    card.append(header, controls);
    if (column.origin) {
      const origin = column.origin;
      card.append(button('Called by ' + origin.name + ' · L' + origin.line,
        () => showSource(origin.id, origin.line, entry.release), 'link'));
    }
    const panel = el('div', undefined, 'routine-panel');
    card.append(panel);
    track.append(card);
    if (column === columns[0]) column.x = Math.max(0, column.x);
    positionRoutineColumn(card, column.x, column.y);
    panels.push(renderRoutinePanel(panel, entry, current, entry, [entry.key]));
  }
  viewport.scrollLeft = state.routineColumnScroll ?? 0;
  viewport.addEventListener('scroll', () => {
    if (viewport.isConnected) state.routineColumnScroll = viewport.scrollLeft;
  });
  const focused = cards.get(state.routineColumnFocus);
  if (focused) {
    const handle = focused.querySelector('.routine-column-handle');
    handle.focus({ preventScroll: true });
    handle.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    state.routineColumnFocus = undefined;
  }
  return Promise.all(panels);
}

function openInlineRoutine(root, path, target, release, callerPath = '') {
  if (!root.inline.has(path)) {
    if (root.inline.size >= 12) return null;
    root.inline.set(path, { ...routineEntry(target, release), inlinePath: path, callerPath });
  }
  return root.inline.get(path);
}

const inlinePath = (entry, row, target) => [entry.inlinePath, row.id, routineKey(target, entry.release)].filter(Boolean).join('/');

function pruneInlineRoutines(root, entry, rows) {
  if (!root.inline.size) return;
  const active = new Set(rows.flatMap(row => (row.targets ?? []).map(target => inlinePath(entry, row, target))));
  for (const [path, child] of root.inline) {
    if (child.callerPath === entry.inlinePath && !active.has(path)) closeInlineRoutine(root, path);
  }
}

function closeInlineRoutine(root, path) {
  for (const key of root.inline.keys()) {
    if (key === path || key.startsWith(path + '/')) root.inline.delete(key);
  }
}

async function readRoutine(entry) {
  const select = JSON.stringify(entry.selections);
  const execution = state.traceExecution ?? 'effective';
  if (entry.cache?.select !== select || entry.cache?.execution !== execution) {
    entry.cache = { select, execution, response: request(url('/api/routine', { id: entry.id, line: entry.line, select, execution }, entry.release)) };
  }
  const cached = entry.cache;
  try { return await cached.response; }
  catch (error) {
    if (entry.cache === cached) delete entry.cache;
    throw error;
  }
}

function renderRoutine(current) {
  const box = el('div', undefined, 'trace routine-view');
  const entries = state.routineStack ?? [];
  const active = entries.find(entry => entry.key === state.routineActive) ?? entries.at(-1);
  box.append(el('h2', 'PL/SQL execution trace'));
  if (!active) {
    box.append(el('p', 'Follow calls, reads and writes in the indexed source of a procedure or function. Change a branch choice to see which steps it can reach.'));
  }
  box.append(indexPicker({ title: state.routineColumnsOpen ? 'Search for a routine to add' : 'Search for a procedure or function',
    browseLabel: 'Browse routines', routine: true, selected: active?.name, pick: (item, release) => openRoutine(item, release) }));
  box.append(indexedTraceExample({ kind: 'routine', execution: state.traceExecution ?? 'effective',
    describe: ({ label }) => label, pick: ({ routine }, release) => openRoutine(routine, release) }));
  $('results').replaceChildren(box);
  if (!active) return;
  state.routineActive = active.key;
  const resolution = choose('Call targets', [['effective', 'Effective Cust'], ['source', 'Source layer']], state.traceExecution ?? 'effective');
  resolution.input.addEventListener('change', () => {
    state.traceExecution = resolution.input.value;
    renderResults();
  });
  box.append(resolution.label);
  const tabs = el('nav', undefined, 'routine-tabs');
  tabs.setAttribute('aria-label', 'Open traces');
  if (state.routineColumnsOpen) tabs.classList.add('column-shortcuts');
  const multipleReleases = new Set(entries.map(entry => entry.release)).size > 1;
  for (const entry of entries) {
    const tab = el('span', undefined, 'routine-tab');
    const caption = [(multipleReleases ? routineReleaseLabel(entry) : ''),
      (entry.artifact ? entry.artifact + '.' : '') + entry.name, entry.layer, 'L' + entry.line].filter(Boolean).join(' · ');
    const inView = state.routineColumnsOpen ? state.routineColumns.some(column => column.key === entry.key) : entry === active;
    const select = button(caption, () => state.routineColumnsOpen ? openRoutineColumn(entry, entry.release) : activateRoutine(entry.key),
      inView && !state.routineColumnsOpen ? 'primary' : undefined);
    select.setAttribute('aria-pressed', String(inView));
    const close = button('×', () => closeRoutine(entry.key), 'link');
    close.setAttribute('aria-label', 'Close trace ' + caption);
    tab.append(select, close);
    tabs.append(tab);
  }
  box.append(tabs);
  if (state.routineColumnsOpen) return renderRoutineColumns(box, entries, current);
  const selection = state.routineComparison;
  const left = entries.find(entry => entry.key === selection?.left);
  const right = entries.find(entry => entry.key === selection?.right);
  if (left && right) {
    const heading = el('div', undefined, 'routine-review-heading');
    const title = el('h3', selection.type === 'core' ? 'Cust and Core base traces' : 'Trace comparison');
    title.setAttribute('tabindex', '-1');
    heading.append(title, button('Arrange in columns', () => showRoutineColumns([left, right])),
      button('Close comparison', () => activateRoutine(state.routineActive)));
    const columns = el('div', undefined, 'routine-comparison');
    const panels = [[left, 'First trace'], [right, 'Second trace']].map(([entry, label]) => {
      const panel = el('section', undefined, 'routine-panel routine-comparison-panel');
      panel.setAttribute('aria-label', label);
      return panel;
    });
    columns.append(...panels);
    box.append(heading, columns);
    if (state.focusRoutineComparison) {
      state.focusRoutineComparison = false;
      title.focus?.({ preventScroll: true });
    }
    return Promise.all(panels.map((panel, index) => {
      const entry = index ? right : left;
      return renderRoutinePanel(panel, entry, current, entry, [entry.key]);
    }));
  }
  const pinned = entries.find(entry => entry.key === state.routinePinned);
  const compare = el('div', undefined, 'row-actions routine-compare-controls');
  compare.append(button(pinned === active ? 'Unpin trace' : 'Pin for comparison', () => {
    state.routinePinned = pinned === active ? undefined : active.key;
    renderResults();
  }));
  compare.append(button('Arrange in columns', () => showRoutineColumns([active])));
  if (pinned) {
    const label = routineDisplayIdentity(pinned);
    compare.append(el('span', 'Pinned · ' + label, 'routine-identity'));
    if (pinned !== active) compare.append(button('Compare with pinned', () => compareRoutines(pinned, active), 'primary'));
  }
  box.append(compare);
  if (active.origin) {
    const origin = el('div', undefined, 'row-actions');
    origin.append(button('Call site in ' + active.origin.name + ' · L' + active.origin.line,
      () => showSource(active.origin.id, active.origin.line, active.release), 'link'));
    if (entries.some(entry => entry.key === active.origin.key)) {
      origin.append(button('Return to caller trace', () => activateRoutine(active.origin.key), 'link'));
    }
    box.append(origin);
  }
  const panel = el('section', undefined, 'routine-panel');
  box.append(panel);
  return renderRoutinePanel(panel, active, current, active, [active.key]);
}

function routineReleaseLabel(entry) {
  return state.info?.releases?.[entry.release]?.label ?? 'Release ' + (entry.release + 1);
}

function routineDisplayIdentity(entry) {
  return [routineReleaseLabel(entry), entry.layer, entry.path ?? entry.artifact ?? entry.name, 'L' + entry.line].filter(Boolean).join(' · ');
}

function inlineTrace(root, entry, row, target, current, ancestors) {
  const key = routineKey(target, entry.release);
  if (ancestors.length > 3 || ancestors.includes(key)) return null;
  const path = inlinePath(entry, row, target);
  const details = el('details', undefined, 'routine-inline');
  const panel = el('section', undefined, 'routine-panel');
  details.append(el('summary', 'Expand ' + target.name + ' inline · ' + target.layer + ' · L' + target.line), panel);
  const child = root.inline.get(path);
  if (child) {
    details.open = true;
    renderRoutinePanel(panel, child, current, root, [...ancestors, key]);
  }
  details.addEventListener('toggle', () => {
    if (!details.isConnected || state.resultRequest !== current) return;
    if (!details.open) {
      closeInlineRoutine(root, path);
      panel.replaceChildren();
    } else if (!panel.childNodes.length) {
      const opened = openInlineRoutine(root, path, target, entry.release, entry.inlinePath);
      if (opened) renderRoutinePanel(panel, opened, current, root, [...ancestors, key]);
      else panel.append(el('p', 'Close another inline trace or open this routine in a tab.'));
    }
  });
  return details;
}

function renderRoutinePanel(panel, entry, current, root, ancestors) {
  const filters = choose('Steps', routineFilters, entry.effect);
  const top = el('div', undefined, 'pagination');
  const title = el('strong', entry.name);
  top.append(title, filters.label);
  const identity = el('div', undefined, 'row-actions routine-source');
  const source = el('span', routineDisplayIdentity(entry), 'routine-identity');
  const coreActions = el('div', undefined, 'row-actions routine-core-actions');
  identity.append(source, button('Open declaration', () => {
    const location = data?.source ?? entry;
    showSource(location.id, location.line, entry.release);
  }, 'link'));
  identity.append(copyContextButton(() => {
    const { id, ref, line } = { ...entry, ...data?.source };
    return { release: entry.release, id, ref, line, execution: state.objectExecution };
  }));
  const list = el('ol', undefined, 'routine-steps');
  const status = el('p');
  status.setAttribute('role', 'status');
  panel.replaceChildren(top, identity, coreActions, status, list);
  let data, requestVersion = 0;
  const draw = () => {
    const select = filters.input.value;
    list.replaceChildren(...(data?.rows ?? []).filter(row => select === 'all' || row.kind === 'branch' || row.kind === 'loop' ||
      row.kind === select || (select === 'dynamic' && row.dynamic)).map(row => {
      const line = el('li', undefined, 'trace-depth-' + Math.min(row.depth, 6) + (!row.reachable ? ' unreachable' : ''));
      const content = el('div', undefined, 'row-actions');
      content.append(el('strong', row.kind), el('span', row.label),
        button('L' + row.line, () => showSource(entry.id, row.line, entry.release), 'link'));
      if (row.dynamic) content.append(el('small', row.textKnown === false ? 'Target depends on execution' : 'Dynamic SQL'));
      if (row.inLoop) content.append(el('small', 'In loop'));
      if (row.branches) {
        const branch = choose('Branch', row.branches.map((b, i) => [String(i), b.label]), String(row.branchIndex));
        branch.input.addEventListener('change', () => { entry.selections[row.id] = Number(branch.input.value); refresh(); });
        content.append(branch.label);
      }
      line.append(content);
      for (const target of row.targets ?? []) {
        const source = target.action === 'source';
        const caption = (source ? 'Source ' : state.routineColumnsOpen ? 'Open in column · ' : 'Open trace ') + target.name + ' · ' + target.layer + ' · L' + target.line +
          (target.inferred ? ' · inferred' : '');
        content.append(button(caption, () => {
          if (source) showSource(target.id, target.line, entry.release);
          else openRoutine(target, entry.release, { key: root.key, id: entry.id, name: entry.name, line: row.line });
        }, 'link'));
        if (!state.routineColumnsOpen && !state.routineComparison && row.base && data.coreBase?.id === target.id && data.coreBase.line === target.line) {
          content.append(button('Compare super with Core', () => compareCoreRoutine(entry, data.coreBase), 'link'));
        }
        if (!source) {
          const child = inlineTrace(root, entry, row, target, current, ancestors);
          if (child) line.append(child);
        }
      }
      return line;
    }));
  };
  const refresh = async () => {
    const version = ++requestVersion;
    const active = () => panel.isConnected && state.resultRequest === current && version === requestVersion;
    panel.setAttribute('aria-busy', 'true');
    status.textContent = 'Loading trace…';
    status.hidden = false;
    try {
      const result = await readRoutine(entry);
      if (!active()) return;
      data = result;
      pruneInlineRoutines(root, entry, result.rows);
      title.textContent = result.routine.label;
      source.textContent = routineDisplayIdentity({ ...entry, ...result.source });
      coreActions.replaceChildren();
      if (!state.routineColumnsOpen && !state.routineComparison && result.coreBase) {
        coreActions.append(button('Compare with Core base', () => compareCoreRoutine(entry, result.coreBase)));
      }
      status.textContent = result.truncated ? 'This trace is bounded. Open the declaration for the surrounding code.' :
        result.rows.length ? '' : 'No executable effects found in this routine.';
      status.hidden = !status.textContent;
      draw();
    } catch (error) {
      if (!active()) return;
      status.replaceChildren(el('span', error.message + ' '), button('Retry trace', refresh, 'link'));
    } finally { if (active()) panel.removeAttribute('aria-busy'); }
  };
  filters.input.addEventListener('change', () => { entry.effect = filters.input.value; draw(); });
  return refresh();
}

async function renderReplay(current) {
  const initialState = state.info.replay;
  $('filters').hidden = !initialState?.ready;
  const view = el('div', undefined, 'trace');
  view.append(el('h2', 'Upgrade replay'),
    el('p', 'Forecast from the baseline Cust and target Core, then check the forecast against the delivered Cust.'));
  const area = el('div');
  view.append(area);
  $('results').replaceChildren(view);
  if (!initialState?.ready) {
    const progress = el('p', initialState?.progress ? 'Replaying the upgrade…' :
      initialState?.error ? 'Replay could not finish (' + initialState.error + '). Reindex both releases if the inputs changed.' : 'Run the forecast to compare it with the delivery.');
    progress.setAttribute('role', 'status');
    const run = button('Run upgrade replay', async () => {
      run.disabled = true;
      try {
        await request('/api/replay', { method: 'POST', headers: { 'x-ifs-token': state.info.token } });
        progress.textContent = 'Replaying the upgrade…';
        follow();
      } catch (error) { progress.textContent = error.message; run.disabled = false; }
    }, 'primary');
    const follow = async () => {
      if (current !== state.resultRequest) return;
      try {
        const next = await request('/api/state');
        state.info = next;
        const status = next.replay;
        if (status?.ready || status?.error) { renderResults(); return; }
        if (status?.progress) progress.textContent = 'Replaying · ' + status.progress.phase +
          (status.progress.total ? ' · ' + fmt(status.progress.indexed) + ' / ' + fmt(status.progress.total) : '');
        setTimeout(follow, 1000);
      } catch (error) { progress.textContent = error.message; run.disabled = false; }
    };
    area.append(progress, run);
    if (initialState?.progress) { run.disabled = true; follow(); }
    return;
  }
  const data = await request(url('/api/replay', { q: $('search').value, status: state.replayFilter, view: state.replayView,
    limit: 35, offset: state.offset, withFindingIndex: 1 }));
  if (current !== state.resultRequest) return;
  const views = [['forecasts', 'Forecast alerts'], ['edits', 'Observed Cust changes']];
  if (data.continuity) views.push(['delivery-continuity', 'Delivery Continuity readiness']);
  else if (state.replayView === 'delivery-continuity') {
    state.replayView = 'forecasts';
    state.offset = 0;
    return renderResults();
  }
  const viewControl = choose('Report', views, state.replayView ?? 'forecasts');
  viewControl.input.addEventListener('change', () => { state.replayView = viewControl.input.value; state.replayFilter = ''; state.offset = 0; renderResults(); });
  const edits = state.replayView === 'edits';
  if (state.replayView === 'delivery-continuity' && data.continuity) {
    const review = data.continuity;
    const controls = el('div', undefined, 'pagination');
    const labels = { 'all-captured': 'All captured statements found', 'some-captured': 'Some statements found',
      'schema-evidence': 'Schema evidence only', 'related-sql': 'Related SQL only', 'no-match': 'No captured match',
      'manual': 'Manual inspection', 'target-incomplete': 'Target scan incomplete' };
    const timing = { 'present-at-same-path': 'Present at the same path before', 'new-at-path': 'First seen at this path',
      'baseline-incomplete': 'Baseline scan incomplete' };
    const comparison = { 'same-declared-sql-type': 'Same declared SQL type', 'same-type-family-and-length': 'Same captured type family and length',
      'same-type-family': 'Same captured type family', 'different-captured-type': 'Different captured type', 'column-name': 'Same column name',
      'same-key-name-and-columns': 'Same key name and columns', 'same-key-columns': 'Same captured key columns',
      'same-model-key-columns': 'Same modeled primary-key columns' };
    const selector = choose('Operation evidence', [['', 'All results'], ...Object.entries(labels)], state.replayFilter ?? '');
    selector.input.addEventListener('change', () => { state.replayFilter = selector.input.value; state.offset = 0; renderResults(); });
    controls.append(el('span', review.target + ' · ' + fmt(review.substantive) + ' baseline Cust scripts with content'), viewControl.label, selector.label);
    const note = el('p', 'Use this review when enabling IFS Delivery Continuity. Traditional deliveries can still use CDB files. Check execution order, runtime arguments, and schema behavior before relying on matching source.');
    const counts = [fmt(review.scanned) + ' CDB files inspected', fmt(review.empty) + ' empty or comment-only',
      fmt(review.incomplete) + ' unavailable'];
    if (review.operationCoverage) {
      const { baseline, target } = review.operationCoverage;
      counts.push(fmt(baseline.inspected) + ' baseline and ' + fmt(target.inspected) + ' target source candidates checked');
      const missed = baseline.unreadable + baseline.truncated + target.unreadable + target.truncated;
      if (missed) counts.push(fmt(missed) + ' candidates incomplete');
    }
    const coverage = el('p', counts.join(' · '));
    const rows = data.items.map(item => {
      const name = el('div', item.name);
      name.append(el('small', item.path));
      const actions = el('div', undefined, 'row-actions');
      if (item.inspection === 'substantive') actions.append(button('Baseline source', () => showSource(item.oldCust, item.oldCustLine, 0), 'link'));
      if (item.newCust != null) actions.append(button('Delivered source', () => showSource(item.newCust, item.newCustLine, 1), 'link'));
      const operations = item.operations;
      const outcome = el('div', operations ? labels[operations.classification] : '');
      if (operations) {
        const summary = [fmt(operations.exact) + ' of ' + fmt(operations.total) + ' captured statements found'];
        if (operations.schemaLocations) summary.push(fmt(operations.schemaLocations) + ' with same-table schema evidence');
        if (operations.unresolved) summary.push(fmt(operations.unresolved) + ' unresolved constructs');
        if (operations.truncated) summary.push('Source scan truncated');
        outcome.append(el('small', summary.join(' · ')));
        if (operations.evidence.length) {
          const details = el('details');
          details.append(el('summary', operations.evidenceLimited ? 'Review sampled evidence' : 'Review source evidence'));
          const links = el('ul');
          for (const evidence of operations.evidence) {
            const entry = el('li');
            entry.append(button(evidence.kind + ' · baseline L' + evidence.line, () => showSource(item.oldCust, evidence.line, 0), 'link'));
            const locations = el('ul');
            const addLocation = (target, label) => {
              const info = el('li');
              info.append(button(target.layer + '/' + target.path + ' · L' + target.line, () => showSource(target.id, target.line, 1), 'link'));
              info.append(el('small', [label, timing[target.timing], target.contextDependent ? 'Review execution context' : ''].filter(Boolean).join(' · ')));
              if (target.previous) info.append(button('Previous L' + target.previous.line,
                () => showSource(target.previous.id, target.previous.line, 0), 'link'));
              for (const prior of target.earlierElsewhere ?? []) info.append(button('Earlier ' + prior.layer + '/' + prior.path + ' · L' + prior.line,
                () => showSource(prior.id, prior.line, 0), 'link'));
              locations.append(info);
            };
            for (const target of evidence.matches) addLocation(target, 'Exact statement');
            for (const target of evidence.schema ?? []) addLocation(target, comparison[target.comparison]);
            for (const target of evidence.candidates) addLocation(target, 'Same statement form with different literals');
            entry.append(locations);
            links.append(entry);
          }
          details.append(links);
          outcome.append(details);
        }
      } else outcome.textContent = item.inspection === 'substantive' ?
        (['retained', 'moved'].includes(item.status) ? 'Same script content' : '') : 'Check source (' + item.inspection + ')';
      return { cells: [name, item.status, outcome, actions] };
    });
    updateViewCount(data.total, 'scripts');
    area.replaceChildren(controls, note, coverage, fillTable(['Baseline Cust script', 'Delivery', 'Operation evidence', 'Sources'], rows), resultNavigation(data));
    return;
  }
  const filter = choose('Delivery evidence', [['', 'All results'], ...Object.entries(edits ? editStatuses : replayStatuses)], state.replayFilter ?? '');
  filter.input.addEventListener('change', () => { state.replayFilter = filter.input.value; state.offset = 0; renderResults(); });
  updateViewCount(data.total, edits ? 'changes' : 'alerts');
  const counts = el('div', undefined, 'pagination');
  counts.append(el('span', data.update + ' · ' + data.before + ' → ' + data.target + ' · ' + fmt(data.changedCustWithAlarm) + ' of ' +
    fmt(data.custChanges) + ' changed Cust artifacts had a forecast alert'), viewControl.label, filter.label);
  const summary = el('p', Object.entries(edits ? data.editCounts : data.counts)
    .map(([key,value]) => fmt(value) + ' ' + ((edits ? editStatuses : replayStatuses)[key] ?? key)).join(' · '));
  if (edits) {
    const entries = data.items.map(item => {
      const name = el('div', item.name + '.' + item.kind);
      name.append(el('small', item.newPath ?? item.oldPath));
      const proofs = el('div', undefined, 'row-actions');
      if (item.before !== null || item.after !== null) proofs.append(button('Cust diff', () => showDiff(item), 'link'));
      if (item.oldCore !== null || item.newCore !== null) proofs.append(button('Core diff', () => showDiff({ before: item.oldCore, after: item.newCore }), 'link'));
      if (item.companion) proofs.append(button('Related forecast source', () => showSource(item.companion.id, item.companion.line, 0), 'link'));
      if (data.continuity && item.kind === 'cdb' && item.oldPath) {
        proofs.append(button('Check CDB operations', () => {
          state.replayView = 'delivery-continuity';
          state.replayFilter = '';
          state.offset = 0;
          $('search').value = item.oldPath;
          renderResults();
        }, 'link'));
      }
      const correlation = el('div', editStatuses[item.state] ?? item.state);
      if (item.evidence) correlation.append(el('small', item.evidence));
      return { cells: [name, item.status, correlation, proofs] };
    });
    area.replaceChildren(counts, summary, fillTable(['Cust artifact', 'Change', 'Forecast correlation', 'Sources'], entries), resultNavigation(data));
    return;
  }
  const rows = data.items.map(item => {
    const name = el('div', item.file + ' · ' + item.member);
    name.append(el('small', item.path));
    const status = el('div', replayStatuses[item.status] ?? item.status);
    status.append(el('small', item.evidence));
    const proofs = el('div', undefined, 'row-actions');
    if (item.oldCust !== null) proofs.append(button('Old Cust', () => showSource(item.oldCust, item.oldCustLine, 0), 'link'));
    if (item.newCust !== null) proofs.append(button('Delivered Cust', () => showSource(item.newCust, item.newCustLine, 1), 'link'));
    if (item.oldCore !== null && item.newCore !== null) proofs.append(button('Core diff', () => showDiff({
      before: item.oldCore, after: item.newCore, beforeLine: item.beforeLine, afterLine: item.afterLine }), 'link'));
    else if (item.newCore !== null) proofs.append(button('Target Core', () => showSource(item.newCore, item.afterLine, 1), 'link'));
    if (item.oldCust !== null || item.newCust !== null) proofs.append(button('Cust diff', () => showDiff({
      before: item.oldCust, after: item.newCust, beforeLine: item.oldCustLine, afterLine: item.newCustLine }), 'link'));
    const finding = el('div');
    finding.append(findingEntry(forecastLabel(item), 'forecast', item.findingIndex, 1));
    if (item.reason) finding.append(el('small', item.reason));
    return { cells: [finding, name, status, proofs] };
  });
  area.replaceChildren(counts, summary, fillTable(['Forecast', 'Cust artifact', 'Observed evidence', 'Sources'], rows), resultNavigation(data));
}
