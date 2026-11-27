'use strict';

// Keep the search separate from the selected item. A file name can occur in both layers.
function indexPicker({ title, routine = false, release = state.release, selected, browseLabel, browseText, pick }) {
  const section = el('section', undefined, 'index-picker');
  const label = el('label', title);
  const input = el('input');
  input.type = 'search';
  input.placeholder = routine ? 'Package_API.Method' : 'Name or file path';
  label.append(input);
  const results = el('div', undefined, 'index-picker-results');
  results.hidden = true;
  const scope = choose('Component', [...$('component').options].map(o => [o.value, o.textContent]), '');
  if (release !== state.release) {
    scope.input.replaceChildren(option('', 'All components'));
    request(url('/api/components', {}, release)).then(items => {
      if (section.isConnected) scope.input.append(...items.map(c => option(c.name)));
    }).catch(() => {});
  }
  const layer = choose('Layer', [['', 'All layers'], ['Core', 'Core'], ['Cust', 'Cust']], '');
  const filters = el('div', undefined, 'index-picker-filters');
  const status = el('p', '', 'index-picker-status');
  status.setAttribute('role', 'status');
  const rows = el('div', undefined, 'index-picker-rows');
  const pages = el('div', undefined, 'row-actions');
  filters.append(scope.label, layer.label);
  results.append(filters, status, rows, pages);
  let offset = 0, serial = 0, timer;
  const revision = state.generation, selectedRelease = state.release;
  const current = n => serial === n && section.isConnected && state.generation === revision &&
    state.release === selectedRelease && !results.hidden;
  function search(delay = 0) {
    clearTimeout(timer);
    const n = ++serial;
    results.hidden = false;
    browse.setAttribute('aria-expanded', 'true');
    rows.replaceChildren(); pages.replaceChildren();
    status.textContent = 'Reading the index…';
    timer = setTimeout(async () => {
      if (!current(n)) return;
      try {
        const limit = 8;
        const data = await request(url(routine ? '/api/symbols' : '/api/search', {
          q: input.value.trim(), component: scope.input.value, layer: layer.input.value, offset, limit,
          ...(routine ? { routines: '1', preview: '1' } : {})
        }, release));
        if (!current(n)) return;
        const end = offset + data.items.length;
        status.textContent = data.items.length ? (offset + 1) + '–' + end +
          (Number.isInteger(data.total) ? ' of ' + fmt(data.total) : '') : 'No indexed matches. Try another component or layer.';
        for (const item of data.items) {
          const name = routine ? item.artifact + '.' + item.name : item.path.split('/').at(-1);
          const row = button(name, () => { if (current(n)) pick(item, release); }, 'link');
          row.append(el('small', [item.component, item.layer, item.path + (routine ? ' · L' + item.line : '')].join(' · ')));
          rows.append(row);
        }
        if (offset) pages.append(button('Previous', () => { offset = Math.max(0, offset - limit); search(); input.focus(); }));
        if (data.hasMore || end < data.total) pages.append(button('Next', () => { offset = end; search(); input.focus(); }));
      } catch (error) { if (current(n)) status.textContent = error.message; }
    }, delay);
  }
  function close() {
    ++serial; clearTimeout(timer); results.hidden = true; browse.setAttribute('aria-expanded', 'false');
  }
  const browse = button(browseText ?? browseLabel ?? (routine ? 'Browse routines' : 'Browse files'), () => {
    if (results.hidden) { offset = 0; search(); } else close();
  }, browseLabel && !browseText && !selected ? 'primary' : undefined);
  if (browseText && browseLabel) browse.setAttribute('aria-label', browseLabel);
  browse.setAttribute('aria-expanded', 'false');
  const controls = el('div', undefined, 'index-picker-input');
  if (browseLabel && !browseText) controls.append(browse, label);
  else controls.append(label, browse);
  section.append(controls);
  if (selected) section.append(el('p', 'Selected · ' + selected, 'index-picker-selected'));
  section.append(results);
  input.addEventListener('input', () => { offset = 0; search(180); });
  for (const control of [scope.input, layer.input]) control.addEventListener('change', () => { offset = 0; search(); });
  section.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !results.hidden) { event.stopPropagation(); close(); input.focus(); }
  });
  return section;
}

function indexedTraceExample({ kind, release = state.release, execution, describe, pick }) {
  const dependency = kind === 'dependency';
  const row = el('div', undefined, dependency ? 'dependency-example' : 'row-actions');
  row.hidden = !dependency;
  if (dependency) row.append(el('p', 'Finding an example in this release…'));
  const generation = state.generation, selectedRelease = state.release;
  const current = () => row.isConnected && generation === state.generation && selectedRelease === state.release;
  request(url('/api/trace-example', { kind, execution }, release)).then(({ example }) => {
    if (!current()) return;
    if (!example) {
      if (dependency) row.replaceChildren(el('p', 'No example is available. This release has no indexed cross-file reference with a source line.'));
      return;
    }
    const open = () => { if (current()) pick(example, release); };
    if (dependency) {
      const action = button('Try example', open, 'primary trace-example');
      const description = describe(example) + ' · ' + example.steps + (example.steps === 1 ? ' indexed reference' : ' indexed references');
      action.setAttribute('aria-description', description);
      row.replaceChildren(action, el('p', description));
    } else row.append(button('Try example · ' + describe(example), open, 'trace-example'));
    row.hidden = false;
  }).catch(() => {
    if (dependency && current()) row.replaceChildren(el('p', 'The example could not be loaded. Search or browse the artifacts below.'));
  });
  return row;
}
