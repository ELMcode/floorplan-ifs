'use strict';

const componentDetailTabs = [
  ['connections', 'Connections'], ['uses', 'Uses'], ['used-by', 'Used by'], ['artifacts', 'Artifacts'], ['findings', 'Findings'],
];

function selectComponent(component, description, release = state.release) {
  const frame = beginInspection({ kind: 'component', component, title: component, description, release });
  loadComponentDetails(frame);
}

function loadComponentDetails(frame) {
  const { component, description, release } = frame;
  frame.componentTabs ??= {};
  const heading = el('header', undefined, 'inspection-heading');
  heading.append(el('p', state.info.releases[release].label, 'inspection-path'), el('h2', component));
  if (description) heading.append(el('p', description));
  const actions = el('div', undefined, 'controls');
  actions.append(anchor('Component map', url('/map', { component }, release)),
    anchor('Open file map', url('/map', { component, level: 'files', mode: 'continuous' }, release)),
    anchor('View change history', url('/', { view: 'change-history', component }, release)),
    button('Ask about this component', () => window.ifsInvestigation.open({ release, generation: state.generation, component, label: component })));
  const groups = componentDetailTabs.map(([section, name]) => {
    const panel = el('section');
    let activated = false;
    const load = () => {
      if (activated) return;
      activated = true;
      const filter = frame.componentTabs[section] ??= { offset: 0 };
      renderComponentSection(frame, section, panel, filter);
    };
    return { name, panel, load };
  });
  $('detail').replaceChildren(inspectorNavigation(), heading, actions, inspectionTabs(groups, frame, 'Component details'));
}

function componentEvidence(source, line, release) {
  const link = button(source.path + ' · L' + line, () => showSource(source.id, line, release), 'link');
  link.setAttribute('aria-label', 'Open ' + source.layer + ' ' + source.path + ', line ' + line);
  return link;
}

function componentContext(data, section, release) {
  const name = { component: data.component, indexed: true };
  const links = data.items.slice(0, 6).map(item => {
    const peer = { component: item.component, indexed: item.indexed !== false };
    const inbound = section === 'used-by';
    return { from: inbound ? peer : name, to: inbound ? name : peer,
      label: section === 'connections' ? 'Declared ' + item.type : 'Indexed file references',
      ...(item.source && { evidence: componentEvidence(item.source, item.line, release) }) };
  });
  const draw = node => {
    const card = el('div', undefined, 'focused-node');
    card.append(node.indexed ? button(node.component, () => selectComponent(node.component, undefined, release), 'link') :
      el('span', node.component), ...(node.indexed ? [] : [el('small', 'Outside the index')]));
    return card;
  };
  return focusedGraph('Component context', links, [], draw);
}

function componentTable(label, columns, cells, compact = false) {
  const table = fillTable(columns, cells.map(row => ({ cells: row })));
  if (!compact) table.setAttribute('data-layout', 'records');
  table.tabIndex = 0;
  table.setAttribute('role', 'region');
  table.setAttribute('aria-label', label);
  return table;
}

async function renderComponentSection(frame, section, panel, filter) {
  const current = (panel.componentRequest ?? 0) + 1;
  panel.componentRequest = current;
  const { component, release } = frame;
  const setFilter = change => {
    const next = { ...filter, ...change };
    frame.componentTabs[section] = next;
    renderComponentSection(frame, section, panel, next);
  };
  panel.setAttribute('aria-busy', 'true');
  if (!panel.childElementCount) panel.append(el('p', 'Loading component details…', 'inspection-empty'));
  try {
    const data = await request(url('/api/component-detail', { component, section, ...filter }, release));
    if (state.focus !== frame || panel.componentRequest !== current) return;
    const rows = componentSectionContent(data, frame, section, filter, setFilter);
    if (data.total > 0 && (data.offset > 0 || data.items.length < data.total)) {
      const page = el('div', undefined, 'row-actions more');
      if (data.offset > 0) page.append(button('Previous', () => setFilter({ offset: Math.max(0, data.offset - 20) })));
      if (data.offset + data.items.length < data.total) page.append(button('Next', () => setFilter({ offset: data.offset + data.items.length })));
      if (page.childElementCount) rows.push(page);
    }
    const focusPage = panel.contains(document.activeElement);
    panel.replaceChildren(...rows);
    if (focusPage) panel.focus();
  } catch (error) {
    if (state.focus !== frame || panel.componentRequest !== current) return;
    const message = el('p', error.message, 'inspection-empty');
    message.setAttribute('role', 'alert');
    panel.replaceChildren(message);
  } finally {
    if (panel.componentRequest === current) panel.removeAttribute('aria-busy');
  }
}

