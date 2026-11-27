import { setImmediate as yieldTask } from 'node:timers/promises';
import { coreCounterpart, ticketQueryShape } from './change-history.mjs';
import { findTicket } from './investigate-ticket.mjs';
import { inspectObject } from './symbols.mjs';
import { sourceDiff } from './diff.mjs';
import { inLayer } from './queries.mjs';
import { dbName } from './parse.mjs';

const stop = new Set(('the a an of for in and or is are was were has do does it its they them which what why how where ' +
  'could would about show find me explain this that these those file files release indexed code please ' +
  'le la les des du de un une en et ou a au aux est sont qui que quel quelle quels quelles comment pourquoi ' +
  'dans avec pour ce cet cette ces moi explique expliquer fichier fichiers ici il elle on sur').split(' '));
const lower = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
function terms(value) {
  return [...new Set((lower(value).match(/[a-z\d][a-z\d_$#-]*/g) ?? [])
    .filter(term => term.length > 1 && !stop.has(term)))].slice(0, 16);
}
function score(value, words) {
  if (!value || !words.length) return 0;
  const text = value.toLowerCase();
  let points = 0;
  for (const word of words) {
    if (text === word) points += 10;
    else if (text.includes(word)) points += 3;
  }
  return points;
}
function keepBest(list, row, limit) {
  if (list.length === limit && list.at(-1).score >= row.score) return;
  const at = list.findIndex(old => old.score < row.score);
  list.splice(at < 0 ? list.length : at, 0, row);
  if (list.length > limit) list.pop();
}
function invalid(message, status = 400) { throw Object.assign(new Error(message), { status }); }

export function investigationHistory(input = []) {
  if (!Array.isArray(input) || input.length > 8 || input.some(turn =>
    !turn || !['user','assistant'].includes(turn.role) || typeof turn.content !== 'string' || turn.content.length > 4000)) {
    invalid('Use at most eight conversation messages of 4,000 characters each.');
  }
  return input.map(({ role, content }) => ({ role, content }));
}

function context(index, options, question) {
  const id = options.id === undefined ? undefined : Number(options.id);
  if (id !== undefined && (!/^\d+$/.test(options.id) || !index.files[id])) invalid('Select a file in the active release.', 404);
  const component = options.component?.toUpperCase() || undefined;
  if (component && !index.components.has(component)) invalid('Select an indexed component.', 404);
  const layer = options.layer || undefined;
  if (layer && !['all','Core','Cust','touched'].includes(layer)) invalid('Select an indexed source layer.');
  const execution = options.execution || 'source';
  if (!['source','effective'].includes(execution)) invalid('Select a valid layer resolution.');
  const ticket = options.ticket ?? question.match(/\b[A-Z][A-Z\d]{1,15}-\d{1,10}\b/i)?.[0];
  if (ticket !== undefined && !ticketQueryShape.test(ticket)) invalid('Select a valid ticket.');
  if (options.ticket && layer === 'touched') invalid('Choose Core, Cust or all layers for change history.');
  let object;
  if (options.ref !== undefined) {
    if (options.ref.length > 1024) invalid('Select a valid declaration.');
    object = inspectObject(index, options.ref, { execution, limit: 8 });
    if (!object || id !== undefined && object.item.id !== id) invalid('Reopen the selected declaration.', 404);
  }
  const file = index.files[id ?? object?.item.id];
  const files = options.files?.split(',').map(value => /^\d+$/.test(value) ? Number(value) : -1) ?? [];
  if (files.length > 4 || files.some(fileId => !index.files[fileId])) invalid('Choose up to four files from this release.');
  const folder = options.folder;
  if (folder && (folder.length > 300 || /[\\:\x00-\x1f]/.test(folder) ||
      folder.split('/').some(part => !part || part === '.' || part === '..'))) invalid('Choose a folder from this release.');
  const scope = { kind: ticket ? 'ticket' : object?.item.member ? 'object' : file ? 'file' : component ? 'component' : 'release',
    label: ticket || object?.item.name || file?.name || component || index.label, release: Number(options.release ?? 0),
    releaseLabel: index.label, component, layer, ticket, id: file?.id, ref: options.ref, execution, files, folder };
  const locations = new Set();
  if (options.locations !== undefined) {
    const parts = options.locations.split(',');
    if (!ticket || parts.length > 12 || parts.some(p => !/^\d{1,9}:[1-9]\d{0,8}$/.test(p) || !index.files[Number(p.split(':')[0])])) {
      invalid('Select up to twelve indexed ticket locations.');
    }
    for (const part of parts) locations.add(Number(part.split(':')[0]));
  }
  return { scope, object, locations };
}

export async function buildInvestigation(index, options, { question = '', history = [], readSource, local = false, signal = new AbortController().signal }) {
  signal.throwIfAborted();
  const { scope, object, locations } = context(index, options, question);
  const notes = new Set(), found = new Set(), inspected = new Set(), rows = [], seenRows = new Set();
  const recent = history.filter(turn => turn.role === 'user').slice(-2).map(turn => turn.content).join(' ');
  const words = terms(question), previous = terms(recent).filter(term => !words.includes(term)).slice(0, 6);
  const attached = new Set(scope.files);
  if (scope.id !== undefined) attached.add(scope.id);
  const folderPrefix = scope.folder ? scope.folder.toLowerCase() + '/' : '';
  const inFolder = file => folderPrefix && file.path.toLowerCase().startsWith(folderPrefix);
  const eligible = file => inFolder(file) || ((!scope.component || file.component === scope.component) && inLayer(index, file, scope.layer) &&
    (!folderPrefix || scope.component || scope.layer));
  const add = (id, line, kind, text) => {
    const file = index.files[id];
    if (!file) return;
    const key = [id, line, kind, text].join('|');
    if (seenRows.has(key)) return;
    seenRows.add(key);
    rows.push({ artifact: id, line: line || 1, kind, text: text.slice(0, 700), file: file.path.split('/').at(-1),
      path: file.path, component: file.component, layer: file.layer });
  };
  async function read(idx, id) {
    signal.throwIfAborted(); inspected.add(id);
    const text = await readSource(idx, id);
    signal.throwIfAborted();
    return text;
  }
  let hits = [];
  if (scope.ticket) {
    const ticket = await findTicket(index, scope.layer === 'touched' ? { ...scope, layer: 'all' } : scope, locations, read, signal);
    for (const note of ticket.notes) notes.add(note);
    for (const id of ticket.matched) found.add(id);
    hits = ticket.hits;
    for (const hit of hits.filter((h, i) => i === hits.findIndex(x => x.id === h.id)).slice(0, 10)) {
      add(hit.id, hit.line, 'ticket', 'Ticket ' + scope.ticket + ' · ' + (hit.origin || 'source annotation') +
        (local ? ' · ' + hit.text : ''));
    }
  }
  if (object) {
    const { item } = object;
    add(item.id, item.line, 'declaration', item.kind + ' ' + item.name + ' in ' + item.artifact + ' · ' + scope.execution);
    for (const edge of object.items) {
      const peer = edge.other, name = node => node.artifact + (node.member ? '.' + node.name : '');
      const [from, to] = edge.direction === 'incoming' ? [peer, item] : [item, peer];
      add(edge.source, edge.line, 'relationship', name(from) + ' → ' + edge.kind + ' → ' + name(to) +
        (edge.ambiguous ? ' (possible overload)' : edge.inferred ? ' (inferred)' : ''));
    }
    if (object.total > object.items.length) notes.add('Showing up to eight relationships for the selected declaration.');
  }
  for (const id of attached) {
    const file = index.files[id];
    add(id, file.line, 'attachment', file.path + ' · ' + file.layer);
  }
  const ranked = [], ticketFiles = new Set(hits.map(h => h.id));
  const overview = !attached.size && !scope.ticket && !previous.length &&
    (!words.length || /\b(?:overview|architecture|summary|summari[sz]e|aperçu|résumé|résume|présente)\b/iu.test(question));
  const represented = new Set();
  let eligibleFiles = 0, folderFiles = 0;
  for (const file of index.files) {
    if (!(file.id % 256)) { await yieldTask(); signal.throwIfAborted(); }
    const inScope = eligible(file);
    if (inScope) eligibleFiles++;
    const inSelectedFolder = inFolder(file);
    if (inSelectedFolder) folderFiles++;
    if (!inScope && !words.length && !previous.length) continue;
    const anchor = attached.has(file.id) || ticketFiles.has(file.id);
    const packageName = file.kind === 'plsql' || file.kind === 'plsvc' ?
      dbName(file.name) + (file.kind === 'plsvc' ? '_SVC' : '_API') : '';
    const weight = score(file.name, words) * 4 + score(file.path, words) + score(file.component, words) * 2 +
      score(file.kind, words) + score(file.name, previous) + score(file.packages?.join(' '), words) * 2 + score(packageName, words) * 3;
    let best = 0;
    const members = [];
    for (const member of words.length || previous.length ? file.members : []) {
      const rank = score(member.name, words) * 3 + score(member.name, previous) + score(member.kind, words);
      if (rank) { best = Math.max(best, rank); keepBest(members, { member, score: rank }, 4); }
    }
    let diagnostic;
    if (words.length) for (const issue of index.issues[file.id]) {
      const rank = score(issue.code, words) + score(issue.name, words);
      if (rank && (!diagnostic || diagnostic.score < rank)) diagnostic = { issue, score: rank };
    }
    const group = scope.component ? file.kind : file.component;
    const overviewPriority = overview && inScope && !represented.has(group) ? 2 : 0;
    if (overviewPriority) represented.add(group);
    const total = weight + best + (diagnostic?.score ?? 0) + (anchor ? 18 : 0) + overviewPriority +
      (inSelectedFolder ? 6 : scope.kind === 'component' && inScope ? 2 : 0);
    if (total || (inScope && !words.length && !scope.ticket && !previous.length)) {
      found.add(file.id);
      keepBest(ranked, { file, members, diagnostic, score: total + (inScope ? 1 : 0) }, 12);
    }
  }
  if (folderPrefix && !folderFiles) invalid('Choose a folder from this release.', 404);
  if (found.size > ranked.length) notes.add('Showing the twelve highest-ranked artifacts.');
  const artifacts = ranked.slice(0, 8);
  const candidatesById = new Map([...attached].map(id => [id, index.files[id]]));
  for (const { file } of ranked) candidatesById.set(file.id, file);
  const compareLayers = scope.ticket || /diff|compar|chang|cust|override|modifi|écart/i.test(question);
  const counterparts = new Map();
  for (const { file, members } of artifacts) {
    add(file.id, file.line, 'artifact', file.kind + ' ' + file.name + ' · component ' + file.component);
    const line = hits.find(h => h.id === file.id)?.line;
    const owner = line && file.members.find(m => !m.reference && m.line <= line && m.endLine >= line);
    const declarations = members.length ? members.slice(0, 2).map(row => row.member) : owner ? [owner] :
      attached.has(file.id) || ticketFiles.has(file.id) ? file.members.filter(m => !m.reference).slice(0, 2) : [];
    for (const member of declarations) {
      add(file.id, member.line, 'declaration', member.kind + ' ' + member.name + ' in ' + file.name +
        (member.annotation ? ' @' + member.annotation : ''));
    }
    if (file.layer === 'Cust' && compareLayers) {
      const core = coreCounterpart(index, file);
      if (!core) continue;
      counterparts.set(file.id, core);
      const baseline = new Map();
      const key = m => [m.kind, m.name.toUpperCase(), m.signature, m.scope].join('|');
      for (const entry of core.members) if (!entry.reference) {
        const identity = key(entry);
        baseline.set(identity, baseline.has(identity) ? null : entry);
      }
      const changes = [];
      for (const member of file.members) {
        if (member.reference || member.usageOnly) continue;
        const peer = baseline.get(key(member));
        const description = peer === undefined ? 'declaration found only in the Cust file' :
          peer && peer.fingerprint && member.fingerprint && member.fingerprint !== peer.fingerprint ?
            'indexed body differs from Core ' + core.path.split('/').at(-1) : '';
        if (description) keepBest(changes, { member, peer, description, score: score(member.name, words) +
          (line && member.line <= line && member.endLine >= line ? 20 : 0) }, 3);
      }
      for (const { member, peer, description } of changes) {
        add(file.id, member.line, 'layer-comparison', member.kind + ' ' + member.name + ' · ' + description);
        if (peer) add(core.id, peer.line, 'layer-comparison', peer.kind + ' ' + peer.name + ' · Core counterpart for ' + file.path.split('/').at(-1));
      }
    }
  }
  const graph = [];
  for (const { file, diagnostic } of artifacts.slice(0, 6)) {
    for (const edges of [index.out[file.id], index.incoming[file.id]]) {
      const best = [];
      for (const edge of edges) {
        const from = index.files[edge.source], to = index.files[edge.target];
        const rank = score(edge.name, words) + score(edge.kind, words) + score(from.name, words) + score(to.name, words);
        keepBest(best, { edge, score: rank }, 2);
      }
      graph.push(...best);
    }
    const issue = diagnostic?.issue ?? index.issues[file.id][0];
    if (issue) add(file.id, issue.line, 'diagnostic', issue.code + ' ' + (issue.name ?? ''));
  }
  for (const { edge } of graph.sort((a,b) => b.score - a.score).slice(0, 10)) {
    add(edge.source, edge.line, 'relationship', index.files[edge.source].name + ' → ' + edge.kind + ' ' + edge.name +
      ' → ' + index.files[edge.target].name + (edge.inferred ? ' (inferred)' : ''));
  }
  for (const hit of hits) add(hit.id, hit.line, 'ticket', 'Ticket ' + scope.ticket + ' · ' + (hit.origin || 'source annotation') +
    (local ? ' · ' + hit.text : ''));
  const localRows = [];
  if (local) {
    let sourceBytes = 0, unreadable = 0;
    const memo = new Map();
    async function open(file) {
      if (memo.has(file.id)) return memo.get(file.id);
      let source = null;
      if ((file.bytes || 0) <= 2 * 1024 * 1024 && sourceBytes + (file.bytes || 0) <= 12 * 1024 * 1024) {
        sourceBytes += file.bytes || 0;
        source = await read(index, file.id);
      }
      if (source === null) unreadable++;
      memo.set(file.id, source);
      return source;
    }
    // If metadata found no candidate, inspect a bounded set for source-only identifiers or literals.
    const candidates = candidatesById.size ? [...candidatesById.values()] :
      !scope.ticket && words.length ? index.files.filter(eligible).slice(0, 96) : [];
    if (!ranked.length && candidates.length && candidates.length < eligibleFiles) notes.add('Source-only search sampled the first 96 files in scope.');
    let compared = 0;
    for (const file of candidates) {
      const text = await open(file);
      if (text === null) continue;
      const lines = text.split(/\r?\n/);
      const anchor = hits.find(hit => hit.id === file.id)?.line ??
        (object?.item.id === file.id ? object.item.line : undefined);
      const matches = [];
      for (let i = 0; i < lines.length; i++) {
        const rank = score(lines[i].slice(0, 4000), words);
        if (rank) keepBest(matches, { score: rank, line: i + 1 }, 2);
      }
      const line = anchor ?? matches[0]?.line ?? (ranked.length ? file.line : undefined);
      if (!line) continue;
      found.add(file.id);
      const excerpt = lines.slice(line - 1, line + 2).map(s => s.slice(0, 220)).join('\n').trim();
      if (excerpt) localRows.push([file.id, line, 'source', excerpt]);
      const core = counterparts.get(file.id);
      if (!core || compared >= 2) continue;
      const original = await open(core);
      if (original === null) continue;
      const diff = sourceDiff(original, text, undefined, undefined);
      compared++;
      for (const kind of ['remove','add']) {
        const row = diff.rows.find(r => r.kind === kind);
        if (row) localRows.push([kind === 'add' ? file.id : core.id, row.after ?? row.before, 'comparison',
          (kind === 'add' ? 'Cust addition · ' : 'Core removal · ') + row.text.slice(0, 350)]);
      }
      if (diff.clipped) notes.add('The Core/Cust comparison shows a window around the first change.');
    }
    if (unreadable) notes.add(unreadable + ' candidate sources exceeded the 2 MiB file / 12 MiB total limit or failed source verification.');
  }
  // Interleave local observations so a large ticket or file cannot hide all the source evidence.
  const indexedRows = rows.splice(0);
  for (const [id, line, kind, text] of localRows) add(id, line, kind, text);
  const privateRows = rows.splice(0), evidence = [];
  for (let i = 0; i < Math.max(indexedRows.length, privateRows.length); i++) {
    for (const row of [indexedRows[i], privateRows[i]]) if (row && evidence.length < 32) {
      evidence.push({ ...row, ref: 'E' + (evidence.length + 1) });
    }
  }
  if (privateRows.length + indexedRows.length > evidence.length) notes.add('Showing up to 32 evidence records.');
  const coverage = { indexedFiles: index.files.length, scopedFiles: eligibleFiles, matchedFiles: found.size,
    ...(scope.ticket && { ticketFiles: ticketFiles.size }),
    inspectedSources: inspected.size, limited: notes.size > 0, notes: [...notes] };
  if (scope.ticket && !hits.length) coverage.notes.push('No verified ticket annotations matched the searched scope.');
  return { scope, coverage, evidence, metadataOnly: !local };
}
