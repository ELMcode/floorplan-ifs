import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { dbName, folded, keyForMember, kindOf, parseArtifact } from './parse.mjs';
import { cacheDirectory, contains, loadCache, stamp } from './cache.mjs';
import { analyzeDependencies } from './diagnostics.mjs';
import { buildOracleModel } from './oracle-model.mjs';

const IGNORED = new Set(['.git', '.svn', '.hg', '.idea', '.vscode', 'node_modules']);
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const codeKey = (value) => value.toUpperCase();
const primary = { plsql: ['entity', 'utility', 'enumeration'], plsvc: ['projection', 'fragment'],
  views: ['entity', 'utility'], storage: ['entity', 'utility'], rdf: ['report'], pltst: ['plsql', 'plsvc'] };
const runtimePackage = /^(?:DBMS_|UTL_|OWA_|APEX_|STANDARD$)/i;
const someSymbol = 1;
const flags = { entityset: 2, singleton: 2, entity: 4, query: 4, virtual: 4, structure: 4, action: 8, function: 8 };

function collect(map, key, value) {
  let values = map.get(key);
  if (!values) map.set(key, values = []);
  values.push(value);
}

async function checkedRoot(configured) {
  if (typeof configured !== 'string' || !configured.trim()) throw new Error('Each release needs a Core directory.');
  const resolved = await fs.realpath(configured);
  if (!(await fs.stat(resolved)).isDirectory()) throw new Error('An IFS input is not a directory.');
  return resolved;
}

export async function prepareCache(directory, config) {
  const roots = [];
  for (const release of config) {
    roots.push(await checkedRoot(release.core));
    if (release.cust) roots.push(await checkedRoot(release.cust));
  }
  return cacheDirectory(directory, roots);
}

async function discover(root, layer, stats, report) {
  const pending = [''];
  const result = [];
  for (let relative; (relative = pending.pop()) !== undefined;) {
    let entries;
    try { entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }); }
    catch (error) {
      if (!relative) throw error;
      report(layer, relative, error.code);
      continue;
    }
    for (const entry of entries) {
      if (IGNORED.has(entry.name.toLowerCase())) continue;
      const file = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink()) { stats.skippedLinks++; continue; }
      if (entry.isDirectory()) pending.push(file);
      if (entry.isFile()) {
        stats.discovered++;
        const kind = kindOf(file);
        if (kind) result.push({ path: file, kind, layer });
      }
    }
  }
  return result.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

async function readArtifact(root, record) {
  const file = path.join(root, record.path);
  const resolved = await fs.realpath(file);
  if (!contains(root, resolved)) throw Object.assign(new Error('Outside the source root'), { code: 'OUTSIDE_ROOT' });
  const handle = await fs.open(resolved, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw Object.assign(new Error('Not a regular file'), { code: 'NOT_A_FILE' });
    if (stats.size > MAX_SOURCE_BYTES) throw Object.assign(new Error('File exceeds size limit'), { code: 'SIZE_LIMIT' });
    const bytes = Buffer.allocUnsafe(stats.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset !== stats.size || after.size !== stats.size || after.mtimeMs !== stats.mtimeMs || after.ctimeMs !== stats.ctimeMs) {
      throw Object.assign(new Error('File changed during indexing'), { code: 'SOURCE_CHANGED' });
    }
    return { bytes, stat: after };
  } finally { await handle.close(); }
}

