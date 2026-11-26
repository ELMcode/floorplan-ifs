import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { dbName, folded, keyForMember, kindOf } from './parse.mjs';
import { cacheDirectory, contains, loadCache } from './cache.mjs';
import { analyzeDependencies } from './diagnostics.mjs';
import { buildOracleModel, sqlParameterRange } from './oracle-model.mjs';
import { parseRecord, readArtifact } from './reader.mjs';
import { defaultWorkers, parseInWorkers } from './parallel.mjs';

const IGNORED = new Set(['.git', '.svn', '.hg', '.idea', '.vscode', 'node_modules']);
const codeKey = (value) => value.toUpperCase();
const primary = { plsql: ['entity', 'utility', 'enumeration'], plsvc: ['projection', 'fragment'],
  views: ['entity', 'utility'], storage: ['entity', 'utility'], rdf: ['report'], pltst: ['plsql', 'plsvc'] };
const runtimePackage = /^(?:DBMS_|UTL_|OWA_|APEX_|STANDARD$)/i;
const someSymbol = 1;
const flags = { entityset: 2, singleton: 2, entity: 4, query: 4, virtual: 4, structure: 4, summary: 4, action: 8, function: 8 };
const routineKinds = ['procedure', 'function'];
const datasourceKinds = ['entity', 'query', 'virtual', 'structure', 'summary'];
const boundOperations = new Set(['action', 'function']);
const projectionChildren = new Set(['action', 'function', 'attribute', 'array', 'aggregate', 'reference']);
const ownedDependencies = new Set(['call', 'generated-call', 'entity', 'enumeration', 'read', 'write']);
const plannedRelations = /_(?:PUB|CFV|CLV|VIEW|VRT|MV)$/i;
const symbolId = (id, member) => id + '/' + member;

function canAcceptArity(range, arity) {
  return arity === undefined || !range || (arity >= range.min && arity <= range.max);
}

function collect(map, key, value) {
  let values = map.get(key);
  if (!values) map.set(key, values = []);
  values.push(value);
}

async function checkedRoot(configured) {
  if (typeof configured !== 'string' || !configured.trim()) throw new Error('Enter a Core or Cust input directory.');
  const resolved = await fs.realpath(configured);
  if (!(await fs.stat(resolved)).isDirectory()) throw new Error('An IFS input is not a directory.');
  return resolved;
}

export async function resolveReleaseRoots({ core, cust }) {
  const roots = {};
  if (core != null) roots.Core = await checkedRoot(core);
  if (cust != null) roots.Cust = await checkedRoot(cust);
  if (!roots.Core && !roots.Cust) throw new Error('Each release needs a Core or Cust directory.');
  if (roots.Core && roots.Cust && (contains(roots.Core, roots.Cust) || contains(roots.Cust, roots.Core))) {
    throw new Error('Core and Cust directories overlap.');
  }
  return roots;
}

export async function prepareCache(directory, config) {
  const roots = [];
  for (const release of config) roots.push(...Object.values(await resolveReleaseRoots(release)));
  return cacheDirectory(directory, roots);
}

