export const graphVersion = 1;
const sections = ['files', 'units', 'objects', 'relations', 'edges', 'components', 'findings', 'notes'];
const nodeSection = { u: 'units', o: 'objects', r: 'relations' };
const sourceLayers = new Set(['Core', 'Cust']);
const severities = new Set(['error', 'warning', 'info']);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string';
const index = (value, limit) => Number.isSafeInteger(value) && value >= 0 && value < limit;
const numbered = (value, prefix) => string(value) && /^[uor](?:0|[1-9]\d*)$/.test(value) && (!prefix || value[0] === prefix);
const sourceFile = (graph, value) => index(value, graph.files.length) ? graph.files[value] : null;

function graphNode(graph, id) {
  return numbered(id) ? graph[nodeSection[id[0]]][Number(id.slice(1))] ?? null : null;
}

function requireField(valid, name) {
  if (!valid) throw new Error('Invalid Dependency Map graph field ' + name + '.');
}

/** Validates the published v1 arrays and their positional identifiers before any review operation. */
export function validateDependencyGraph(graph) {
  if (!record(graph) || graph.version !== graphVersion) throw new Error('Expected a Dependency Map graph with version 1.');
  for (const name of sections) requireField(Array.isArray(graph[name]), name);
  requireField(record(graph.stats), 'stats');
  const node = id => Boolean(graphNode(graph, id));
  const file = id => Boolean(sourceFile(graph, id));
  const loc = value => record(value) && file(value.file) && Number.isSafeInteger(value.line) && value.line >= 0;
  const strings = value => Array.isArray(value) && value.every(string);
  const list = (value, callback) => Array.isArray(value) && value.every(callback);
  for (const [i, row] of graph.files.entries()) {
    requireField(record(row) && row.id === i && string(row.rel_path) && string(row.kind) &&
      string(row.component) && sourceLayers.has(row.root) &&
      (row.unit == null || (numbered(row.unit, 'u') && node(row.unit))), 'files[' + i + ']');
  }
  for (const [i, row] of graph.units.entries()) {
    requireField(record(row) && row.id === 'u' + i && string(row.name) && string(row.kind) &&
      string(row.component) && sourceLayers.has(row.origin) &&
      list(row.files, id => file(id) && graph.files[id].unit === row.id), 'units[' + i + ']');
  }
  for (const [i, row] of graph.objects.entries()) {
    requireField(record(row) && row.id === 'o' + i && string(row.name) && string(row.kind) && loc(row) &&
      numbered(row.unit, 'u') && node(row.unit) && (row.base == null || node(row.base)), 'objects[' + i + ']');
  }
  for (const [i, row] of graph.relations.entries()) {
    requireField(record(row) && row.id === 'r' + i && string(row.name) && ['table', 'view'].includes(row.kind) &&
      list(row.defs, def => loc(def) && string(def.how)), 'relations[' + i + ']');
  }
  for (const [i, row] of graph.edges.entries()) {
    requireField(record(row) && row.id === i && node(row.from) && node(row.to) && loc(row) && sourceLayers.has(row.layer) &&
      string(row.kind) && Number.isSafeInteger(row.count) && row.count > 0, 'edges[' + i + ']');
  }
  const componentNames = new Set();
  for (const [i, row] of graph.components.entries()) {
    requireField(record(row) && string(row.name) && !componentNames.has(row.name) && list(row.deploy_files, file) &&
      list(row.connections, item => loc(item) && sourceLayers.has(item.layer) && string(item.target) && string(item.kind)), 'components[' + i + ']');
    componentNames.add(row.name);
  }
  for (const [i, row] of graph.findings.entries()) {
    requireField(record(row) && row.id === 'f' + i && severities.has(row.severity) && string(row.rule) && string(row.title) && string(row.message) &&
      list(row.nodes, node) && list(row.edges, id => index(id, graph.edges.length)) && (row.location == null || loc(row.location)) &&
      list(row.evidence, trail => record(trail) && string(trail.title) && list(trail.steps, step => loc(step) && string(step.text))) &&
      (row.diff == null || (record(row.diff) && file(row.diff.new_file) && (row.diff.cust_file == null || file(row.diff.cust_file)) &&
        list(row.diff.lines, line => record(line) && string(line.op) && string(line.text)) && strings(row.diff.cust_code))), 'findings[' + i + ']');
  }
  requireField(strings(graph.notes), 'notes');
  return graph;
}

export function graphSummary(graph) {
  return { version: graph.version, ...Object.fromEntries(sections.slice(0, -1).map(section => [section, graph[section].length])),
    upgradeFindings: graph.findings.reduce((count, item) => count + Boolean(item.upgrade), 0), notes: graph.notes };
}

function paging({ limit, offset } = {}) {
  return { limit: index(Number(limit), 201) && Number(limit) > 0 ? Number(limit) : 50,
    offset: Number.isSafeInteger(Number(offset)) && Number(offset) >= 0 ? Number(offset) : 0 };
}

function outwardFile(info) {
  return { ref: 'file:' + info.id, section: 'files', name: info.rel_path.split(/[\\/]/).at(-1),
    path: info.rel_path, kind: info.kind, layer: info.root, component: info.component, unit: info.unit };
}

function outwardNode(graph, item) {
  const section = nodeSection[item.id[0]];
  if (section === 'units') return { ref: item.id, section, name: item.name, kind: item.kind, layer: item.origin, component: item.component };
  if (section === 'relations') return { ref: item.id, section, name: item.name, kind: item.kind, definitions: item.defs.length };
  const file = graph.files[item.file];
  return { ref: item.id, section, name: item.name, kind: item.kind, layer: file.root, component: file.component,
    path: file.rel_path, line: item.line, unit: item.unit, base: item.base, generated: item.generated };
}

