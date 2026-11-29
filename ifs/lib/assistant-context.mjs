import { createHash } from 'node:crypto';
import { setImmediate as yieldTask } from 'node:timers/promises';
import { changePage, ticketQueryShape } from './change-history.mjs';
import { readSource as readIndexedSource } from './index.mjs';
import { findTicket } from './context-ticket.mjs';
import { decode, keyForMember } from './parse.mjs';
import { inLayer } from './queries.mjs';
import { dispatched, objectEdges } from './symbols.mjs';

const defaultLimit = 24;
const maxLimit = 60;
const maxTicketLocations = 12;
const maxDescriptorAnchors = 8;
const briefDirectionLimit = 8;
const nonnegativeInteger = value => (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) &&
  Number.isSafeInteger(Number(value)) && Number(value) >= 0;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function location(file, line, label) {
  if (!file || !positiveInteger(line)) return undefined;
  const path = file.path.replaceAll('\\', '/');
  if (/[:\x00-\x1f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) return undefined;
  return { layer: file.layer, path, line, label };
}

function relationName(file, member) {
  return member ? file.name + '.' + member.name : file.name;
}

function* interleave(first, second) {
  let a = first.next(), b = second.next();
  while (!a.done || !b.done) {
    if (!a.done) { yield a.value; a = first.next(); }
    if (!b.done) { yield b.value; b = second.next(); }
  }
}

function referenceLocation(index, edge, direction, sourceMember, targetMember) {
  const source = index.files[edge.source], target = index.files[edge.target];
  if (!source || !target) return undefined;
  const from = relationName(source, sourceMember), to = relationName(target, targetMember);
  const qualifiers = [edge.inferred && 'inferred', edge.ambiguous && 'possible overload', edge.runtimeDispatch && 'effective Cust dispatch']
    .filter(Boolean).join(', ');
  const label = from + ' → ' + edge.kind + (edge.name ? ' ' + edge.name : '') + ' → ' + to +
    (qualifiers ? ' (' + qualifiers + ')' : '');
  const occurrence = location(index.files[edge.evidence?.id ?? source.id], edge.evidence?.line ?? edge.line, label);
  if (!occurrence) return undefined;
  const related = location(target, targetMember?.line ?? target.line, to);
  return { ...occurrence, direction, ...(related && { related }) };
}

function member(file, key) {
  return key ? file?.members.find(candidate => keyForMember(candidate) === key) : undefined;
}

function* artifactReferences(index, edges, exact) {
  const seen = new Set();
  function* inDirection(direction) {
    for (const edge of edges) {
      if (edge.direction !== direction || (!exact && edge.kind === 'contains')) continue;
      const source = index.files[edge.source], target = index.files[edge.target];
      const targetKey = edge.to.slice(edge.to.indexOf('/') + 1);
      const row = referenceLocation(index, edge, direction, member(source, edge.sourceMember), member(target, targetKey));
      if (!row) continue;
      const key = JSON.stringify([direction, edge.from, edge.to, edge.kind, row.layer, row.path, row.line, row.label]);
      if (seen.has(key)) continue;
      seen.add(key);
      yield row;
    }
  }
  yield* interleave(inDirection('outgoing'), inDirection('incoming'));
}

function* componentReferences(index, files, component, execution, signal) {
  const effective = execution === 'effective';
  function* occurrences(scope, declared, direction) {
    const outgoing = direction === 'outgoing';
    for (const file of scope) {
      signal.throwIfAborted();
      for (const original of (outgoing ? index.out : index.incoming)[file.id]) {
        if ((original.kind === 'component') !== declared || original.effectiveOnly && !effective || (!declared && original.inferred)) continue;
        const edge = dispatched(index, original, effective);
        const source = index.files[edge.source], target = index.files[edge.target];
        if (!source || !target || source.component === target.component) continue;
        const row = referenceLocation(index, { ...edge, ambiguous: edge.targetMembers?.length > 1 }, direction,
          member(source, edge.sourceMember), member(target, edge.targetMember));
        if (row) yield row;
      }
      if (!declared || !outgoing) continue;
      // An unresolved declaration still has a source line in the selected component.
      for (const issue of index.issues?.[file.id] ?? []) {
        if (issue.kind !== 'component' || !['AMBIGUOUS', 'UNRESOLVED'].includes(issue.code)) continue;
        const state = issue.code === 'AMBIGUOUS' ? 'ambiguous target' : 'unresolved in index';
        const row = location(file, issue.line, component + ' → component ' + issue.name + ' (' + state + ')');
        if (row) yield { ...row, direction };
      }
    }
  }
  const descriptors = files.filter(file => file.kind === 'component');
  yield* interleave(occurrences(descriptors, true, 'outgoing'), occurrences(descriptors, true, 'incoming'));
  yield* interleave(occurrences(files, false, 'outgoing'), occurrences(files, false, 'incoming'));
}

async function readVerifiedSource(index, id) {
  const bytes = await readIndexedSource(index, id).catch(() => null);
  if (!bytes || createHash('sha256').update(bytes).digest('base64url') !== index.files[id].hash) return null;
  return decode(bytes);
}

function selectedTicketLocations(index, input, scope) {
  if (input === undefined || input === '') return [];
  const parts = typeof input === 'string' && input.length <= maxTicketLocations * 20 ? input.split(',') : [];
  if (!parts.length || parts.length > maxTicketLocations) invalid('Select up to twelve indexed ticket locations.');
  const unique = new Map();
  for (const part of parts) {
    if (!/^\d{1,9}:[1-9]\d{0,8}$/.test(part)) invalid('Select a valid indexed ticket location.');
    const [id, line] = part.split(':').map(Number);
    const file = index.files[id];
    if (!file || line > file.lines || !inLayer(index, file, scope.layer) || scope.component && file.component !== scope.component ||
      scope.id !== undefined && file.id !== scope.id) invalid('Reopen the ticket in the selected source scope.', 409);
    unique.set(id + ':' + line, { id, line });
  }
  return [...unique.values()];
}

async function ticketAnchors(index, scope, input, readSource, signal) {
  const selected = selectedTicketLocations(index, input, scope);
  const current = () => !signal.aborted;
  const read = async (idx, id) => {
    signal.throwIfAborted();
    const source = await readSource(idx, id);
    signal.throwIfAborted();
    return typeof source === 'string' ? source : null;
  };
  const query = { layer: scope.layer, component: scope.component, ticket: scope.ticket };
  let hits, notes = [], incomplete = false;
  if (selected.length) {
    const cached = new Map();
    const readSelected = (idx, id) => {
      if (!cached.has(id)) cached.set(id, read(idx, id));
      return cached.get(id);
    };
    hits = [];
    for (const { id, line } of selected) {
      const result = await changePage(index, { ...query, id, line }, readSelected, current);
      const hit = result.hits.find(candidate => candidate.line === line);
      if (!hit) invalid('The selected line no longer matches a verified ticket annotation. Reopen change history.', 409);
      hits.push(hit);
    }
    notes.push('This context contains the verified sample supplied by change history, up to twelve ticket annotation locations.');
  } else if (scope.id !== undefined) {
    const result = await changePage(index, { ...query, id: scope.id }, read, current);
    hits = result.hits;
    incomplete = Boolean(result.next || result.unavailable || result.oversized || result.comparisonUnavailable);
    if (incomplete) notes.push('Some annotations or source comparisons were outside the ticket lookup limits.');
  } else {
    ({ hits, notes } = await findTicket(index, scope, [], read, signal));
    incomplete = notes.length > 0;
  }
  if (!hits.length) notes.push('No verified ticket annotations matched the selected scope.');
  const anchors = hits.map(hit => {
    const origin = hit.origin === 'cust-difference' ? ' (Cust addition)' : hit.origin === 'cust-file' ? ' (Cust source)' : '';
    return location(index.files[hit.id], hit.line, 'Ticket ' + scope.ticket + ' annotation' + origin);
  }).filter(Boolean);
  return { anchors, notes, incomplete };
}

async function page(rows, offset, limit, signal) {
  const items = [];
  let total = 0;
  for (const row of rows) {
    signal.throwIfAborted();
    if (total >= offset && items.length < limit) items.push(row);
    total++;
    if (total % 512 === 0) await yieldTask(undefined, { signal });
  }
  const next = offset + items.length;
  return { items, total, ...(next < total && { nextOffset: next }) };
}

async function briefReferences(rows, signal) {
  const byDirection = { incoming: 0, outgoing: 0 };
  const examples = { incoming: [], outgoing: [] };
  const alternatives = { incoming: [], outgoing: [] };
  const seen = { incoming: new Set(), outgoing: new Set() };
  let total = 0;
  for (const row of rows) {
    signal.throwIfAborted();
    const { direction } = row;
    byDirection[direction]++;
    const selected = examples[direction];
    if (selected.length < briefDirectionLimit) {
      // Lead with distinct caller files and dependency destinations, then fill from other call sites.
      const neighbor = direction === 'incoming' ? row : row.related ?? row;
      const key = JSON.stringify([neighbor.layer, neighbor.path, direction === 'outgoing' && neighbor.label]);
      if (!seen[direction].has(key)) {
        seen[direction].add(key);
        selected.push(row);
      } else if (alternatives[direction].length < briefDirectionLimit) alternatives[direction].push(row);
    }
    if (++total % 512 === 0) await yieldTask(undefined, { signal });
  }
  const items = Object.keys(byDirection).flatMap(direction =>
    examples[direction].concat(alternatives[direction]).slice(0, briefDirectionLimit));
  return { items, total, byDirection };
}

export async function buildAssistantContext(index, options = {}, { release = 0, readSource = readVerifiedSource,
  signal = new AbortController().signal } = {}) {
  signal.throwIfAborted();
  const { ref, ticket, locations, execution = 'source' } = options;
  const requestedLayer = options.layer || 'all';
  const component = typeof options.component === 'string' ? options.component.trim().toUpperCase() : '';
  const id = options.id === undefined ? undefined : Number(options.id);
  if (options.id !== undefined && (!nonnegativeInteger(options.id) || !index.files[id])) invalid('Select a file in the active release.', 404);
  if (options.component && !index.components.has(component)) invalid('Select an indexed component.', 404);
  if (!['all', 'Core', 'Cust', 'touched'].includes(requestedLayer)) invalid('Select an indexed source layer.');
  if (!['source', 'baseline', 'effective'].includes(execution)) invalid('Select a valid layer resolution.');
  if (ticket !== undefined && (typeof ticket !== 'string' || !ticketQueryShape.test(ticket) || requestedLayer === 'touched' || ref !== undefined)) {
    invalid('Select a valid ticket and source layer.');
  }
  if (ticket === undefined && locations !== undefined) invalid('Select a ticket for the source locations.');
  const brief = options.brief === '1';
  if (options.brief !== undefined && (!brief || options.offset !== undefined || options.limit !== undefined)) {
    invalid('Request a brief context or select a context page.');
  }
  const offset = options.offset === undefined ? 0 : Number(options.offset);
  const limit = options.limit === undefined ? defaultLimit : Math.min(Number(options.limit), maxLimit);
  if (!nonnegativeInteger(offset) || options.offset !== undefined && !nonnegativeInteger(options.offset) ||
    !positiveInteger(limit) || options.limit !== undefined && !nonnegativeInteger(options.limit)) invalid('Select a valid context page.');

  const selection = { label: index.label, kind: 'repository', release, releaseLabel: index.label, layer: requestedLayer, execution };
  const roots = Object.entries(index.roots).map(([layer, path]) => ({ layer, path }));
  const notes = [];
  let anchors = [], references = [], incomplete = false;
  if (ticket !== undefined) {
    Object.assign(selection, { kind: 'ticket', label: 'Ticket ' + ticket, ticket, ...(component && { component }), ...(id !== undefined && { id }) });
    const file = index.files[id];
    if (file && (!inLayer(index, file, requestedLayer) || component && component !== file.component)) invalid('Select a file in the ticket scope.', 409);
    const result = await ticketAnchors(index, selection, locations, readSource, signal);
    ({ anchors, incomplete } = result);
    notes.push(...result.notes);
  } else if (id !== undefined || ref !== undefined) {
    if (ref !== undefined && (typeof ref !== 'string' || ref.length > 1024 || !/^\d+\//.test(ref))) invalid('Select a valid indexed declaration.');
    const result = objectEdges(index, ref ?? (id + '/'), 'both', execution);
    if (!result || id !== undefined && result.item.id !== id || component && result.item.component !== component) {
      invalid('Reopen the selected declaration in the active release.', 404);
    }
    const { item, edges } = result;
    const file = index.files[item.id];
    const exact = Boolean(item.member);
    Object.assign(selection, { kind: exact ? 'object' : 'artifact', label: exact ? item.name : file.path.split(/[\\/]/).at(-1),
      layer: item.layer, component: item.component, id: item.id, ...(exact && { ref: item.ref }) });
    if (options.line !== undefined) {
      const line = Number(options.line);
      if (!nonnegativeInteger(options.line) || !positiveInteger(line) || line > file.lines) invalid('Select a valid line in the indexed file.');
      if (line !== item.line) anchors.push(location(file, line, 'Selected source line'));
    }
    anchors.push(location(file, item.line, item.kind + ' ' + item.name + (item.inferred ? ' (inferred)' : '')));
    references = artifactReferences(index, edges, exact);
  } else {
    if (options.line !== undefined) invalid('Select a file for the source line.');
    const files = (component ? index.components.get(component).map(fileId => index.files[fileId]) : index.files)
      .filter(file => inLayer(index, file, requestedLayer));
    selection.artifactCount = files.length;
    selection.componentCount = new Set(files.map(file => file.component)).size;
    if (component) {
      Object.assign(selection, { kind: 'component', label: component, component });
      const descriptors = files.filter(file => file.kind === 'component');
      anchors = descriptors.slice(0, maxDescriptorAnchors).map(file => location(file, file.line, component + ' component descriptor'));
      if (descriptors.length > anchors.length) {
        incomplete = true;
        notes.push('Showing ' + anchors.length + ' of ' + descriptors.length + ' component descriptors.');
      }
      references = componentReferences(index, files, component, execution, signal);
    } else notes.push('Repository scope includes the configured roots and indexed artifact counts.');
  }

  const ticketScope = selection.kind === 'ticket';
  const { items, total, nextOffset, byDirection } = brief && !ticketScope ? await briefReferences(references, signal) :
    await page(ticketScope ? anchors : references, offset, brief ? maxTicketLocations : limit, signal);
  const coverage = { total, truncated: incomplete || (brief ? items.length < total : nextOffset !== undefined),
    ...(!brief && nextOffset !== undefined && { nextOffset }), ...(byDirection && { byDirection }),
    ...(notes.length && { note: notes.join(' ') }) };
  return { selection, roots, anchors: ticketScope ? items : anchors.filter(Boolean), references: ticketScope ? [] : items, coverage };
}
