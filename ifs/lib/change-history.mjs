import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { contains } from './cache.mjs';
import { visitSourceComments } from './parse.mjs';

const execute = promisify(execFile);
const maxFileBytes = 2 * 1024 * 1024;
const maxBatchBytes = 8 * 1024 * 1024;
const resultLimit = 60;
const layerFiles = new WeakMap();
const pathsByIndex = new WeakMap();
const clean = value => value.replace(/[^\s<>()\[\],;]*@[^\s<>()\[\],;]+/gu, '[address removed]')
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
const ticketShape = /^(?=[\w.-]*\d)(?=[\w.-]*[a-z])[a-z\d][\w.-]{1,70}$/i;
const authorShape = /^[\p{L}][\p{L}\p{M}\d.'_-]{0,55}$/u;
const dateShape = /^(?:\d{6,8}|\d{1,4}[-./]\d{1,2}[-./]\d{1,4})$/;

function annotation(value) {
  const text = clean(value.slice(0, 512)).replace(/^\*\s*/, '').trim();
  const marker = /^\(\s*[-+](?:\s*[/]\s*[-+])?\s*\)\s*/.exec(text);
  const fields = text.slice(marker?.[0].length ?? 0).split(/\s+/, 3);
  const date = fields[0];
  const ticket = (fields[2] ?? '').split('(')[0].replace(/[,;:]$/, '');
  const positional = dateShape.test(date) && authorShape.test(fields[1] ?? '') && Boolean(fields[2]);
  const explicitTicket = /\b(?:ticket|issue|case)\s*[:=#]\s*([\w.-]{1,70})/i.exec(text)?.[1];
  const explicitAuthor = /\bauthor\s*[:=]\s*([\p{L}\p{M}\d.'_-]+(?: [\p{L}\p{M}.'_-]+){0,2})(?=\s*[,;|]|\s*$)/iu.exec(text)?.[1];
  const standardTicket = /\b[A-Z][A-Z\d]{1,15}-\d{1,10}\b/.exec(text)?.[0];
  if (!marker && !positional && !explicitTicket && !explicitAuthor && !standardTicket) return null;
  return {
    text: text.slice(0, 260),
    claimedDate: (positional || marker) && /^\d/.test(date) ? date.slice(0, 24) : undefined,
    claimedAuthor: ((positional || (marker && ticketShape.test(ticket))) && authorShape.test(fields[1] ?? '') ? fields[1] : explicitAuthor),
    ticket: ((positional || marker) && ticketShape.test(ticket) ? ticket : explicitTicket ?? standardTicket),
  };
}

export function changeComments(source, kind, { fromLine = 1, query = '', author, limit = resultLimit } = {}) {
  let previous = 0, line = 1, lastMatch = 0, nextLine = null;
  const hits = [];
  const needle = query.toLowerCase();
  visitSourceComments(source, kind, (start, end, token) => {
    if (nextLine !== null) return;
    for (let i = previous; i < start; i++) if (source.charCodeAt(i) === 10) line++;
    const closing = token === '/*' ? '*/' : token === '<!--' ? '-->' : '';
    const stop = closing && source.slice(end - closing.length, end) === closing ? end - closing.length : end;
    let position = start + token.length;
    while (position <= stop) {
      let lineEnd = position;
      while (lineEnd < stop && source.charCodeAt(lineEnd) !== 10) lineEnd++;
      if (line >= fromLine && line !== lastMatch) {
        const row = annotation(source.slice(position, Math.min(position + 640, lineEnd)).trim());
        if (row && (!author || row.claimedAuthor === author) && (!needle || row.text.toLowerCase().includes(needle))) {
          if (hits.length === limit) { nextLine = line; break; }
          hits.push({ line, ...row });
          lastMatch = line;
        }
      }
      if (lineEnd === stop) break;
      position = lineEnd + 1;
      line++;
    }
    previous = end;
  });
  return { hits, nextLine };
}

function scopedFiles(index, layer, component) {
  if (component) return (index.components.get(component) ?? []).map(id => index.files[id])
    .filter(file => layer === 'all' || file.layer === layer);
  if (layer === 'all') return index.files;
  if (!layerFiles.has(index)) layerFiles.set(index, new Map());
  const groups = layerFiles.get(index);
  if (!groups.has(layer)) groups.set(layer, index.files.filter(file => file.layer === layer));
  return groups.get(layer);
}

// Cursors identify positions in the selected generation, never filesystem paths.
export async function changePage(index, { id, cursor = 0, line = 1, query = '', author, layer = 'Cust', component }, readVerified, current) {
  const files = id === undefined ? scopedFiles(index, layer, component) : [index.files[id]];
  const hits = [];
  let visited = 0, unavailable = 0, oversized = 0, bytes = 0;
  const deadline = Date.now() + 1200;
  while (cursor < files.length && visited < 48 && (!visited || Date.now() < deadline) && current()) {
    const file = files[cursor], size = file.stamp?.size ?? 0;
    if (visited && bytes + Math.min(size, maxFileBytes) > maxBatchBytes) break;
    visited++;
    if (size > maxFileBytes) oversized++;
    else {
      bytes += size;
      const source = await readVerified(index, file.id);
      if (!current()) break;
      if (source === null) unavailable++;
      else if (source.length > maxFileBytes) oversized++;
      else {
        const page = changeComments(source, file.kind, { fromLine: line, query, author, limit: resultLimit - hits.length });
        hits.push(...page.hits.map(row => ({ id: file.id, path: clean(file.path), component: file.component, layer: file.layer, ...row })));
        if (page.nextLine) { line = page.nextLine; break; }
      }
    }
    cursor++;
    line = 1;
    if (hits.length >= resultLimit) break;
  }
  return { hits, totalFiles: files.length, completedFiles: Math.min(cursor, files.length), unavailable, oversized,
    next: cursor < files.length ? { cursor, line } : null };
}

export async function contributorPage(index, cursor, readVerified, current) {
  const { hits, ...coverage } = await changePage(index, cursor, readVerified, current);
  const authors = new Map();
  let unattributed = 0;
  for (const { claimedAuthor, id, component, layer } of hits) {
    if (!claimedAuthor) { unattributed++; continue; }
    if (!authors.has(claimedAuthor)) authors.set(claimedAuthor, { author: claimedAuthor, count: 0, files: new Set(), components: new Set(), layers: new Set() });
    const person = authors.get(claimedAuthor);
    person.count++; person.files.add(id); person.components.add(component); person.layers.add(layer);
  }
  return { ...coverage, authors: [...authors.values()].map(row => ({ ...row, files: [...row.files], components: [...row.components], layers: [...row.layers] })), unattributed };
}

// Stop at the configured source root. Skip linked metadata and external object stores.
async function repositoryFor(root, filename) {
  const target = filename ?? root;
  const physical = await realpath(target);
  if (path.relative(physical, target) || !contains(root, physical)) return null;
  for (let dir = filename ? path.dirname(physical) : root; contains(root, dir); dir = path.dirname(dir)) {
    const metadata = path.join(dir, '.git');
    let marker;
    try { marker = await lstat(metadata); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (marker) {
      if (!marker.isDirectory() || path.relative(metadata, await realpath(metadata))) return null;
      for (const part of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates']) {
        try { await lstat(path.join(metadata, part)); return null; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      return dir;
    }
    if (dir === root || dir === path.dirname(dir)) break;
  }
  return null;
}

async function gitExecutable(roots) {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const item of (process.env.PATH ?? '').split(path.delimiter).slice(0, 128)) {
    const directory = item.replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(directory) || /^[/\\]{2}/.test(directory) || roots.some(root => contains(root, directory))) continue;
    try {
      const filename = await realpath(path.join(directory, name));
      if (roots.some(root => contains(root, filename)) || !(await stat(filename)).isFile()) continue;
      await access(filename, constants.X_OK);
      return filename;
    } catch { /* Try the next installed executable. */ }
  }
  return null;
}

function indexedPaths(index, layer) {
  if (!pathsByIndex.has(index)) pathsByIndex.set(index, new Map());
  const layers = pathsByIndex.get(index);
  if (!layers.has(layer)) layers.set(layer, new Map((index.files ?? []).filter(f => f.layer === layer).map(f => [f.path, f])));
  return layers.get(layer);
}

function commitFiles(paths, prefix, byPath, component) {
  const indexed = [], unindexed = [], components = new Set();
  let matched = 0, indexedCount = 0;
  for (const relative of paths) {
    const name = prefix + relative, file = byPath.get(name);
    if (!file) {
      if (!component && unindexed.length < 25) unindexed.push({ path: clean(name) });
      continue;
    }
    indexedCount++;
    if (component && file.component !== component) continue;
    matched++;
    if (file.component) components.add(file.component);
    if (indexed.length < 25) indexed.push({ id: file.id, component: file.component, path: clean(file.path) });
  }
  return { paths: paths.length, indexedCount, matched, components: [...components].sort(),
    files: [...indexed, ...unindexed].slice(0, 25) };
}

async function localCommits(index, layer, filename, limit, component, signal) {
  const root = index.roots[layer];
  try {
    const repository = await repositoryFor(root, filename);
    if (!repository) return { status: 'no-repository', commits: [] };
    const git = await gitExecutable(Object.values(index.roots));
    if (!git) return { status: 'unavailable', commits: [] };
    const env = {};
    for (const key of ['Path', 'SystemRoot', 'WINDIR', 'LANG']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    if (process.platform !== 'win32') env.PATH = process.env.PATH;
    Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_PAGER: '', GIT_LITERAL_PATHSPECS: '1' });
    const args = ['--no-pager', '--git-dir', path.join(repository, '.git'), '--work-tree', repository,
      '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'core.fsmonitor=false',
      '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'protocol.allow=never', '-c', 'log.showSignature=false',
      'log', '--no-ext-diff', '--no-textconv', '--no-notes', '--no-decorate', '--no-show-signature',
      '--no-renames', '--no-color', '--encoding=UTF-8', '--max-count=' + (limit + 1), '-z',
      '--format=%x00%x00%H%x00%an%x00%aI%x00%s', '--full-diff', '--name-only', 'HEAD', '--'];
    if (filename) args.push(path.relative(repository, filename).split(path.sep).join('/'));
    const run = args => execute(git, args, { env, cwd: path.dirname(git), signal, timeout: 3500, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' });
    let stdout, pathCoverage = true;
    try { ({ stdout } = await run(args)); }
    catch (error) {
      if (signal?.aborted || (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && !error.killed)) throw error;
      pathCoverage = false;
      ({ stdout } = await run(args.map(arg => arg === '--name-only' ? '--no-patch' : arg)));
    }
    const values = stdout.split('\0');
    const commits = [];
    const relative = path.relative(root, repository).split(path.sep).join('/');
    const prefix = relative ? relative + '/' : '';
    for (let i = 0; i + 5 < values.length;) {
      if (values[i++] !== '' || values[i++] !== '') break;
      const [hash, name, date, subject] = values.slice(i, i + 4);
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) break;
      i += 4;
      const names = [];
      while (i < values.length && values[i] !== '') {
        names.push(names.length ? values[i] : values[i].replace(/^\n/, '')); i++;
      }
      commits.push({ commit: hash, author: clean(name).slice(0, 80), authorDate: clean(date).slice(0, 35), subject: clean(subject).slice(0, 200),
        ...commitFiles(names, prefix, indexedPaths(index, layer), component) });
    }
    const sample = commits.slice(0, limit);
    return { status: 'ready', sampled: sample.length, pathCoverage,
      commits: component ? sample.filter(c => c.matched) : sample, more: commits.length > limit };
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'unavailable' : 'unreadable', commits: [] };
  }
}

export function localFileHistory(index, id, signal) {
  const file = index.files[id], root = index.roots[file.layer];
  return localCommits(index, file.layer, path.join(root, file.path), 25, undefined, signal);
}

export async function localReleaseHistory(index, { layer: selected, component } = {}, signal) {
  const roots = await Promise.all(Object.keys(index.roots).filter(layer => !selected || selected === 'all' || layer === selected).map(async layer =>
    ({ layer, ...await localCommits(index, layer, undefined, 100, component, signal) })));
  return { roots };
}