function componentSectionContent(data, { release }, section, filter, setFilter) {
  const rows = [];
  if (section === 'connections') {
    if (data.unavailable) rows.push(el('p', fmt(data.unavailable) + ' deployment descriptor(s) changed or became unavailable. Reindex to verify them.', 'inspection-empty'));
    if (data.omitted) rows.push(el('p', fmt(data.omitted) + ' deployment descriptor(s) exceed the review limits.', 'inspection-empty'));
    if (data.items.length) rows.push(componentContext(data, section, release),
      componentTable('Declared deployment connections', ['Connected component', 'Type', 'Layer', 'Source'],
      data.items.map(item => [item.indexed ? button(item.component, () => selectComponent(item.component, undefined, release), 'link') :
        item.component + ' · outside the index', item.type, statusLayer(item.source.layer), componentEvidence(item.source, item.line, release)])));
    else rows.push(el('p', data.unavailable || data.omitted ? 'No verified deployment connections in this view.' :
      'No deployment connections declared in indexed deploy.ini files.', 'inspection-empty'));
    return rows;
  }

  if (section === 'uses' || section === 'used-by') {
    const outgoing = section === 'uses';
    rows.push(el('p', 'Direct source references resolved by the index.', 'inspection-empty'));
    if (filter.peer) {
      rows.push(button('Back to component links', () => setFilter({ peer: undefined, offset: filter.groupOffset }), 'link'));
      if (data.items.length) rows.push(componentTable('References involving ' + filter.peer, ['Source', 'Layer', 'Reference', 'Target file'],
        data.items.map(item => [componentEvidence(item.source, item.line, release), statusLayer(item.source.layer),
          [item.kind, item.name].filter(Boolean).join(' · '), button(item.target.path, () => selectArtifact(item.target.id, release), 'link')])));
    } else if (data.items.length) {
      rows.push(componentContext(data, section, release),
        componentTable(outgoing ? 'Referenced components' : 'Referencing components', ['Component', 'Core source', 'Cust source', 'Evidence'],
        data.items.map(item => [button(item.component, () => selectComponent(item.component, undefined, release), 'link'), fmt(item.core), fmt(item.cust),
          button('References ' + (outgoing ? 'to ' : 'from ') + item.component,
            () => setFilter({ peer: item.component, groupOffset: filter.offset, offset: 0 }), 'link')])));
    }
    if (!data.items.length) rows.push(el('p', 'No resolved source references in this direction.', 'inspection-empty'));
    return rows;
  }

  if (section === 'artifacts') {
    if (filter.kind) {
      rows.push(button('Back to artifact types', () => setFilter({ kind: undefined, offset: 0 }), 'link'));
      if (data.items.length) rows.push(componentTable(filter.kind + ' artifacts', ['Artifact', 'Layer', 'Path'],
        data.items.map(file => [button(file.name, () => selectArtifact(file.id, release), 'link'), statusLayer(file.layer), file.path])));
      else rows.push(el('p', 'No artifacts of this type.', 'inspection-empty'));
    } else rows.push(componentTable('Component artifact types', ['Type', 'Core files', 'Cust files'],
      data.kinds.map(item => [button(item.kind === 'component' ? 'deploy.ini' : item.kind, () => setFilter({ kind: item.kind, offset: 0 }), 'link'),
        fmt(item.core), fmt(item.cust)]), true));
    return rows;
  }

  return data.items.length ? [componentTable('Component findings', ['Finding', 'Artifact', 'Layer', 'Evidence'],
    data.items.map(item => [findingLabel(item, release), item.path, statusLayer(item.layer), componentEvidence(item, item.line, release)]))] :
    [el('p', 'No open findings in this component.', 'inspection-empty')];
}
