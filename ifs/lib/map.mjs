import { renderMap } from '../../skills/floorplan/scripts/lib/map-page.mjs';
import { componentSummary, impact, shortestPath } from './queries.mjs';
import { objectImpact, symbolRef } from './symbols.mjs';
import { componentFileMap } from './component-file-map.mjs';
import { verifiedFileTrail } from './file-trail.mjs';
import { mapArchitecture } from './map-layers.mjs';

const kinds = {
  call: 'call', 'local-call': 'call', 'generated-call': 'call', action: 'call', 'action-implementation': 'call',
  component: 'config', layers: 'config', overrides: 'config',
  read: 'data', write: 'data',
};
const front = new Set(['client', 'fragment', 'app', 'offline', 'lobbyelement']);
const database = new Set(['entity', 'enumeration', 'views', 'storage', 'ddlsource', 'dmlsource', 'cre', 'upg', 'cdb']);
const extension = new URL('../assets/ifs-map.js', import.meta.url);
const layersExtension = new URL('../assets/ifs-map-layers.js', import.meta.url);

function fileArchitecture(index, files, identify) {
  const records = files.map(file => [identify(file.id), file]);
  const pairs = files.flatMap(file => index.out[file.id].filter(edge => edge.kind === 'layers')
    .map(edge => ({ from: identify(file.id), to: identify(edge.target) })));
  return mapArchitecture(records, pairs);
}

function toLink(edges, identify) {
  const links = new Map();
  for (const edge of edges) {
    const a = identify(edge.source), b = identify(edge.target);
    if (a === b) continue;
    const k = kinds[edge.kind] ?? 'import';
    const key = a + '|' + b + '|' + k;
    const link = links.get(key) ?? { a, b, k, w: 0, labels: [], relations: {} };
    link.w++;
    link.relations[edge.kind] = (link.relations[edge.kind] ?? 0) + 1;
    const label = edge.kind + ': ' + edge.name + ' · L' + edge.line + (edge.inferred ? ' (inferred)' : '');
    if (link.labels.length < 8 && !link.labels.includes(label)) link.labels.push(label);
    links.set(key, link);
  }
  return [...links.values()];
}

function node(id, label, kind, summary, files, loc, projectionFiles) {
  return { id, parent: null, label, kind, summary, details: '', tags: [], paths: [], packages: [], hosts: [],
    stats: { files, loc, projectionFiles, repos: [] } };
}

