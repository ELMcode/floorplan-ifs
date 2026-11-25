import { dependencyFinding, dependencyFindings, graphSummary, inspectDependencyNode, searchDependencyGraph,
  validateDependencyGraph } from './graph-model.mjs';

const el = id => document.getElementById(id);
const maxSize = 384 * 1024 * 1024;
const pageSize = 30;
let graph;
let mode = 'nodes';
let offset = 0;
let loading = 0;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text).slice(0, 8000);
  return node;
}

function button(label, handle, className = 'btn soft') {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', handle);
  return node;
}

function itemButton(label, meta, action) {
  const node = button(label, action, 'item-button');
  if (meta) node.append(element('small', meta, 'item-meta'));
  const row = element('li');
  row.append(node);
  return row;
}

function status(message, isError = false) {
  el('load-status').textContent = message;
  el('load-status').classList.toggle('error', isError);
}

function pager(container, total, current, callback) {
  container.replaceChildren();
  if (!total) return;
  const previous = button('Previous', () => callback(Math.max(0, current - pageSize)));
  previous.disabled = current === 0;
  const following = button('Next', () => callback(current + pageSize));
  following.disabled = current + pageSize >= total;
  container.append(previous, element('span', (current + 1) + '–' + Math.min(total, current + pageSize) + ' of ' + total), following);
}

function renderList() {
  if (!graph) return;
  const data = mode === 'nodes' ? searchDependencyGraph(graph, el('graph-search').value, { section: el('graph-section').value, limit: pageSize, offset }) :
    dependencyFindings(graph, { severity: el('graph-severity').value, cust: el('graph-cust').checked, limit: pageSize, offset });
  el('matches').replaceChildren(...data.items.map(item => mode === 'nodes' ?
    itemButton(item.name, [item.ref, item.kind, item.component, item.path].filter(Boolean).join(' · '), () => selectNode(item.ref)) :
    itemButton(item.title, [item.severity, item.path, item.location?.line].filter(Boolean).join(' · '), () => selectFinding(item.id))));
  if (!data.total) el('matches').append(element('li', 'No matching entries.'));
  pager(el('results-pager'), data.total, offset, next => { offset = next; renderList(); });
}

function nodeLink(item) {
  return button(item.name, () => selectNode(item.ref));
}

function selectNode(ref, current = 0, direction = '') {
  const data = inspectDependencyNode(graph, ref, { limit: pageSize, offset: current, direction });
  if (!data) return;
  const detail = el('selected-detail');
  const { item } = data;
  detail.replaceChildren(element('h2', item.name), element('p', [item.ref, item.kind, item.layer, item.component].filter(Boolean).join(' · ')));
  if (item.path) detail.append(element('p', item.path + (item.line ? ':' + item.line : ''), 'item-meta'));
  if (item.description) detail.append(element('p', item.description));
  if (item.base) {
    const row = element('p', 'Base ');
    row.append(button(item.base, () => selectNode(item.base)));
    detail.append(row);
  }
  if (data.locations.length) {
    const list = element('ul', undefined, 'result-list');
    list.append(...data.locations.slice(0, 100).map(location => {
      const source = location.source ?? location;
      return itemButton(source.path, [location.how, location.line].filter(Boolean).join(' · '), () => selectNode(source.ref));
    }));
    const group = element('details');
    group.append(element('summary', 'Source locations (' + data.locations.length + ')'), list);
    detail.append(group);
  }
  if (data.connections.length) {
    const group = element('details');
    const list = element('ul', undefined, 'result-list');
    for (const connection of data.connections.slice(0, 100)) {
      const row = element('li');
      if (connection.targetRef) row.append(button(connection.target, () => selectNode(connection.targetRef)));
      else row.append(element('span', connection.target));
      row.append(element('p', connection.kind + ' · ' + connection.layer + ' · ' + connection.source.path + ':' + connection.line, 'item-meta'));
      list.append(row);
    }
    group.append(element('summary', 'Component connections (' + data.connections.length + ')'), list);
    detail.append(group);
  }
  const select = element('select');
  select.setAttribute('aria-label', 'Dependency direction');
  for (const [value, label] of [['', 'All links'], ['incoming', 'Incoming'], ['outgoing', 'Outgoing']]) {
    const option = element('option', label);
    option.value = value;
    select.append(option);
  }
  select.value = direction;
  select.addEventListener('change', () => selectNode(ref, 0, select.value));
  detail.append(element('h3', 'Dependencies'), select);
  const links = element('ul', undefined, 'result-list');
  for (const edge of data.items) {
    const row = element('li', undefined, 'edge-row');
    row.append(nodeLink(edge.fromNode), element('span', ' → ' + (edge.floorplan_kind || edge.kind) + ' → ', 'link-kind'), nodeLink(edge.toNode),
      element('p', edge.path + ':' + edge.line, 'item-meta'));
    links.append(row);
  }
  if (!data.total) links.append(element('li', 'No dependency links.'));
  const controls = element('div', undefined, 'pager');
  pager(controls, data.total, current, next => selectNode(ref, next, direction));
  detail.append(links, controls);
}

