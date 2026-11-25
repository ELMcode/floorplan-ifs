'use strict';

const objectKinds = ['page', 'entityset', 'singleton', 'command', 'action', 'function', 'procedure',
  'generated-method', 'attribute', 'entity', 'relation', 'structure', 'query', 'virtual'];

const replayStatuses = { addressed: 'No longer reported after a Cust edit', 'still-reported': 'Still reported after a Cust edit',
  unchanged: 'Unchanged Cust', removed: 'Cust artifact removed', edited: 'Edited with related findings', ambiguous: 'Ambiguous artifact identity' };
const editStatuses = { 'forecast-alert': 'Forecast alert', 'added-cust': 'New Cust artifact', 'core-changed': 'Underlying Core changed',
  'dependency-changed': 'Referenced Core changed', 'no-observed-link': 'No matching static evidence' };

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
  const options = (screen ? ['page', 'entityset', 'singleton', 'action', 'function'] : [''].concat(objectKinds))
    .map(kind => [kind, kind || 'All declarations']);
  const initial = screen ? state.screenKind ?? 'page' : state.objectKind ?? '';
  const { label, input } = choose(screen ? 'Browse' : 'Declaration', options, initial);
  input.addEventListener('change', () => {
    if (screen) state.screenKind = input.value;
    else state.objectKind = input.value;
    state.offset = 0;
    renderResults();
  });
  const optionsRow = el('div', undefined, 'pagination');
  optionsRow.append(label);
  return optionsRow;
}

async function renderAdvanced(current) {
  if (state.view === 'blueprint') return renderBlueprintView();
  if (state.view === 'replay') return renderReplay(current);
  if (state.view === 'routine') return renderRoutine(current);
  const screen = state.view === 'screens';
  const kind = screen ? state.screenKind ?? 'page' : state.objectKind ?? '';
  const data = await request(url('/api/symbols', { q: $('search').value, layer: $('layer').value, kind,
    component: $('component').value, limit: 35, offset: state.offset }));
  if (current !== state.resultRequest) return;
  const results = $('results');
  updateViewCount(data.total, screen ? 'entries' : 'declarations');
  results.replaceChildren(objectKindControl(screen), fillTable(['Declaration', 'Artifact', 'Layer', 'Type'], data.items.map(item => {
    const label = el('div');
    label.append(button(item.name, () => selectObject(item), 'link'));
    if (item.signature || item.inferred) label.append(el('small', (item.inferred ? 'Generated · ' : '') + (item.signature ?? '')));
    const artifact = screen && item.kind !== 'page' ? item.artifact + '.svc/' + item.name : item.artifact + '.' + item.artifactKind;
    return { cells: [label, artifact, statusLayer(item.layer), item.kind] };
  })), resultNavigation(data));
}

const stepKinds = ['client','projection','fragment','entity','plsql','plsvc','views','storage','ddlsource','test','documentation'];
const emptyStep = { name: '', component: '', kind: 'plsql', note: '', test: '', dependsOn: [] };
function blueprint() {
  state.blueprint ??= { title: '', summary: '', steps: [{ ...emptyStep }] };
  return state.blueprint;
}

function changeBlueprint(mutate) {
  state.planUndo = structuredClone(blueprint());
  mutate(blueprint());
  renderResults();
}