function wire(files) {
  const named = new Map();
  const packages = new Map();
  const relations = new Map();
  const generatedModels = new Map();
  const componentMap = new Map();
  const out = files.map(() => []);
  const incoming = files.map(() => []);
  const { generated, issues } = buildOracleModel(files);
  for (const [name, candidates] of generated) for (const entry of candidates) {
    const method = name.split('.').at(-1);
    files[entry.id].members.push({ kind: 'generated-method', name: method, line: entry.line,
      signature: entry.signature, inferred: true, attribute: entry.attribute });
  }
  const links = (source, target, ref) => {
    if (source.id === target && ref.kind !== 'include' && (!ref.sourceMember || !ref.targetMember)) return;
    const edge = { source: source.id, target, ...ref };
    out[source.id].push(edge);
    incoming[target].push(edge);
  };
  const knownSymbols = [];
  const declarations = [];
  function symbols(id) {
    if (knownSymbols[id]) return knownSymbols[id];
    const map = new Map();
    for (const member of files[id].members) {
      const key = codeKey(member.name);
      map.set(key, (map.get(key) ?? 0) | someSymbol | (flags[member.kind] ?? 0));
    }
    return (knownSymbols[id] = map);
  }
  function objects(id, name, kinds) {
    if (!declarations[id]) {
      const byName = new Map();
      for (const item of files[id].members) if (!item.reference) collect(byName, codeKey(item.name), item);
      declarations[id] = byName;
    }
    const matches = (declarations[id].get(codeKey(name)) ?? []).filter(m => !kinds || kinds.includes(m.kind));
    const bodies = matches.filter(m => !m.declaration);
    return bodies.length ? bodies : matches;
  }
  for (const f of files) {
    collect(named, f.kind + ':' + codeKey(f.name), f.id);
    collect(componentMap, f.component, f.id);
    if (['entity', 'utility', 'projection'].includes(f.kind)) collect(generatedModels, folded(f.name), f.id);
    if (f.kind === 'plsql' || f.kind === 'plsvc' || f.kind === 'api' || f.kind === 'apy') {
      for (const name of new Set([...f.packages, dbName(f.name) + (f.kind === 'plsvc' ? '_SVC' : '_API')])) {
        collect(packages, codeKey(name), f.id);
        collect(packages, folded(name) + ':folded', f.id);
      }
    }
    for (const name of new Set([...f.relations, ...f.members.filter(m => m.kind === 'relation').map(m => m.name),
      ...(f.oracle?.relations ?? []).map(relation => relation.name)])) collect(relations, codeKey(name), f.id);
  }
  const visible = (source, id) => source.layer === 'Cust' || files[id].layer === 'Core';
  function resolve(source, ids, component, onlyCore = false) {
    let candidates = ids.filter(id => visible(source, id) && (!onlyCore || files[id].layer === 'Core'));
    if (component) candidates = candidates.filter(id => files[id].component === component);
    else if (candidates.some(id => files[id].component === source.component)) candidates = candidates.filter(id => files[id].component === source.component);
    if (source.layer === 'Cust' && !onlyCore) {
      const customUnits = new Set(candidates.filter(id => files[id].layer === 'Cust').map(id => unitKey(files[id])));
      candidates = candidates.filter(id => files[id].layer === 'Cust' || !customUnits.has(unitKey(files[id])));
    }
    return candidates;
  }
  const byName = (kind, name) => named.get(kind + ':' + codeKey(name)) ?? [];
  function diagnostic(file, code, ref, candidates = []) {
    issues[file.id].push({ code, kind: ref.kind, name: ref.name, line: ref.line, ...(candidates.length ? { candidates } : {}) });
  }
  function connect(file, ref, matches, missing = true) {
    if (matches.length === 1) {
      const id = matches[0];
      const kinds = { binding: ['entityset', 'singleton', 'entity', 'query', 'virtual', 'structure'], action: ['action', 'function'],
        call: ['procedure', 'function'], 'local-call': ['procedure', 'function'], read: ['relation'], write: ['relation'],
        'ui-use': ['command', 'group', 'list', 'selector', 'dialog', 'assistant'] }[ref.kind];
      const name = ref.kind === 'call' ? ref.name.split('.').at(-1) : ref.name;
      const members = kinds ? objects(id, name, kinds).map(keyForMember) : [];
      links(file, id, { ...ref, ...(members.length === 1 ? { targetMember: members[0] } :
        members.length > 1 ? { targetMembers: members.slice(0, 20) } : {}) });
    }
    else if (matches.length > 1) diagnostic(file, 'AMBIGUOUS', ref, matches.slice(0, 20));
    else if (missing) diagnostic(file, 'UNRESOLVED', ref);
    return matches;
  }

  // Establish layer, implementation and include edges before resolving names scoped to consumers.
  for (const file of files) {
    if (file.declaredLayer && !['BASE', 'EXT', codeKey(file.layer)].includes(codeKey(file.declaredLayer))) {
      diagnostic(file, 'LAYER_MISMATCH', { kind: 'layer', name: file.declaredLayer, line: file.line });
    }
    if (file.layer === 'Cust') {
      connect(file, { kind: 'layers', name: file.name, line: file.line }, resolve(file, byName(file.kind, file.name), file.component, true), false);
    }
    const owners = (primary[file.kind] ?? []).flatMap(kind => byName(kind, file.name));
    const scopedOwners = resolve(file, owners, file.component);
    if (scopedOwners.length === 1) {
      const owner = files[scopedOwners[0]];
      if (visible(owner, file.id)) links(owner, file.id, { kind: 'implementation', name: file.name, line: owner.line });
      else links(file, owner.id, { kind: 'implements-model', name: owner.name, line: file.line });
    }
    for (const ref of file.refs) {
      if (ref.kind === 'include') {
        const candidates = byName('fragment', ref.name);
        const explicit = candidates.filter(id => ref.guards?.includes(files[id].component));
        connect(file, ref, resolve(file, explicit.length ? explicit : candidates));
      }
      if (ref.kind === 'projection') connect(file, ref, resolve(file, byName('projection', ref.name)));
      if (ref.kind === 'client') connect(file, ref, resolve(file, byName('client', ref.name)));
      if (ref.kind === 'rest-test') connect(file, ref, resolve(file, byName('projection', ref.name)), false);
      if (ref.kind === 'component') connect(file, ref, resolve(file, byName('component', ref.name), codeKey(ref.name)), !componentMap.has(codeKey(ref.name)));
    }
    if (file.kind === 'client' && !file.refs.some(r => r.kind === 'projection')) {
      const target = resolve(file, byName('projection', file.name));
      if (target.length) connect(file, { kind: 'projection', name: file.name, line: file.line, inferred: true }, target);
    }
  }

  function scope(file) {
    const visited = new Set([file.id]);
    const queue = [file.id];
    for (let i = 0; i < queue.length; i++) {
      for (const edge of out[queue[i]]) {
        if (['include', 'projection', 'layers'].includes(edge.kind) && !visited.has(edge.target)) {
          visited.add(edge.target);
          queue.push(edge.target);
        }
      }
    }
    return queue;
  }

  for (const file of files) {
    let visibleScope;
    for (const ref of file.refs) {
      if (ref.kind === 'binding' || ref.kind === 'action' || ref.kind === 'entity') {
        const allowed = ref.kind === 'action' ? flags.action : ref.kind === 'binding' ? flags.entityset | flags.entity : flags.entity;
        visibleScope ??= scope(file);
        const symbol = codeKey(ref.name);
        const local = visibleScope.filter(id => (symbols(id).get(symbol) ?? 0) & allowed);
        const candidates = resolve(file, local, ref.qualifier);
        if (ref.kind === 'entity') {
          const entities = resolve(file, byName('entity', ref.name), ref.qualifier);
          if (entities.length || !local.length) connect(file, ref, entities, !local.length);
          else if (!local.includes(file.id)) connect(file, ref, candidates);
        } else connect(file, ref, candidates.includes(file.id) ? [file.id] : candidates, ref.kind === 'binding' && file.kind === 'client');
      }
      if (ref.kind === 'local-call') connect(file, ref, [file.id], false);
      if (ref.kind === 'ui-use') {
        visibleScope ??= scope(file);
        const kinds = ['command', 'group', 'list', 'selector', 'dialog', 'assistant'];
        const local = visibleScope.filter(id => objects(id, ref.name, kinds).length);
        connect(file, ref, local.includes(file.id) ? [file.id] : resolve(file, local), false);
      }
      if (ref.kind === 'enumeration') connect(file, ref, resolve(file, byName('enumeration', ref.name)));
      if (ref.kind === 'read' || ref.kind === 'write') {
        const all = relations.get(codeKey(ref.name)) ?? [];
        const declared = all.filter(id => files[id].kind !== 'entity' && visible(file, id));
        connect(file, declared.length ? ref : { ...ref, inferred: true }, resolve(file, declared.length ? declared : all), /_TAB$/i.test(ref.name));
      }
      if (ref.kind === 'call') {
        const [pkg, method] = ref.name.split('.');
        const exact = packages.get(codeKey(pkg)) ?? packages.get(folded(pkg) + ':folded') ?? [];
        const candidates = exact.filter(id => visible(file, id));
        const implementations = candidates.filter(id => symbols(id).has(codeKey(method)));
        const authored = implementations.filter(id => files[id].kind === 'plsql' || files[id].kind === 'plsvc');
        const packageSources = candidates.filter(id => files[id].kind === 'plsql' || files[id].kind === 'plsvc');
        const generatedRoutines = generated.get(codeKey(ref.name)) ?? [];
        const generatedIds = resolve(file, [...new Set(generatedRoutines.map(entry => entry.id))]);
        if (generatedIds.length === 1) {
          const id = generatedIds[0];
          const gen = objects(id, method, ['generated-method']);
          if (gen.length === 1) links(file, id, { ...ref, kind: authored.length ? 'generated-call' : 'call',
            inferred: true, targetMember: keyForMember(gen[0]) });
          if (!authored.length && !implementations.length) continue;
        }
        if (authored.length || implementations.length || candidates.length) {
          const matching = authored.length ? authored : implementations.length ? implementations : packageSources.length ? packageSources : candidates;
          connect(file, { ...ref, ...(!implementations.length ? { inferred: true } : {}) }, resolve(file, matching));
        } else {
          const base = folded(pkg.replace(/_(API|SVC|RPI)$/i, ''));
          const generated = generatedModels.get(base) ?? [];
          if (generated.length) connect(file, { ...ref, inferred: true }, resolve(file, generated));
          else if (!runtimePackage.test(pkg)) diagnostic(file, 'UNRESOLVED', ref);
        }
      }
    }
    if (file.kind === 'projection' || file.kind === 'fragment') {
      const implementations = out[file.id].filter(e => e.kind === 'implementation' && files[e.target].kind === 'plsvc');
      for (const member of file.members.filter(m => m.kind === 'action' || m.kind === 'function')) {
        for (const e of implementations) {
          if (symbols(e.target).has(dbName(member.name) + '___')) {
            const implementation = objects(e.target, dbName(member.name) + '___', ['procedure', 'function']);
            links(file, e.target, { kind: 'action-implementation', line: member.line, name: member.name,
              sourceMember: keyForMember(member), ...(implementation.length === 1 ? { targetMember: keyForMember(implementation[0]) } : {}) });
          }
        }
      }
    }
  }
  for (const [name, candidates] of generated) for (const entry of candidates) {
    if (!entry.dependencies?.length) continue;
    const method = name.split('.').at(-1);
    const source = files[entry.id];
    const member = objects(entry.id, method, ['generated-method']).find(item => item.line === entry.line);
    if (!member) continue;
    for (const dependency of entry.dependencies) {
      const edge = out[entry.id].find(e => e.kind === dependency.kind && codeKey(e.name) === codeKey(dependency.name));
      if (!edge) continue;
      links(source, edge.target, { ...edge, line: dependency.line, sourceMember: keyForMember(member) });
    }
  }
  detectFragmentCycles(files, out, issues);
  analyzeDependencies({ files, out, incoming, issues }, { scope: 'all' });
  for (const file of files) {
    if (file.layer !== 'Cust' || !file.members.some(m => m.annotation)) continue;
    const baseQueue = out[file.id].filter(e => ['layers', 'include'].includes(e.kind) && files[e.target].layer === 'Core')
      .map(e => ({ id: e.target, distance: e.kind === 'layers' ? 0 : 1 }));
    const seen = new Set();
    const baseFiles = [];
    for (const base of baseQueue) {
      if (seen.has(base.id)) continue;
      seen.add(base.id);
      baseFiles.push(base);
      for (const e of out[base.id]) if (e.kind === 'include' && files[e.target].layer === 'Core') {
        baseQueue.push({ id: e.target, distance: base.distance + 1 });
      }
    }
    for (const member of file.members.filter(m => m.annotation)) {
      const candidates = baseFiles.flatMap(base => objects(base.id, member.name, [member.kind])
        .filter(m => !member.scope || !m.scope || m.scope.toUpperCase() === member.scope.toUpperCase())
        .map(m => ({ ...base, member: m })));
      const exact = candidates.filter(c => c.member.signature === member.signature);
      const subset = exact.length ? exact : candidates;
      const min = Math.min(Infinity, ...subset.map(c => c.distance));
      const matches = subset.filter(c => c.distance === min);
      if (matches.length === 1) links(file, matches[0].id, { kind: 'overrides', line: member.line, name: member.name,
        sourceMember: keyForMember(member), targetMember: keyForMember(matches[0].member) });
    }
  }
  for (const file of files) {
    delete file.refs;
    if (file.oracle?.relations) file.databaseRelations = file.oracle.relations.map(({name, kind, line, generated, table}) => ({name, kind, line, generated, table}));
    delete file.oracle;
  }
  const touched = files.map(file => file.layer === 'Cust' || incoming[file.id].some(e => files[e.source].layer === 'Cust') ||
    issues[file.id].some(i => i.evidence?.some(e => files[e.id]?.layer === 'Cust')));
  return { out, incoming, issues, touched, components: componentMap };

  function unitKey(file) {
    return file.component + ':' + file.kind + ':' + codeKey(file.name);
  }
}