function selectFinding(id) {
  const finding = dependencyFinding(graph, id);
  if (!finding) return;
  const detail = el('selected-detail');
  detail.replaceChildren(element('h2', finding.title), element('p', finding.rule + ' · ' + finding.severity, 'item-meta'),
    element('p', finding.message));
  if (finding.source) detail.append(button(finding.source.path + ':' + finding.location.line, () => selectNode(finding.source.ref)));
  for (const item of finding.linkedNodes.slice(0, 100)) detail.append(nodeLink(item));
  for (const trail of finding.evidence.slice(0, 30)) {
    const list = element('ul', undefined, 'trace-evidence');
    for (const entry of trail.steps.slice(0, 100)) {
      const item = element('li');
      item.append(button(entry.source.path + ':' + entry.line, () => selectNode(entry.source.ref)), element('pre', entry.text));
      if (entry.note) item.append(element('p', entry.note));
      list.append(item);
    }
    const evidence = element('details');
    evidence.append(element('summary', trail.title), list);
    detail.append(evidence);
  }
  if (finding.suggestion && typeof finding.suggestion.summary === 'string') {
    detail.append(element('h3', 'Suggested follow-up'), element('p', finding.suggestion.summary));
    if (typeof finding.suggestion.snippet === 'string') detail.append(element('pre', finding.suggestion.snippet));
  }
  if (finding.diff?.lines.length) {
    const diff = element('details');
    diff.append(element('summary', 'Published diff'), element('pre', finding.diff.lines.slice(0, 200).map(line => line.op + ' ' + line.text).join('\n')));
    detail.append(diff);
  }
}

function switchMode(next) {
  mode = next;
  offset = 0;
  const nodes = next === 'nodes';
  for (const key of ['nodes', 'findings']) {
    el(key + '-mode').className = 'btn ' + (mode === key ? 'primary' : 'soft');
    el(key + '-mode').setAttribute('aria-pressed', String(mode === key));
  }
  el('list-title').textContent = nodes ? 'Search graph nodes' : 'Filter findings';
  for (const key of ['search', 'section']) el(key + '-field').hidden = !nodes;
  for (const key of ['severity', 'cust']) el(key + '-field').hidden = nodes;
  renderList();
}

async function openGraph(read, name) {
  const current = ++loading;
  status('Validating ' + name + '…');
  try {
    const next = validateDependencyGraph(await read());
    if (current !== loading) return;
    graph = next;
    const counts = graphSummary(graph);
    el('graph-totals').replaceChildren(...Object.entries(counts).filter(([key, value]) => key !== 'version' && typeof value === 'number')
      .map(([key, value]) => {
        const part = element('div');
        part.append(element('dt', key === 'upgradeFindings' ? 'upgrade findings' : key), element('dd', value.toLocaleString()));
        return part;
      }));
    el('workspace').hidden = false;
    el('selected-detail').replaceChildren(element('p', 'Select a graph node or finding.'));
    status(name + ' · graph version ' + graph.version);
    switchMode('nodes');
  } catch (error) {
    if (current === loading) status(error.message || 'Could not open this graph.', true);
  }
}

el('graph-file').addEventListener('change', () => {
  const file = el('graph-file').files[0];
  if (!file) return;
  openGraph(async () => {
    if (file.size > maxSize) throw new Error('Choose a graph of at most 384 MiB.');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
  }, file.name);
});
el('nodes-mode').addEventListener('click', () => switchMode('nodes'));
el('findings-mode').addEventListener('click', () => switchMode('findings'));
el('graph-filters').addEventListener('submit', event => {
  event.preventDefault();
  offset = 0;
  renderList();
});
const preload = new URLSearchParams(location.search).get('preloaded');
if (preload) openGraph(async () => {
  const response = await fetch('/graph-exchange-data?' + new URLSearchParams({ key: preload }));
  if (!response.ok) throw new Error('The preloaded local graph is unavailable.');
  return response.json();
}, 'Local graph');