async function discover(root, layer, stats, report, signal) {
  const pending = [''];
  const result = [];
  for (let relative; (relative = pending.pop()) !== undefined;) {
    signal?.throwIfAborted();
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

function wire(files) {
  const named = new Map();
  const packages = new Map();
  const relations = new Map();
  const generatedModels = new Map();
  const componentMap = new Map();
  const coreUnits = new Set();
  const inheritedOverrides = new Map();
  const runtimeOverrides = new Map();
  const arities = new WeakMap();
  const out = files.map(() => []);
  const incoming = files.map(() => []);
  const objectOut = [];
  const objectIncoming = [];
  const { generated, issues } = buildOracleModel(files);
  for (const file of files) {
    for (const line of file.nullComparisons ?? []) {
      issues[file.id].push({ code: 'PLSQL_NULL_COMPARISON', severity: 'warning', kind: 'condition', name: 'NULL',
        line, message: 'Equality or inequality with a literal NULL yields UNKNOWN. Review this branch or loop condition.' });
    }
    const definitions = file.oracle?.relations;
    if (!definitions?.length) continue;
    const authored = new Map();
    for (const member of file.members) if (member.kind === 'relation') collect(authored, codeKey(member.name), member);
    for (const relation of definitions) {
      const matches = authored.get(relation.name) ?? [];
      let member = matches.find(candidate => candidate.line === relation.line) ?? (matches.length === 1 ? matches[0] : undefined);
      if (!member) {
        member = { kind: 'relation', name: relation.name, line: relation.line };
        file.members.push(member);
      }
      member.relationKind = relation.kind;
      if (relation.generated) member.inferred = true;
    }
  }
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
  function objectLinks(source, target, ref) {
    const edge = { ...ref, source: source.id, target };
    (objectOut[source.id] ??= []).push(edge);
    (objectIncoming[target] ??= []).push(edge);
  }
  const knownSymbols = [];
  const declarations = [];
  const largeOverloadSets = new Map();
  function routineMatches(id, name, arity) {
    const list = objects(id, name, routineKinds);
    if (arity === undefined) return list;
    return list.filter(member => {
      if (!arities.has(member)) arities.set(member, sqlParameterRange(member));
      return canAcceptArity(arities.get(member), arity);
    });
  }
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
    if (f.layer === 'Core') coreUnits.add(unitKey(f));
    collect(named, f.kind + ':' + codeKey(f.name), f.id);
    collect(componentMap, f.component, f.id);
    if (['entity', 'utility', 'projection'].includes(f.kind)) collect(generatedModels, folded(f.name), f.id);
    if (f.kind === 'plsql' || f.kind === 'plsvc' || f.kind === 'api' || f.kind === 'apy') {
      const names = new Set([...f.packages.map(codeKey), dbName(f.name) + (f.kind === 'plsvc' ? '_SVC' : '_API')]);
      for (const name of names) collect(packages, name, f.id);
      for (const alias of new Set([...names].map(folded))) collect(packages, alias + ':folded', f.id);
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
  function arityMismatch(file, ref, candidates) {
    issues[file.id].push({ code: 'CALL_ARITY_MISMATCH', kind: ref.kind, name: ref.name, line: ref.line, arity: ref.arity,
      candidates: [...new Set(candidates)].slice(0, 20), severity: 'warning',
      reason: 'The indexed declarations for this call take a different number of arguments.',
      assumption: 'The check uses call arguments and parameter lists recognized in the indexed source.' });
  }
  function connect(file, ref, matches, missing = true, { attach = links, membersFor } = {}) {
    if (matches.length === 1) {
      const id = matches[0];
      const kinds = { binding: ['entityset', 'singleton', ...datasourceKinds], action: ['action', 'function'],
        entity: datasourceKinds, enumeration: ['enumeration'],
        call: routineKinds, 'local-call': routineKinds, read: ['relation'], write: ['relation'],
        'ui-use': ['command', 'group', 'list', 'selector', 'dialog', 'assistant'] }[ref.kind];
      const name = ref.kind === 'call' ? ref.name.split('.').at(-1) : ref.name;
      const found = membersFor ? membersFor(id) : kinds === routineKinds ? routineMatches(id, name, ref.arity) :
        kinds ? objects(id, name, kinds) : [];
      let members = found.map(keyForMember);
      // Many calls can resolve to the same overload family. Retain every
      // alternative while sharing unusually large lists across call sites.
      if (members.length > 20) {
        const signature = members.join('\0');
        if (largeOverloadSets.has(signature)) members = largeOverloadSets.get(signature);
        else largeOverloadSets.set(signature, members);
      }
      attach(file, id, { ...ref, ...(members.length === 1 ? { targetMember: members[0] } :
        members.length > 1 ? { targetMembers: members } : {}) });
    }
    else if (matches.length > 1) diagnostic(file, 'AMBIGUOUS', ref, matches.slice(0, 20));
    else if (missing) diagnostic(file, 'UNRESOLVED', ref);
    return matches;
  }

  function relationCandidates(file, name) {
    const all = relations.get(codeKey(name)) ?? [];
    const declared = all.filter(id => files[id].kind !== 'entity' && visible(file, id));
    return { declared: declared.length > 0, matches: resolve(file, declared.length ? declared : all) };
  }

  function linkProjectionContents(file) {
    const stack = [];
    const owners = new Map();
    for (const member of file.members) {
      const depth = member.depth ?? 0;
      stack.length = depth;
      const owner = stack.at(-1);
      stack.push(member);
      if (!owner || owner.endLine < member.line || member.reference || !projectionChildren.has(member.kind) ||
        codeKey(member.scope ?? '') !== codeKey(owner.kind + ':' + owner.name)) continue;
      const child = keyForMember(member);
      const parent = keyForMember(owner);
      objectLinks(file, file.id, { kind: 'contains', name: member.name, line: member.line,
        sourceMember: parent, targetMember: child });
      if (boundOperations.has(member.kind)) {
        objectLinks(file, file.id, { kind: 'binding', name: owner.name, line: member.line,
          sourceMember: child, targetMember: parent });
        if (owner.annotation) collect(inheritedOverrides, file.id, member);
      } else if (datasourceKinds.includes(owner.kind)) {
        owners.set(child, parent);
      }
    }
    return owners;
  }

  function linkOwnedDependencies(file, owners) {
    if (!owners?.size) return;
    const extra = objectOut[file.id] ?? [];
    for (const edges of [out[file.id], extra.slice()]) {
      for (const edge of edges) {
        if (!ownedDependencies.has(edge.kind)) continue;
        const owner = owners.get(edge.sourceMember);
        if (owner) objectLinks(file, edge.target, { ...edge, sourceMember: owner, viaMember: edge.sourceMember });
      }
    }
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

  function consumerScope(file) {
    const seen = new Set([file.id]);
    const visibleScopes = new Set();
    for (const id of seen) {
      for (const edge of out[id]) if (edge.kind === 'layers') seen.add(edge.target);
      for (const edge of incoming[id]) {
        if (edge.kind !== 'include' || !visible(file, edge.source)) continue;
        if (files[edge.source].kind === 'fragment') seen.add(edge.source);
        if (files[edge.source].kind === 'projection') {
          for (const member of scope(files[edge.source])) if (visible(file, member)) visibleScopes.add(member);
        }
      }
    }
    return visibleScopes;
  }

  function sourceMember(file, id) {
    if (!id) return undefined;
    const [line, kind, name] = id.split(':', 3);
    return objects(file.id, name, [kind]).find(member => member.line === Number(line));
  }

  function operationDatasource(file, ref, visibleScope) {
    let origin = sourceMember(file, ref.sourceMember);
    for (; origin;) {
      const binding = /^(FOR|USING)\s+([A-Z]\w*)\b/i.exec(origin.signature ?? '');
      if (binding) {
        if (codeKey(binding[1]) === 'FOR') return codeKey(binding[2]);
        const targets = new Set();
        for (const id of visibleScope) {
          for (const view of objects(id, binding[2], ['entityset', 'singleton'])) {
            const target = /^FOR\s+([A-Z]\w*)\b/i.exec(view.signature ?? '')?.[1];
            if (target) targets.add(codeKey(target));
          }
        }
        return targets.size === 1 ? targets.values().next().value : undefined;
      }
      if (!origin.scope) break;
      const [kind, name] = origin.scope.split(':', 2);
      const line = origin.line;
      origin = objects(file.id, name, [kind]).findLast(owner => owner.line < line && owner.endLine >= line);
    }
  }

  function connectOperation(file, ref, local, visibleScope) {
    if (!local.length) return;
    const declared = new Map(local.map(id => [id, objects(id, ref.name, ['action', 'function'])]));
    const datasource = operationDatasource(file, ref, visibleScope);
    let membersFor = id => declared.get(id);
    if (datasource) {
      const matches = new Map(local.map(id => [id, declared.get(id).filter(member =>
        codeKey(member.scope?.split(':', 2)[1] ?? '') === datasource)]));
      const hasBound = [...matches.values()].some(list => list.length);
      membersFor = hasBound ? id => matches.get(id) : id => declared.get(id).filter(member => !member.scope);
    }
    const candidates = resolve(file, local.filter(id => membersFor(id).length), ref.qualifier);
    connect(file, ref, candidates.includes(file.id) ? [file.id] : candidates, false, { membersFor });
  }

  function connectPotentialLocal(file, ref) {
    if (file.layer !== 'Core' || !ref.sourceMember) return;
    const overlays = byName(file.kind, file.name).filter(id => files[id].layer === 'Cust' && files[id].component === file.component);
    if (overlays.length !== 1) return;
    const [id] = overlays;
    const matches = routineMatches(id, ref.name, ref.arity).filter(member => member.annotation);
    if (matches.length !== 1) return;
    objectLinks(file, id, { ...ref, targetMember: keyForMember(matches[0]), effectiveOnly: true, inferred: true,
      assumption: 'The call matches one annotated method in the Cust layer of this unit.' });
  }

  for (const file of files) {
    let visibleScope;
    let includedBy;
    let usageRelations;
    const projectionCode = file.kind === 'projection' || file.kind === 'fragment';
    const owningMembers = projectionCode ? linkProjectionContents(file) : undefined;
    for (const ref of file.refs) {
      if (ref.kind === 'binding' || ref.kind === 'action' || ref.kind === 'entity') {
        const allowed = ref.kind === 'action' ? flags.action : ref.kind === 'binding' ? flags.entityset | flags.entity : flags.entity;
        visibleScope ??= scope(file);
        const symbol = codeKey(ref.name);
        const local = visibleScope.filter(id => (symbols(id).get(symbol) ?? 0) & allowed);
        if (ref.kind === 'action') connectOperation(file, ref, local, visibleScope);
        else if (ref.kind === 'entity') {
          const entities = resolve(file, byName('entity', ref.name), ref.qualifier);
          const [, originKind, originName] = (ref.sourceMember ?? '').split(':', 3);
          const datasource = projectionCode && (['entityset', 'singleton', 'reference', 'array', 'aggregate'].includes(originKind) ||
            (originKind === 'entity' && originName !== symbol));
          const membersFor = id => objects(id, ref.name, datasourceKinds).filter(member =>
            id !== file.id || keyForMember(member) !== ref.sourceMember);
          const candidates = resolve(file, local.filter(id => id !== file.id || membersFor(id).length), ref.qualifier);
          if (candidates.length && (datasource || !entities.length)) {
            connect(file, ref, candidates.includes(file.id) ? [file.id] : candidates, false, { membersFor });
          } else if (entities.length) connect(file, ref, entities);
          else if (file.kind === 'fragment' && /:(?:reference|array|aggregate):/.test(ref.sourceMember ?? '')) {
            includedBy ??= consumerScope(file);
            const inherited = [...includedBy].filter(id => (symbols(id).get(symbol) ?? 0) & flags.entity);
            connect(file, { ...ref, inferred: true }, resolve(file, inherited, ref.qualifier));
          } else if (!local.includes(file.id)) connect(file, ref, []);
        } else {
          let candidates = resolve(file, local, ref.qualifier);
          let binding = ref;
          if (!candidates.length && file.kind === 'fragment' && /:command:/.test(ref.sourceMember ?? '')) {
            includedBy ??= consumerScope(file);
            const inherited = [...includedBy].filter(id => (symbols(id).get(symbol) ?? 0) & allowed);
            candidates = resolve(file, inherited, ref.qualifier);
            binding = { ...ref, inferred: true };
          }
          connect(file, binding, candidates.includes(file.id) ? [file.id] : candidates, file.kind === 'client');
        }
      }
      if (ref.kind === 'local-call') {
        if (ref.localCandidate) connectPotentialLocal(file, ref);
        else if (ref.arity !== undefined && objects(file.id, ref.name, routineKinds).length &&
          !routineMatches(file.id, ref.name, ref.arity).length) arityMismatch(file, ref, [file.id]);
        else connect(file, ref, [file.id], false);
      }
      if (ref.kind === 'ui-use') {
        visibleScope ??= scope(file);
        const kinds = ['command', 'group', 'list', 'selector', 'dialog', 'assistant'];
        const local = visibleScope.filter(id => objects(id, ref.name, kinds).length);
        connect(file, ref, local.includes(file.id) ? [file.id] : resolve(file, local), false);
      }
      if (ref.kind === 'enumeration') {
        let local = [];
        if (['client', 'projection', 'fragment'].includes(file.kind)) {
          visibleScope ??= scope(file);
          local = visibleScope.filter(id => objects(id, ref.name, ['enumeration']).length);
        }
        const candidates = local.includes(file.id) ? [file.id] : resolve(file, local.length ? local : byName('enumeration', ref.name));
        connect(file, ref, candidates);
      }
      if (ref.kind === 'read' || ref.kind === 'write') {
        const { declared, matches } = relationCandidates(file, ref.name);
        const namedTable = /_TAB$/i.test(ref.name);
        connect(file, declared ? ref : { ...ref, inferred: true }, matches, namedTable);
        const relationSource = namedTable || plannedRelations.test(ref.name) ||
          (projectionCode && /:(?:entity|query|virtual|summary|singleton):/.test(ref.sourceMember ?? ''));
        if (!matches.length && relationSource && ref.sourceMember) {
          usageRelations ??= new Map();
          const name = codeKey(ref.name);
          let member = usageRelations.get(name);
          if (!member) {
            member = { kind: 'relation', relationKind: namedTable ? 'table' : 'view', name, line: ref.line, inferred: true, usageOnly: true };
            usageRelations.set(name, member);
            file.members.push(member);
          }
          objectLinks(file, file.id, { ...ref, inferred: true, usageOnly: true, targetMember: keyForMember(member) });
        }
      }
      if (ref.kind === 'call') {
        const [pkg, method] = ref.name.split('.');
        const exact = packages.get(codeKey(pkg)) ?? packages.get(folded(pkg) + ':folded') ?? [];
        const candidates = exact.filter(id => visible(file, id));
        const named = candidates.filter(id => symbols(id).has(codeKey(method)) && objects(id, method, routineKinds).length);
        const implementations = ref.arity === undefined ? named : named.filter(id => routineMatches(id, method, ref.arity).length);
        const authored = implementations.filter(id => files[id].kind === 'plsql' || files[id].kind === 'plsvc');
        const packageSources = candidates.filter(id => files[id].kind === 'plsql' || files[id].kind === 'plsvc');
        const generatedNamed = (generated.get(codeKey(ref.name)) ?? []).filter(entry => visible(file, entry.id));
        const generatedRoutines = generatedNamed.filter(entry => ref.arity === undefined || entry.arity === ref.arity);
        if (ref.bare && !implementations.length && !generatedRoutines.length) continue;
        if (ref.arity !== undefined && (named.length || generatedNamed.length) && !implementations.length && !generatedRoutines.length) {
          arityMismatch(file, ref, [...named, ...generatedNamed.map(entry => entry.id)]);
          continue;
        }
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
    linkOwnedDependencies(file, owningMembers);
    if (projectionCode) {
      const layers = out[file.id].filter(edge => edge.kind === 'layers').flatMap(edge => out[edge.target]);
      const implementations = [...out[file.id], ...layers].filter(e => e.kind === 'implementation' && files[e.target].kind === 'plsvc');
      for (const member of file.members.filter(m => m.kind === 'action' || m.kind === 'function')) {
        const method = dbName(member.name) + '___';
        const candidates = implementations.filter(edge => symbols(edge.target).has(method));
        const targets = resolve(file, [...new Set(candidates.map(edge => edge.target))]);
        for (const id of targets) {
          const definitions = objects(id, method, routineKinds).map(keyForMember);
          links(file, id, { kind: 'action-implementation', line: member.line, name: member.name,
            sourceMember: keyForMember(member), ...(definitions.length === 1 ? { targetMember: definitions[0] } :
              definitions.length > 1 ? { targetMembers: definitions.slice(0, 20) } : {}) });
        }
      }
    }
    for (const relation of file.oracle?.relations ?? []) {
      if (!relation.generated || !relation.table) continue;
      const view = objects(file.id, relation.name, ['relation'])[0];
      const { matches } = relationCandidates(file, relation.table);
      if (!view || matches.length !== 1) continue;
      const table = matches[0] === file.id && objects(file.id, relation.table, ['relation'])
        .find(member => member.relationKind === 'table');
      connect(file, { kind: 'read', name: relation.table, line: table ? table.line : relation.line,
        sourceMember: keyForMember(view), inferred: true }, matches, false, { attach: objectLinks });
    }
  }
  // Generated getters evaluate the resolved calls inside their own XML attributes.
  const attributeCalls = new Map();
  for (const file of files) {
    if (file.kind !== 'entity') continue;
    for (const edge of out[file.id]) {
      if ((edge.kind === 'call' || edge.kind === 'generated-call') && edge.sourceMember?.includes(':attribute:')) {
        collect(attributeCalls, symbolId(file.id, edge.sourceMember), edge);
      }
    }
  }
  for (const [name, candidates] of generated) for (const entry of candidates) {
    if (!entry.derivedAttributes?.length) continue;
    const method = name.split('.').at(-1);
    const source = files[entry.id];
    const member = objects(entry.id, method, ['generated-method']).find(item => item.line === entry.line);
    if (!member) continue;
    const baseCandidates = source.layer === 'Cust' && candidates.filter(candidate => files[candidate.id].layer === 'Core' &&
      unitKey(files[candidate.id]) === unitKey(source) && candidate.signature === entry.signature);
    const base = baseCandidates?.length === 1 ? baseCandidates[0] : undefined;
    const baseMember = base && objects(base.id, method, ['generated-method']).find(item => item.line === base.line);
    for (const name of entry.derivedAttributes) {
      const attributes = objects(entry.id, name, ['attribute']);
      if (attributes.length !== 1) continue;
      for (const edge of attributeCalls.get(symbolId(entry.id, keyForMember(attributes[0]))) ?? []) {
        const evidence = { id: source.id, line: edge.line };
        links(source, edge.target, { ...edge, sourceMember: keyForMember(member), evidence });
        if (baseMember) objectLinks(files[base.id], edge.target, { ...edge, line: baseMember.line, sourceMember: keyForMember(baseMember),
          effectiveOnly: true, inferred: true, evidence });
      }
    }
  }
  detectFragmentCycles(files, out, issues);
  analyzeDependencies({ files, out, incoming, issues }, { scope: 'all' });
  for (const file of files) {
    if (file.layer !== 'Cust' || !file.members.some(m => m.annotation)) continue;
    const baseQueue = out[file.id].filter(e => e.kind === 'layers' || e.kind === 'include')
      .map(e => ({ id: e.target, distance: e.kind === 'layers' ? 0 : 1 }));
    const seen = new Set([file.id]);
    const baseFiles = [];
    for (const base of baseQueue) {
      if (seen.has(base.id)) continue;
      seen.add(base.id);
      const variant = files[base.id];
      if (variant.layer === 'Core' || !coreUnits.has(unitKey(variant))) baseFiles.push(base);
      for (const e of out[base.id]) if (e.kind === 'include' || e.kind === 'layers') {
        baseQueue.push({ id: e.target, distance: base.distance + Number(e.kind === 'include') });
      }
    }
    const annotated = new Set([...file.members.filter(m => m.annotation), ...(inheritedOverrides.get(file.id) ?? [])]);
    for (const member of annotated) {
      const candidates = baseFiles.flatMap(base => objects(base.id, member.name, [member.kind])
        .filter(m => (files[base.id].layer === 'Core' || !m.annotation) &&
          codeKey(m.scope ?? '') === codeKey(member.scope ?? ''))
        .map(m => ({ ...base, member: m })));
      const exact = candidates.filter(c => c.member.signature === member.signature);
      const subset = exact.length ? exact : candidates;
      const min = Math.min(Infinity, ...subset.map(c => c.distance));
      const matches = subset.filter(c => c.distance === min);
      if (matches.length === 1) {
        const [base] = matches;
        const sourceMember = keyForMember(member);
        const targetMember = keyForMember(base.member);
        links(file, base.id, { kind: 'overrides', line: member.line, name: member.name, sourceMember, targetMember });
        if (routineKinds.includes(member.kind) && files[base.id].layer === 'Core' && member.signature === base.member.signature) {
          const key = symbolId(base.id, targetMember);
          runtimeOverrides.set(key, runtimeOverrides.has(key) ? null : { source: file.id, sourceMember });
        }
      } else if (!matches.length && file.kind === 'plsql' && routineKinds.includes(member.kind)) {
        const models = resolve(file, byName('entity', file.name), file.component);
        if (models.length !== 1) continue;
        const model = models[0];
        const targets = objects(model, member.name, ['generated-method']);
        if (targets.length === 1) links(file, model, { kind: 'overrides', line: member.line, name: member.name, inferred: true,
          sourceMember: keyForMember(member), targetMember: keyForMember(targets[0]) });
      }
    }
  }
  for (const file of files) {
    delete file.refs;
    if (file.oracle?.relations) file.databaseRelations = file.oracle.relations.map(({name, kind, line, generated, table}) => ({name, kind, line, generated, table}));
    delete file.oracle;
  }
  const touched = files.map(file => file.layer === 'Cust' || incoming[file.id].some(e => files[e.source].layer === 'Cust') ||
    issues[file.id].some(i => i.evidence?.some(e => files[e.id]?.layer === 'Cust')));
  return { out, incoming, objectOut, objectIncoming, issues, touched, components: componentMap, runtimeOverrides };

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

export async function indexRelease({ label, core, cust, cacheDir, workers = defaultWorkers(), signal }, progress = () => {}) {
  const start = performance.now();
  if (typeof label !== 'string' || !label.trim()) throw new Error('Enter a release label.');
  const roots = await resolveReleaseRoots({ core, cust });
  const stats = { discovered: 0, skippedLinks: 0, skippedFiles: 0, warnings: [], bytes: 0, reused: 0 };
  const report = (layer, file, code) => {
    stats.skippedFiles++;
    if (stats.warnings.length < 100) stats.warnings.push({ layer, path: file, code: code ?? 'READ_ERROR' });
  };
  const records = [];
  for (const [layer, root] of Object.entries(roots)) {
    for (const record of await discover(root, layer, stats, report, signal)) records.push(record);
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
  let handled = 0;
  const accept = ({ record, id }, result) => {
    if (result.artifact) parsed[id] = result.artifact;
    else report(record.layer, record.path, result.code);
    if (++handled % 1024 === 0) progress({ label, phase: 'parse', indexed: handled, total: records.length });
  };
  let offset = 0;
  async function batch(size) {
    while (offset < records.length) {
      signal?.throwIfAborted();
      const from = offset;
      offset += size;
      const items = records.slice(from, offset).map((record, i) => ({ record, id: from + i }));
      if (!caches.size) return items;
      const misses = await Promise.all(items.map(async item => {
        const { record } = item;
        const cache = caches.get(record.layer);
        const artifact = await cache.storage.take(roots[record.layer], record);
        if (!artifact) return item;
        cache.reused++;
        stats.reused++;
        accept(item, { artifact });
        return null;
      }));
      const pending = misses.filter(Boolean);
      if (pending.length) return pending;
    }
    return null;
  }
  const known = [...caches.values()].reduce((sum, cache) => sum + cache.storage.count, 0);
  const count = records.length >= 8192 && known < records.length * .8 && Number.isInteger(workers) ? Math.max(1, Math.min(4, workers)) : 1;
  stats.workers = count;
  if (count > 1) await parseInWorkers(roots, count, () => batch(96), accept);
  else for (let items; (items = await batch(32));) {
    await Promise.all(items.map(async item => accept(item, await parseRecord(roots[item.record.layer], item.record))));
  }
  const files = parsed.filter(Boolean);
  const parsedAt = performance.now();
  for (const [layer, cache] of caches) {
    signal?.throwIfAborted();
    const parsedLayer = files.filter(file => file.layer === layer);
    if (cache.reused === parsedLayer.length && cache.storage.count === parsedLayer.length) continue;
    progress({ label, phase: 'cache-write' });
    try { await cache.storage.write(parsedLayer); } catch { stats.cacheWriteFailed = true; }
  }
  for (const [id, file] of files.entries()) file.id = id;
  const read = performance.now();
  progress({ label, phase: 'resolve', indexed: files.length, total: records.length });
  signal?.throwIfAborted();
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

export async function checkIndexedInputs(index, signal) {
  const started = performance.now();
  const scan = { discovered: 0, skippedLinks: 0 };
  let inaccessible = 0, changed = 0, added = 0;
  const pending = new Map(index.files.map(f => [f.layer + ':' + f.path, f.stamp]));
  for (const [layer, root] of Object.entries(index.roots)) {
    const records = await discover(root, layer, scan, () => { inaccessible++; }, signal);
    for (let i = 0; i < records.length; i += 64) {
      signal?.throwIfAborted();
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