function detectFragmentCycles(files, out, issues) {
  const state = new Uint8Array(files.length);
  for (const file of files) {
    if (file.kind !== 'fragment' || state[file.id]) continue;
    const stack = [{ id: file.id, index: 0 }];
    state[file.id] = 1;
    while (stack.length) {
      const current = stack.at(-1);
      const edge = out[current.id][current.index++];
      if (!edge) { state[current.id] = 2; stack.pop(); continue; }
      if (edge.kind !== 'include') continue;
      if (state[edge.target] === 1) {
        issues[current.id].push({ code: 'INCLUDE_CYCLE', kind: edge.kind, name: edge.name, line: edge.line,
          candidates: stack.slice(stack.findIndex(item => item.id === edge.target), stack.length).map(item => item.id) });
      } else if (state[edge.target] === 0) {
        state[edge.target] = 1;
        stack.push({ id: edge.target, index: 0 });
      }
    }
  }
}

export async function indexRelease({ label, core, cust, cacheDir }, progress = () => {}) {
  const start = performance.now();
  if (typeof label !== 'string' || !label.trim()) throw new Error('Enter a release label.');
  const roots = { Core: await checkedRoot(core), ...(cust ? { Cust: await checkedRoot(cust) } : {}) };
  if (roots.Cust && (contains(roots.Core, roots.Cust) || contains(roots.Cust, roots.Core))) {
    throw new Error('Core and Cust directories overlap.');
  }
  const stats = { discovered: 0, skippedLinks: 0, skippedFiles: 0, warnings: [], bytes: 0, reused: 0 };
  const report = (layer, file, code) => {
    stats.skippedFiles++;
    if (stats.warnings.length < 100) stats.warnings.push({ layer, path: file, code: code ?? 'READ_ERROR' });
  };
  const records = [];
  for (const [layer, root] of Object.entries(roots)) {
    for (const record of await discover(root, layer, stats, report)) records.push(record);
  }
  const found = performance.now();
  const caches = new Map();
  if (cacheDir) {
    progress({ label, phase: 'cache' });
    const destination = await cacheDirectory(cacheDir, Object.values(roots));
    const digest = createHash('sha256');
    for (const module of ['./parse.mjs', './source-context.mjs', './oracle-model.mjs']) digest.update(await fs.readFile(new URL(module, import.meta.url)));
    const fingerprint = digest.digest('hex');
    for (const [layer, root] of Object.entries(roots)) {
      caches.set(layer, { storage: await loadCache(destination, { [layer]: root }, fingerprint), reused: 0 });
    }
  }
  progress({ label, phase: 'parse', indexed: 0, total: records.length });
  const parsed = new Array(records.length);
  for (let offset = 0; offset < records.length; offset += 32) {
    await Promise.all(records.slice(offset, offset + 32).map(async (record, i) => {
      const root = roots[record.layer];
      const cache = caches.get(record.layer);
      const cached = cache && await cache.storage.take(root, record);
      if (cached) { parsed[offset + i] = cached; cache.reused++; stats.reused++; return; }
      const read = await readArtifact(root, record).catch(error => {
        report(record.layer, record.path, error.code);
        return null;
      });
      if (read) {
        const file = parseArtifact(record.path, record.kind, record.layer, read.bytes);
        file.stamp = stamp(read.stat);
        parsed[offset + i] = file;
      }
    }));
    if (offset > 0 && offset % 1024 === 0) progress({ label, phase: 'parse', indexed: offset, total: records.length });
  }
  const files = parsed.filter(Boolean);
  const parsedAt = performance.now();
  for (const [layer, cache] of caches) {
    const parsedLayer = files.filter(file => file.layer === layer);
    if (cache.reused === parsedLayer.length && cache.storage.count === parsedLayer.length) continue;
    progress({ label, phase: 'cache-write' });
    try { await cache.storage.write(parsedLayer); } catch { stats.cacheWriteFailed = true; }
  }
  for (const [id, file] of files.entries()) file.id = id;
  const read = performance.now();
  progress({ label, phase: 'resolve', indexed: files.length, total: records.length });
  const edges = wire(files);
  const ordered = files.slice().sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id - b.id);
  const end = performance.now();
  stats.files = files.length;
  stats.members = files.reduce((count, f) => count + f.members.length, 0);
  stats.bytes = files.reduce((count, f) => count + f.bytes, 0);
  stats.edges = edges.out.reduce((count, e) => count + e.length, 0);
  stats.issues = edges.issues.reduce((count, e) => count + e.length, 0);
  stats.components = edges.components.size;
  stats.ms = { discover: Math.round(found - start), parse: Math.round(parsedAt - found),
    cacheWrite: Math.round(read - parsedAt), resolve: Math.round(end - read), total: Math.round(end - start) };
  return { label, roots, files, ordered, ...edges, stats };
}

