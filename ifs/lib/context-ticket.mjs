import { changePage } from './change-history.mjs';

// Retain only the file IDs already published by the directory. Never retain comment bodies.
const directories = new WeakMap();
const scopeKey = ({ component = '', layer = 'all' }) => JSON.stringify([component, layer]);
export function rememberTicketDirectory(index, scope, cursor, page) {
  if (!directories.has(index)) directories.set(index, new Map());
  const scopes = directories.get(index), key = scopeKey(scope);
  if (!scopes.has(key)) {
    if (scopes.size >= 12) scopes.delete(scopes.keys().next().value);
    scopes.set(key, { through: 0, tickets: new Map(), skipped: 0 });
  }
  const entry = scopes.get(key);
  if ((cursor ?? 0) !== entry.through) return;
  for (const row of page.tickets) {
    if (!entry.tickets.has(row.ticket)) entry.tickets.set(row.ticket, new Set());
    const ids = entry.tickets.get(row.ticket);
    for (const id of row.files) ids.add(id);
  }
  entry.through = page.completedFiles;
  entry.skipped += page.unavailable + page.oversized + page.comparisonUnavailable;
}

const fileLimit = 4096, byteLimit = 128 * 1024 * 1024, maxFile = 2 * 1024 * 1024;

export async function findTicket(index, scope, seeds, read, signal) {
  const filter = { layer: scope.layer || 'all', component: scope.component };
  const files = index.files.filter(file => (!filter.component || file.component === filter.component) &&
    (filter.layer === 'all' || file.layer === filter.layer));
  const scopes = directories.get(index);
  const warm = scopes?.get(scopeKey(filter));
  const needle = scope.ticket.toUpperCase();
  const hints = new Set(seeds);
  // A narrower previous directory can prioritize the broader search, but never exclude other candidates.
  for (const directory of scopes?.values() ?? []) for (const id of directory.tickets.get(needle) ?? []) hints.add(id);
  const allowed = new Set(files.map(file => file.id));
  const rest = files.slice(warm?.through ?? 0);
  const ids = [...new Set([...[...hints].filter(id => allowed.has(id)), ...rest.filter(f => f.layer === 'Cust').map(f => f.id),
    ...rest.filter(f => f.layer !== 'Cust').map(f => f.id)])];
  const hits = [], matched = new Set(), notes = new Set();
  let visited = 0, bytes = 0, skipped = warm?.skipped ?? 0;
  async function verify(id) {
    signal.throwIfAborted();
    const size = index.files[id].bytes || 0;
    if (size > maxFile) return { skipped: 1 };
    const source = await read(index, id);
    if (source === null) return { skipped: 1 };
    if (!source.toUpperCase().includes(needle)) return { skipped: 0 };
    // Verify syntax, ticket equality, and Cust/Core occurrence subtraction using the directory's own matcher.
    const reader = (idx, other) => other === id ? source : read(idx, other);
    const result = await changePage(index, { ...filter, id, ticket: needle }, reader, () => !signal.aborted);
    signal.throwIfAborted();
    return { skipped: result.unavailable + result.comparisonUnavailable + result.oversized, result };
  }
  while (visited < ids.length && visited < fileLimit && matched.size < 32) {
    const batch = [];
    while (batch.length < Math.min(8, 32 - matched.size) && visited < ids.length && visited < fileLimit) {
      const id = ids[visited], size = index.files[id].bytes || 0;
      if (size <= maxFile && bytes + size > byteLimit) break;
      if (size <= maxFile) bytes += size;
      visited++;
      batch.push(id);
    }
    if (!batch.length) break;
    const results = await Promise.all(batch.map(verify));
    for (const { skipped: count, result } of results) {
      skipped += count;
      if (!result?.hits.length) continue;
      matched.add(result.hits[0].id);
      hits.push(...result.hits.slice(0, 3));
      if (result.next || result.hits.length > 3) notes.add('Showing up to three matching annotations per file.');
    }
  }
  if (visited < ids.length) notes.add('Ticket lookup stopped after ' + visited + ' of ' + ids.length +
    ' candidate files (limits: 4,096 files, 128 MiB, or 32 matching files).');
  if (skipped) notes.add(skipped + ' files or Core comparisons were unavailable or larger than 2 MiB during ticket lookup.');
  return { hits, matched, notes: [...notes] };
}
