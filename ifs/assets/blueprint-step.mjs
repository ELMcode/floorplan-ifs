import { draftKinds, planOnlyKinds, verificationBasis } from './blueprint-model.mjs';

const testTypes = [['pltst', 'PL/SQL unit test (.pltst)'], ['mkd', 'Test-A-Rest (.mkd)'], ['plsvt', 'PL/SQL service test (.plsvt)']];
const linkText = { matched: 'Matches the saved source', changed: 'Source changed since linking',
  unavailable: 'Source unavailable or moved', outdated: 'Source on disk differs from the index or is unreadable',
  release: 'Linked release unavailable' };

export function blueprintStepFields(step, ui) {
  const { el, button, choose, planField, request, url, selectArtifact, anchor, directory, changeBlueprint, current } = ui;
  const checks = new Map();
  const context = el('p');
  const refreshReport = () => {
    if (!step.report) { context.textContent = 'Not run'; return; }
    const history = verificationBasis(step) !== step.report.basis || [...checks.values()].some(state => state !== 'matched');
    context.textContent = (history ? 'Review the recorded result against the current step · ' : '') +
      'Manually reported ' + step.report.status + ' · ' + new Date(step.report.at).toLocaleString();
  };
  function componentField(label, value, write) {
    const control = planField(label, value, write, 30);
    control.querySelector('input').setAttribute('list', directory.id);
    return control;
  }
  const name = planField('Name', step.name, text => { step.name = text; refreshReport(); }, 140);
  const kind = choose('Artifact', draftKinds.map(value => [value, value === 'other' ? 'Other planned type…' : value]), step.kind);
  const layer = choose('Layer', [['Cust','Cust'],['Core','Core']], step.layer || 'Cust');
  const sourceSearches = [];
  const refreshTarget = () => { for (const search of sourceSearches) search(); refreshReport(); };
  const component = componentField('Component', step.component, text => { step.component = text.toUpperCase(); refreshTarget(); });
  const componentInput = component.querySelector('input');
  componentInput.disabled = kind.input.disabled = layer.input.disabled = Boolean(step.source);
  kind.input.addEventListener('change', () => { step.kind = kind.input.value; delete step.plannedKind; refreshTarget(); });
  layer.input.addEventListener('change', () => { step.layer = layer.input.value; refreshTarget(); });
  const target = el('section', undefined, 'blueprint-target');
  const testArea = el('details', undefined, 'blueprint-tests');
  testArea.append(el('summary', 'Test source and reported result · ' + (step.report?.status || 'not run')));
  testArea.open = Boolean(step.testSource || step.report);

  function linkedSource(key) {
    const link = step[key], isTest = key === 'testSource';
    const group = el('div', undefined, 'blueprint-linked');
    const address = el('code', [link.release, link.layer, link.path].join(' · '));
    const status = el('p', 'Checking linked source…'), actions = el('div', undefined, 'row-actions');
    checks.set(key, 'pending');
    request(url('/api/blueprint-source', { link: JSON.stringify(link) })).then(result => {
      if (!current()) return;
      checks.set(key, result.state);
      status.textContent = linkText[result.state];
      if (Number.isSafeInteger(result.id)) {
        const open = button('Inspect ' + (isTest ? 'test source' : 'artifact'), () => {
          if (current()) selectArtifact(result.id, result.release);
        });
        const map = anchor(isTest ? 'Test impact' : 'Artifact impact',
          url('/map', { id: result.id, direction: 'both', depth: 2, generation: ui.generation }, result.release));
        map.target = '_blank'; map.rel = 'noopener';
        actions.prepend(open, map);
      }
      refreshReport();
    }).catch(error => { if (current()) { status.textContent = error.message; checks.set(key, 'unavailable'); refreshReport(); } });
    actions.append(button(isTest ? 'Unlink test source' : 'Unlink artifact', () => changeBlueprint(() => { delete step[key]; })));
    group.append(address, status, actions);
    return group;
  }

  function filePicker(isTest) {
    const key = isTest ? 'testSource' : 'source';
    const panel = el('details', undefined, 'blueprint-picker');
    const action = step[key] ? 'Replace' : 'Choose';
    panel.append(el('summary', action + (isTest ? ' indexed test source' : ' indexed artifact') + ' · ' + ui.releaseLabel));
    let testComponent, testKind, testLayer;
    const results = el('div', undefined, 'blueprint-matches');
    const query = planField('Filter files by name or path', '', () => schedule(), 160);
    const input = query.querySelector('input');
    input.type = 'search';
    let sequence = 0, timer;
    function linkFile(link) {
      changeBlueprint(() => {
        step[key] = link;
        if (isTest) return;
        delete step.plannedPath;
        Object.assign(step, { component: link.component, kind: link.kind, layer: link.layer, targetRelease: link.release });
        if (!step.name.trim()) step.name = link.path.split('/').at(-1).slice(0, 140);
      });
    }
    function schedule() {
      clearTimeout(timer);
      const revision = ++sequence;
      results.replaceChildren();
      if (!panel.open) return;
      const selected = isTest ? testComponent.querySelector('input').value || step.component : step.component;
      if (!selected || ![...directory.options].some(item => item.value === selected.toUpperCase())) {
        results.textContent = 'Choose an indexed component from ' + ui.releaseLabel + ' to see files.';
        return;
      }
      results.textContent = 'Searching…';
      timer = setTimeout(async () => {
        if (!current() || sequence !== revision) return;
        try {
          const found = await request(url('/api/blueprint-files', { component: selected, q: input.value,
            kind: isTest ? testKind.input.value : step.kind, layer: isTest ? testLayer.input.value : (step.layer || 'Cust'),
            mode: isTest ? 'test' : 'artifact' }));
          if (!current() || sequence !== revision) return;
          const count = found.total ? 'Showing ' + found.items.length + ' of ' + found.total + ' indexed files' : 'No indexed files match.';
          results.replaceChildren(el('p', count));
          const list = el('ul');
          for (const link of found.items) {
            const item = el('li'), select = button(link.layer + ' · ' + link.path, () => linkFile(link), 'link');
            item.append(select); list.append(item);
          }
          if (found.items.length) results.append(list);
        } catch (error) { if (current() && sequence === revision) results.textContent = error.message; }
      }, 150);
    }
    if (isTest) {
      if (step.source && step.source.release === ui.releaseLabel) {
        const related = el('div', undefined, 'blueprint-matches');
        panel.append(related);
        let requested = false;
        panel.addEventListener('toggle', async () => {
          if (!panel.open || requested) return;
          requested = true;
          try {
            const found = await request(url('/api/blueprint-related-tests', { link: JSON.stringify(step.source) }));
            if (!current() || !found.total) return;
            related.append(el('p', 'Related test sources · ' + found.total));
            const items = el('ul');
            for (const { source, reason } of found.items) {
              const row = el('li');
              row.append(button([reason, source.layer, source.path].join(' · '), () => linkFile(source), 'link'));
              items.append(row);
            }
            related.append(items);
          } catch { requested = false; }
        });
      }
      testComponent = componentField('Test component', step.testSource?.component || step.component, schedule);
      testKind = choose('Test file type', testTypes, step.testSource?.kind || (['client','projection','fragment'].includes(step.kind) ? 'mkd' : 'pltst'));
      testLayer = choose('Test layer', [['','All layers'],['Cust','Cust'],['Core','Core']], step.testSource?.layer || '');
      testKind.input.addEventListener('change', schedule);
      testLayer.input.addEventListener('change', schedule);
      panel.append(testComponent, testKind.label, testLayer.label);
    }
    panel.append(query, results);
    panel.addEventListener('toggle', schedule);
    sourceSearches.push(schedule);
    return panel;
  }
  if (step.source) target.append(linkedSource('source'));
  else {
    const releases = [...new Set([...ui.releases, step.targetRelease].filter(Boolean))];
    const targetRelease = choose('Planned release', [['', 'Unspecified'], ...releases.map(label => [label, label])], step.targetRelease || '');
    targetRelease.input.addEventListener('change', () => { step.targetRelease = targetRelease.input.value; refreshReport(); });
    const plannedKind = planField('Planned file type', step.plannedKind || '', text => { step.plannedKind = text; refreshReport(); }, 60);
    plannedKind.hidden = step.kind !== 'other';
    kind.input.addEventListener('change', () => { plannedKind.hidden = step.kind !== 'other'; plannedKind.querySelector('input').value = ''; });
    target.append(targetRelease.label, plannedKind, planField('Planned file path (optional)', step.plannedPath || '', text => {
      step.plannedPath = text; refreshReport();
    }, 1024));
  }
  const artifactPicker = filePicker(false);
  artifactPicker.hidden = planOnlyKinds.includes(step.kind);
  kind.input.addEventListener('change', () => { artifactPicker.hidden = planOnlyKinds.includes(step.kind); });
  target.append(artifactPicker);
  const change = planField('Change', step.note, text => { step.note = text; refreshReport(); }, 800, true);
  const criteria = planField('Acceptance test · expected behavior', step.test, text => { step.test = text; refreshReport(); }, 800, true);
  if (step.testSource) testArea.append(linkedSource('testSource'));
  testArea.append(filePicker(true));
  const outcomes = [['','Not run'],['passed','Passed'],['failed','Failed'],['blocked','Blocked']];
  const outcome = choose('Manually reported outcome', outcomes, step.report?.status || '');
  outcome.input.addEventListener('change', () => changeBlueprint(() => {
    if (!outcome.input.value) delete step.report;
    else step.report = { status: outcome.input.value, evidence: step.report?.evidence || '',
      at: new Date().toISOString(), basis: verificationBasis(step) };
  }));
  testArea.append(outcome.label);
  if (step.report) {
    testArea.append(planField('Observed result or run reference', step.report.evidence, text => { step.report.evidence = text; }, 1600, true),
      button('Reconfirm reported result', () => changeBlueprint(() => {
        step.report.at = new Date().toISOString(); step.report.basis = verificationBasis(step);
      })));
  }
  refreshReport();
  testArea.append(context);
  const fields = el('div', undefined, 'blueprint-fields');
  fields.append(name, component, kind.label, layer.label);
  const columns = el('div', undefined, 'blueprint-columns');
  const implementation = el('div'), verification = el('div');
  implementation.append(target, change);
  verification.append(criteria, testArea);
  columns.append(implementation, verification);
  return [fields, columns];
}