function addBlueprintStep(file) {
  const data = blueprint();
  const step = { ...emptyStep, name: file.name, component: file.component, kind: file.kind };
  state.planUndo = structuredClone(data);
  if (data.steps.length === 1 && !data.steps[0].name) data.steps[0] = step;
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

function renderBlueprintView() {
  const model = blueprint();
  const box = el('div', undefined, 'trace blueprint-form');
  box.append(el('h2', 'IFS change blueprint'), el('p', 'Plan the Cust changes and record how each outcome will be verified.'),
    planField('Title', model.title, text => { model.title = text; }, 120),
    planField('Objective', model.summary, text => { model.summary = text; }, 800, true));
  for (const [id, step] of model.steps.entries()) {
    const block = el('fieldset');
    const kind = choose('Artifact', stepKinds.map(x => [x, x]), step.kind);
    kind.input.addEventListener('change', () => { step.kind = kind.input.value; });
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
    block.append(el('legend', 'Step ' + (id + 1)), planField('Name', step.name, text => { step.name = text; }, 140),
      planField('Component', step.component, text => { step.component = text; }, 30), kind.label,
      planField('Change', step.note, text => { step.note = text; }, 800, true),
      planField('Acceptance test', step.test, text => { step.test = text; }, 800, true), prerequisites, remove);
    box.append(block);
  }
  const controls = el('div', undefined, 'row-actions');
  const add = button('Add step', () => changeBlueprint(plan => { plan.steps.push({ ...emptyStep, dependsOn: [] }); }));
  add.disabled = model.steps.length >= 40;
  const undo = button('Undo', () => { state.blueprint = state.planUndo; state.planUndo = undefined; renderResults(); });
  undo.disabled = !state.planUndo;
  const output = el('div');
  output.setAttribute('role', 'status');
  const review = button('Review blueprint', async () => {
    review.disabled = true;
    try {
      const result = await request('/api/blueprint', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ifs-token': state.info.token },
        body: JSON.stringify(model) });
      const findings = el('ul');
      for (const i of result.issues) findings.append(el('li', 'Step ' + (i.step + 1) + ' · ' + i.title + ' · ' + i.message));
      if (!result.issues.length) findings.append(el('li', 'No issues found by the blueprint checks.'));
      output.replaceChildren(findings, anchor('Open blueprint map', result.url, 'button primary'),
        anchor('Download blueprint map', result.url + '&export=1'));
    } catch (error) { output.replaceChildren(el('p', error.message)); }
    finally { review.disabled = false; }
  }, 'primary');
  controls.append(add, undo, review);
  box.append(controls, output);
  $('results').replaceChildren(box);
}

async function selectObject(item, release = state.release, options = {}) {
  const serial = ++state.detailRequest;
  state.focus = { id: item.id, release, kind: 'object' };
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
    const heading = el('div', undefined, 'detail-heading');
    const title = el('div');
    title.append(el('h2', item.name), el('p', item.kind + ' · ' + item.layer + ' · ' + item.path + ' · L' + item.line));
    if (item.signature) title.append(el('p', item.signature));
    heading.append(title, button('Close', closeDetail));
    const controls = el('div', undefined, 'controls');
    controls.append(button('Evidence', () => showSource(item.id, item.line, release)),
      button('Inspect file', () => selectArtifact(item.id, release)),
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
    area.append(direction.label, layer.label);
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
    root.replaceChildren(heading, controls, area);
    if (matchMedia('(max-width: 1060px)').matches) root.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (serial === state.detailRequest) root.replaceChildren(el('p', error.message, 'empty'), button('Close', closeDetail));
  } finally { if (serial === state.detailRequest) root.removeAttribute('aria-busy'); }
}

const executable = item => ['procedure', 'function'].includes(item.kind) &&
  (!item.artifactKind || ['plsql', 'plsvc', 'api', 'apy'].includes(item.artifactKind));

function openRoutine(item, release = state.release, append = false) {
  const entry = { id: item.id, line: item.line, name: item.name, release, selections: {} };
  const stack = append ? state.routineStack ?? [] : [];
  state.routineStack = [...stack, entry].slice(-12);
  setView('routine');
}

function routinePicker(box) {
  const label = el('label', 'Find a PL/SQL routine ');
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Package_API.Method';
  label.append(input);
  const rows = el('div', undefined, 'row-actions');
  box.append(label, rows);
  let timeout, serial = 0;
  input.addEventListener('input', () => {
    clearTimeout(timeout);
    const now = ++serial;
    const q = input.value.trim();
    if (q.length < 2) { rows.replaceChildren(); return; }
    timeout = setTimeout(async () => {
      try {
        const release = state.release;
        const data = await request(url('/api/symbols', { q, limit: 40 }, release));
        if (now !== serial) return;
        const list = data.items.filter(executable).slice(0, 12);
        rows.replaceChildren(...list.map(item => button(item.artifact + '.' + item.name + ' · ' + item.layer,
          () => openRoutine(item, release))));
        if (!list.length) rows.append(el('p', 'No executable routine matches.'));
      } catch (error) { if (now === serial) rows.replaceChildren(el('p', error.message)); }
    }, 200);
  });
}