function outwardComponent(item) {
  return { ref: 'component:' + item.name, section: 'components', name: item.name, kind: 'component',
    ...(item.has_core !== item.has_cust && { layer: item.has_core ? 'Core' : 'Cust' }), description: item.description };
}

export function searchDependencyGraph(graph, query, filters = {}) {
  const words = String(query ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const qualified = words.length === 1 && /^([a-z][\w$#]*)\.([a-z][\w$#]*)$/i.exec(words[0]);
  const packageKey = word => word.toLowerCase().replace(/_(?:api|svc)$/, '').replaceAll('_', '');
  const { limit, offset } = paging(filters);
  const items = [];
  let total = 0;
  for (const section of sections.slice(0, 6)) {
    if (section === 'edges' || (filters.section && section !== filters.section)) continue;
    for (const raw of graph[section]) {
      const item = section === 'files' ? outwardFile(raw) : section === 'components' ? outwardComponent(raw) : outwardNode(graph, raw);
      if (filters.layer && item.layer !== filters.layer) continue;
      if (filters.component && (item.component ?? item.name).toLowerCase() !== filters.component.toLowerCase()) continue;
      const search = [item.name, item.path, item.kind, item.component, item.ref].join(' ').toLowerCase();
      const owner = qualified && section === 'objects' ? graphNode(graph, raw.unit) : null;
      const qualifiedMatch = owner && ['package', 'plsvc'].includes(owner.kind) &&
        packageKey(owner.name) === packageKey(qualified[1]) && item.name.toLowerCase().startsWith(qualified[2]);
      if (!qualifiedMatch && words.some(word => !search.includes(word))) continue;
      if (total++ >= offset && items.length < limit) items.push(item);
    }
  }
  return { items, total, offset };
}

export function inspectDependencyNode(graph, reference, filters = {}) {
  const { limit, offset } = paging(filters);
  const id = String(reference ?? '');
  const rawNode = graphNode(graph, id);
  const file = id.startsWith('file:') && /^file:\d+$/.test(id) ? sourceFile(graph, Number(id.slice(5))) : null;
  const component = id.startsWith('component:') ? graph.components.find(item => item.name === id.slice(10)) : null;
  const item = rawNode ? outwardNode(graph, rawNode) : file ? outwardFile(file) : component ? outwardComponent(component) : null;
  if (!item) return null;
  const belongs = value => {
    if (rawNode) return value === id;
    const entity = graphNode(graph, value);
    if (!entity) return false;
    if (value[0] === 'r') return entity.defs.some(def => file ? def.file === file.id : graph.files[def.file].component === component.name);
    if (value[0] === 'o') return file ? entity.file === file.id : graph.files[entity.file].component === component.name;
    return file ? entity.id === file.unit : entity.component === component.name;
  };
  const items = [];
  let total = 0;
  for (const edge of graph.edges) {
    if (filters.kind && edge.kind !== filters.kind) continue;
    const from = belongs(edge.from), to = belongs(edge.to);
    if (!(from && filters.direction !== 'incoming') && !(to && filters.direction !== 'outgoing')) continue;
    if (total++ >= offset && items.length < limit) {
      items.push({ ...edge, direction: from && to ? 'both' : from ? 'outgoing' : 'incoming',
        fromNode: outwardNode(graph, graphNode(graph, edge.from)), toNode: outwardNode(graph, graphNode(graph, edge.to)),
        path: graph.files[edge.file].rel_path });
    }
  }
  const locations = rawNode && id[0] === 'r' ? rawNode.defs.map(def => ({ ...def, source: outwardFile(graph.files[def.file]) })) :
    rawNode && id[0] === 'u' ? rawNode.files.map(key => outwardFile(graph.files[key])) :
      component ? component.deploy_files.map(key => outwardFile(graph.files[key])) : [];
  const connections = component ? component.connections.map(connection => ({ ...connection,
    source: outwardFile(graph.files[connection.file]),
    targetRef: graph.components.some(node => node.name === connection.target) ? 'component:' + connection.target : null })) : [];
  return { item, locations, connections, items, total, offset };
}

export function dependencyFindings(graph, filters = {}) {
  const { limit, offset } = paging(filters);
  const items = [];
  let total = 0;
  for (const finding of graph.findings) {
    if (filters.severity && finding.severity !== filters.severity || filters.rule && finding.rule !== filters.rule ||
      filters.cust && !finding.involves_cust || filters.upgrade && !finding.upgrade) continue;
    if (total++ >= offset && items.length < limit) {
      const { id, rule, title, severity, location, upgrade, involves_cust } = finding;
      items.push({ id, rule, title, severity, location, upgrade, involves_cust,
        path: location ? graph.files[location.file].rel_path : null });
    }
  }
  return { items, total, offset };
}

export function dependencyFinding(graph, reference) {
  const ref = String(reference ?? '');
  if (!/^f(?:0|[1-9]\d*)$/.test(ref)) return null;
  const finding = graph.findings[Number(ref.slice(1))];
  if (!finding) return null;
  const location = finding.location;
  return { ...finding, ...(location && { source: outwardFile(graph.files[location.file]) }),
    linkedNodes: finding.nodes.map(id => outwardNode(graph, graphNode(graph, id))),
    evidence: finding.evidence.map(trail => ({ ...trail,
      steps: trail.steps.map(step => ({ ...step, source: outwardFile(graph.files[step.file]) })) })) };
}

