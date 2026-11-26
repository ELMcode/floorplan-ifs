import { parseArtifact } from './parse.mjs';
import { listIssues, searchArtifacts } from './queries.mjs';

const maxDescriptors = 12;
const maxDescriptorBytes = 1024 * 1024;
const sourceFile = ({ id, path, layer }) => ({ id, path, layer });
const componentKey = value => (value ?? '').trim().toUpperCase();

function countLayer(totals, file) {
  totals[file.layer === 'Cust' ? 'cust' : 'core']++;
}

function paged(items, { offset, limit }) {
  return { total: items.length, offset, items: items.slice(offset, offset + limit) };
}

async function declaredConnections(index, files, options, load) {
  const descriptors = files.filter(file => file.kind === 'component').sort((a, b) =>
    a.layer.localeCompare(b.layer, 'en') || a.id - b.id);
  const selected = descriptors.filter(file => file.bytes <= maxDescriptorBytes).slice(0, maxDescriptors);
  let unavailable = 0;
  const results = await Promise.all(selected.map(async file => {
    const text = await load(index, file.id);
    if (text == null) { unavailable++; return []; }
    const descriptor = parseArtifact(file.path, file.kind, file.layer, Buffer.from(text));
    return descriptor.refs.filter(ref => ref.kind === 'component').map(ref => {
      const component = componentKey(ref.name);
      return { component, type: componentKey(ref.qualifier), line: ref.line,
        source: sourceFile(file), indexed: index.components.has(component) };
    });
  }));
  return { ...paged(results.flat(), options), unavailable, omitted: descriptors.length - selected.length };
}

function sourceReferences(index, component, files, options) {
  const outgoing = options.section === 'uses';
  const edges = outgoing ? index.out : index.incoming;
  const groups = new Map(), occurrences = [];
  let total = 0;
  for (const file of files) for (const edge of edges[file.id]) {
    if (edge.kind === 'component' || edge.inferred || !Number.isSafeInteger(edge.line) || edge.line < 1) continue;
    const source = index.files[edge.source], target = index.files[edge.target];
    const peer = (outgoing ? target : source).component;
    if (peer === component || source.kind === 'component') continue;
    if (options.peer) {
      if (peer !== options.peer || total++ < options.offset || occurrences.length >= options.limit) continue;
      occurrences.push({ source: sourceFile(source), target: sourceFile(target), line: edge.line, kind: edge.kind, name: edge.name });
    } else {
      if (!groups.has(peer)) groups.set(peer, { component: peer, core: 0, cust: 0 });
      countLayer(groups.get(peer), source);
    }
  }
  if (options.peer) return { total, offset: options.offset, items: occurrences };
  return paged([...groups.values()].sort((a, b) => a.component.localeCompare(b.component, 'en')), options);
}

function artifactTypes(files) {
  const kinds = new Map();
  for (const file of files) {
    if (!kinds.has(file.kind)) kinds.set(file.kind, { kind: file.kind, core: 0, cust: 0 });
    countLayer(kinds.get(file.kind), file);
  }
  return [...kinds.values()].sort((a, b) => a.kind.localeCompare(b.kind, 'en'));
}

export async function componentDetail(index, options, load, review) {
  const component = componentKey(options.component);
  const ids = index.components.get(component);
  if (!ids) return null;
  const files = ids.map(id => index.files[id]);
  const result = { component, core: 0, cust: 0 };
  for (const file of files) countLayer(result, file);
  const offset = Number(options.offset);
  const page = {
    section: options.section || 'connections',
    offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
    limit: Math.max(1, Math.min(50, Number.parseInt(options.limit, 10) || 20)),
  };
  switch (page.section) {
    case 'connections': return { ...result, ...await declaredConnections(index, files, page, load) };
    case 'uses':
    case 'used-by': return { ...result, ...sourceReferences(index, component, files, { ...page, peer: componentKey(options.peer) }) };
    case 'artifacts': return { ...result, ...(options.kind
      ? searchArtifacts(index, { ...page, component, kind: options.kind }) : { kinds: artifactTypes(files) }) };
    case 'findings': return { ...result, ...listIssues(index, { ...page, component, layer: 'all', withIssueIndex: '1' }, review) };
    default: return null;
  }
}