export function renderIfsMap(index, release, generation, options) {
  const offline = options.export === '1';
  const items = {};
  const filesByNode = {};
  const linesByNode = {};
  let focus = options.id !== undefined ? index.files[options.id] : null;
  const home = '/?release=' + release;
  const componentHome = name => home + '&view=components&inspectComponent=' + encodeURIComponent(name);
  let nodes, links, summary, fileScope, architecture, flows = [], loc = 0, fileCount = 0, projectionFiles = 0;
  const mapLevel = options.ref !== undefined ? 'objects' : options.id !== undefined || options.level === 'files' ? 'files' : 'components';
  if (options.ref !== undefined) {
    const graph = objectImpact(index, options.ref, options);
    if (!graph) return null;
    focus = index.files[graph.nodes[0].id];
    const ids = new Map(graph.nodes.map((record, id) => [record.ref, 'n:object-' + id]));
    architecture = mapArchitecture(graph.nodes.map(record => [ids.get(record.ref), record]),
      graph.links.filter(edge => !edge.ambiguous && (edge.kind === 'overrides' || edge.kind === 'layers') &&
        edge.from === symbolRef(edge.source, edge.sourceMember) && edge.to === symbolRef(edge.target, edge.targetMember))
        .map(edge => ({ from: ids.get(edge.from), to: ids.get(edge.to) })));
    nodes = graph.nodes.map((record, id) => {
      const ref = ids.get(record.ref);
      items[ref] = home + '&view=objects&object=' + encodeURIComponent(record.ref) + '&generation=' + generation +
        '&execution=' + (options.execution === 'effective' ? 'effective' : 'source');
      filesByNode[ref] = record.id;
      linesByNode[ref] = record.line;
      return node('object-' + id, record.name, front.has(record.artifactKind) ? 'ui' : database.has(record.artifactKind) ? 'data' : 'api',
        record.kind + ' · ' + record.component + ' · ' + record.layer + ' · L' + record.line, 1,
        undefined, Number(record.artifactKind === 'projection'));
    });
    links = toLink(graph.links.map(e => ({ ...e, source: e.from, target: e.to })), id => ids.get(id));
    summary = graph.nodes[0].name + ' · ' + (options.execution === 'effective' ? 'effective with Cust' : 'source layer') +
      ' · ' + index.label + ' · depth ' + graph.depth +
      (graph.truncated ? ' · bounded view' : '');
    const fileIds = new Set(graph.nodes.map(n => n.id));
    fileCount = fileIds.size;
    for (const id of fileIds) {
      loc += index.files[id].lines;
      projectionFiles += Number(index.files[id].kind === 'projection');
    }
  } else if (options.id !== undefined) {
    const origin = index.files[options.id];
    if (!origin) return null;
    const trace = options.trail !== undefined ? verifiedFileTrail(index, origin.id, options.trail) :
      options.target === undefined ? null : shortestPath(index, options.id, options.target);
    if ((options.trail !== undefined || options.target !== undefined) && !trace) return null;
    const graph = trace ? { nodes: trace.nodes.map((id, distance) => ({ ...index.files[id], distance })), links: trace.links } :
      impact(index, options.id, options);
    const identify = id => 'n:artifact-' + id;
    architecture = fileArchitecture(index, graph.nodes, identify);
    nodes = graph.nodes.map(file => {
      loc += file.lines;
      projectionFiles += Number(file.kind === 'projection');
      items[identify(file.id)] = home + '&id=' + file.id + '&generation=' + generation;
      filesByNode[identify(file.id)] = file.id;
      const kind = front.has(file.kind) ? 'frontend' : database.has(file.kind) ? 'database' : 'backend';
      return node('artifact-' + file.id, file.path.split('/').pop(), kind,
        file.component + ' · ' + file.layer + (file.id === origin.id ? ' · focus' : ' · ' + file.distance + ' hops'), 1, file.lines, Number(file.kind === 'projection'));
    });
    links = toLink(graph.links, identify);
    summary = origin.name + ' · ' + origin.component + ' · ' + index.label +
      (trace?.steps ? ' · selected dependency path' : trace ? ' · shortest dependency path' : ' · ' + graph.direction + ' · depth ' + graph.depth) +
      (graph.truncated ? ' · bounded view, narrow the filters to inspect more' : '');
    fileCount = nodes.length;
    if (trace && trace.nodes.length > 1) flows = [{ id: 'ifs-path', title: 'Dependency path', description: 'Follow the resolved references.',
      steps: trace.nodes.map((id, i) => ({ ref: identify(id), title: index.files[id].name,
        note: i ? trace.steps?.[i - 1] ?? trace.links[i - 1].kind + ' · ' + trace.links[i - 1].name + ' · L' + trace.links[i - 1].line : 'Start here' })) }];
  } else if (options.level === 'files') {
    const scoped = componentFileMap(index, { ...options, mode: 'paged' });
    if (!scoped) return null;
    fileScope = scoped.scope;
    const identify = id => 'n:artifact-' + id;
    architecture = fileArchitecture(index, scoped.files, identify);
    nodes = scoped.files.map(file => {
      filesByNode[identify(file.id)] = file.id;
      items[identify(file.id)] = home + '&id=' + file.id + '&generation=' + generation;
      loc += file.lines;
      projectionFiles += Number(file.kind === 'projection');
      return node('artifact-' + file.id, file.path.split('/').pop(),
        front.has(file.kind) ? 'frontend' : database.has(file.kind) ? 'database' : 'backend',
        (offline ? [file.component, file.layer] : [file.component, file.layer, file.path]).join(' · '), 1, file.lines, Number(file.kind === 'projection'));
    });
    links = toLink(scoped.edges, identify);
    fileCount = nodes.length;
    summary = fileScope.component + ' · ' + (fileScope.total ? 'files ' + fileScope.start + '–' + fileScope.end + ' of ' + fileScope.total :
      'no matching files') + ' · ' + fileScope.neighbors + ' of ' + fileScope.neighborTotal + ' external neighbors';
  } else {
    const available = componentSummary(index);
    const chosen = options.component ? available.filter(c => c.name === options.component) :
      available.slice().sort((a, b) => b.cust - a.cust || b.core - a.core).slice(0, 42);
    if (!chosen.length) return null;
    const componentNames = new Set(chosen.map(c => c.name));
    if (options.component) {
      const neighbours = new Map();
      for (const id of index.components.get(options.component)) {
        for (const e of index.out[id]) {
          const target = index.files[e.target].component;
          if (target !== options.component) neighbours.set(target, (neighbours.get(target) ?? 0) + 1);
        }
        for (const e of index.incoming[id]) {
          const target = index.files[e.source].component;
          if (target !== options.component) neighbours.set(target, (neighbours.get(target) ?? 0) + 1);
        }
      }
      for (const [name] of [...neighbours].sort((a, b) => b[1] - a[1]).slice(0, 27)) componentNames.add(name);
    }
    const identify = id => 'n:component-' + index.files[id].component;
    nodes = available.filter(c => componentNames.has(c.name)).map(c => {
      items['n:component-' + c.name] = componentHome(c.name);
      fileCount += c.core + c.cust;
      let componentLines = 0, componentProjections = 0;
      for (const id of index.components.get(c.name)) {
        const file = index.files[id];
        componentLines += file.lines;
        componentProjections += Number(file.kind === 'projection');
      }
      loc += componentLines;
      projectionFiles += componentProjections;
      return node('component-' + c.name, c.name, c.cust ? 'feature' : 'backend',
        c.core + ' Core · ' + c.cust + ' Cust', c.core + c.cust, componentLines, componentProjections);
    });
    function* crossLinks() {
      for (const component of componentNames) for (const id of index.components.get(component)) {
        for (const edge of index.out[id]) if (componentNames.has(index.files[edge.target].component) &&
          (edge.kind === 'component' || index.files[id].layer === 'Cust' || options.component)) yield edge;
      }
    }
    links = toLink(crossLinks(), identify).sort((a, b) => b.w - a.w).slice(0, 115);
    summary = index.label + ' · ' + nodes.length + ' of ' + available.length + ' components · strongest ' + links.length + ' connections';
  }
  const graph = {
    schema: 'floorplan/graph@1',
    meta: { rootName: 'IFS Cloud', root: null, audience: 'developer', agent: 'none', repos: [],
      ifsMapLevel: mapLevel,
      counts: { files: fileCount, loc, projectionFiles, unassigned: 0 }, ...(offline ? { exported: { at: new Date().toISOString() } } : {
        flowScope: [generation, release, options.ref ?? options.id ?? options.component ?? 'overview', options.direction, options.depth,
          options.target, options.trail,
          ...(fileScope ? ['files', fileScope.page, options.layer, options.q, options.kinds, options.relations, options.neighbors] : [])].join('|') }) },
    project: { name: 'Floorplan for IFS Cloud', summary },
    nodes, files: [], routes: [], links, flows, tour: [],
    ...(offline ? {} : { ifs: { home: options.component ? componentHome(options.component) : home,
      items, filesByNode, linesByNode, focus: focus && { id: focus.id, component: focus.component,
        label: options.ref ? nodes[0].label : focus.path.split('/').at(-1),
        ...(options.ref && !options.ref.endsWith('/') ? { ref: options.ref, execution: options.execution || 'source' } : {}) },
      release, generation, label: index.label, component: fileScope?.component ?? options.component, layer: options.layer, fileScope, architecture } })
  };
  return renderMap(graph, { policy: offline ? 'export' : 'local',
    styles: offline ? [] : [new URL('../assets/ifs-map-source.css', import.meta.url), new URL('../assets/investigation-drawer.css', import.meta.url)],
    extensions: ['ui/05-theme.js', 'ui/10-glossary.js', 'ui/40-tour.js', ...(offline ? [] : [
      new URL('../assets/ifs-map-source.js', import.meta.url), new URL('../assets/ifs-map-walk.js', import.meta.url),
      new URL('../assets/ifs-map-neighbors.js', import.meta.url), ...(architecture ? [layersExtension] : []),
      new URL('../assets/ai-destination.js', import.meta.url), new URL('../assets/investigation-drawer.js', import.meta.url), extension,
      new URL('../assets/ifs-map-appearance.js', import.meta.url),
    ])] });
}