async function renderRoutine(current) {
  const box = el('div', undefined, 'trace routine-view');
  box.append(el('h2', 'PL/SQL execution trace'));
  routinePicker(box);
  const entries = state.routineStack ?? [];
  const active = entries.at(-1);
  $('results').replaceChildren(box);
  if (!active) {
    box.append(el('p', 'Find a routine by name or select a procedure or function from the Objects view.'));
    return;
  }
  const crumbs = el('div', undefined, 'row-actions');
  entries.forEach((e, i) => crumbs.append(button(e.name + ' · L' + e.line, () => {
    state.routineStack = entries.slice(0, i + 1);
    renderResults();
  }, i === entries.length - 1 ? 'primary' : undefined)));
  box.append(crumbs);
  const data = await request(url('/api/routine', { id: active.id, line: active.line, select: JSON.stringify(active.selections) }, active.release));
  if (state.resultRequest !== current) return;
  const filters = choose('Steps', [['all', 'All effects'], ['call', 'Calls'], ['read', 'Reads'], ['write', 'Writes'],
    ['dynamic', 'Dynamic SQL'], ['error', 'Errors'], ['return', 'Returns']], state.traceEffect ?? 'all');
  const top = el('div', undefined, 'pagination');
  top.append(el('strong', data.routine.label), filters.label);
  box.append(top);
  const list = el('ol', undefined, 'routine-steps');
  const draw = () => {
    const select = filters.input.value;
    list.replaceChildren(...data.rows.filter(row => select === 'all' || row.kind === 'branch' || row.kind === 'loop' ||
      row.kind === select || (select === 'dynamic' && row.dynamic)).map(row => {
      const line = el('li', undefined, 'trace-depth-' + Math.min(row.depth, 6) + (!row.reachable ? ' unreachable' : ''));
      const content = el('div', undefined, 'row-actions');
      content.append(el('strong', row.kind), el('span', row.label),
        button('L' + row.line, () => showSource(active.id, row.line, active.release), 'link'));
      if (row.dynamic) content.append(el('small', row.textKnown === false ? 'Target depends on execution' : 'Dynamic SQL'));
      if (row.inLoop) content.append(el('small', 'In loop'));
      if (row.branches) {
        const branch = choose('Branch', row.branches.map((b, i) => [String(i), b.label]), String(row.branchIndex));
        branch.input.addEventListener('change', () => { active.selections[row.id] = Number(branch.input.value); renderResults(); });
        content.append(branch.label);
      }
      for (const target of row.targets ?? []) {
        const source = target.action === 'source';
        const caption = (source ? 'Source ' : 'Trace ') + target.name + ' · ' + target.layer + ' · L' + target.line +
          (target.inferred ? ' · inferred' : '');
        content.append(button(caption, () => {
          if (source) showSource(target.id, target.line, active.release);
          else openRoutine(target, active.release, true);
        }, 'link'));
      }
      line.append(content);
      return line;
    }));
  };
  filters.input.addEventListener('change', () => { state.traceEffect = filters.input.value; draw(); });
  draw();
  box.append(list);
  if (data.truncated) box.append(el('p', 'This source trace is bounded. Open the declaration for the surrounding code.'));
}

async function renderReplay(current) {
  const initialState = state.info.replay;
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
  const data = await request(url('/api/replay', { q: $('search').value, status: state.replayFilter, view: state.replayView, limit: 35, offset: state.offset }));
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
    controls.append(el('span', review.target + ' · ' + fmt(review.substantive) + ' baseline Cust scripts with content'), viewControl.label);
    const note = el('p', 'Use this review when enabling IFS Delivery Continuity. CDB files are permitted for traditional deliveries. Check which changes still need to be represented in the target schema.');
    const coverage = el('p', fmt(review.scanned) + ' CDB files inspected · ' + fmt(review.empty) +
      ' empty or comment-only · ' + fmt(review.incomplete) + ' requiring manual inspection');
    const rows = data.items.map(item => {
      const name = el('div', item.name);
      name.append(el('small', item.path));
      const actions = el('div', undefined, 'row-actions');
      if (item.inspection === 'substantive') actions.append(button('Baseline source', () => showSource(item.oldCust, item.oldCustLine, 0), 'link'));
      if (item.newCust != null) actions.append(button('Delivered source', () => showSource(item.newCust, item.newCustLine, 1), 'link'));
      return { cells: [name, item.inspection === 'substantive' ? 'Contains script content' : 'Check source (' + item.inspection + ')', item.status, actions] };
    });
    updateViewCount(data.total, 'scripts');
    area.replaceChildren(controls, note, coverage, fillTable(['Baseline Cust script', 'Inspection', 'Delivery', 'Sources'], rows), resultNavigation(data));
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
      return { cells: [name, item.status, editStatuses[item.state], proofs] };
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
    const finding = el('div', forecastLabel(item));
    if (item.reason) finding.append(el('small', item.reason));
    return { cells: [finding, name, status, proofs] };
  });
  area.replaceChildren(counts, summary, fillTable(['Forecast', 'Cust artifact', 'Observed evidence', 'Sources'], rows), resultNavigation(data));
}