export async function readSource(index, id) {
  const file = index.files[id];
  if (!file) return null;
  return (await readArtifact(index.roots[file.layer], file)).bytes;
}

export async function checkIndexedInputs(index) {
  const started = performance.now();
  const scan = { discovered: 0, skippedLinks: 0 };
  let inaccessible = 0, changed = 0, added = 0;
  const pending = new Map(index.files.map(f => [f.layer + ':' + f.path, f.stamp]));
  for (const [layer, root] of Object.entries(index.roots)) {
    const records = await discover(root, layer, scan, () => { inaccessible++; });
    for (let i = 0; i < records.length; i += 64) {
      await Promise.all(records.slice(i, i + 64).map(async record => {
        const key = layer + ':' + record.path;
        const known = pending.get(key);
        pending.delete(key);
        if (!known) { added++; return; }
        const actual = await fs.lstat(path.join(root, record.path)).catch(() => null);
        if (!actual) { inaccessible++; return; }
        if (!actual.isFile() || actual.size !== known.size || actual.mtimeMs !== known.mtimeMs || actual.ctimeMs !== known.ctimeMs) changed++;
      }));
    }
  }
  return { fresh: !changed && !added && !pending.size && !inaccessible, changed, added, removed: pending.size, inaccessible,
    elapsedMs: Math.round(performance.now() - started) };
}
