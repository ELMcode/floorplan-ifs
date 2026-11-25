import { folded } from './parse.mjs';

const upper = value => value.toUpperCase();
const marble = new Set(['client', 'projection', 'fragment']);
const sql = new Set(['plsql', 'plsvc', 'views']);
const projectionDefinitions = new Set(['entityset', 'entity', 'query', 'virtual', 'structure', 'action', 'function',
  'complex', 'complextype', 'enumeration', 'summary', 'userfilter']);
const clientDefinitions = new Set(['page', 'list', 'group', 'selector', 'command', 'dialog', 'assistant', 'card',
  'fieldset', 'sheet', 'searchcontext', 'menu', 'navigator', 'chart', 'calendar', 'tree', 'map', 'workflow']);
const sharedDefinitions = new Set(['singleton']);
const datasourceNames = new Set(['entity', 'query', 'virtual', 'structure', 'summary', 'singleton']);
const generatedEntities = new Set(['entity', 'utility', 'enumeration']);
const generatedServices = new Set(['projection', 'fragment']);
const overrideAnnotation = member => ['override', 'overtake'].includes(member.annotation?.toLowerCase());
const definitionKey = member => {
  const nameSpace = datasourceNames.has(member.kind) ? 'datasource' : member.kind;
  const binding = member.kind === 'command' ? /^FOR\s+([A-Z]\w*)\b/i.exec(member.signature ?? '')?.[1] : undefined;
  return nameSpace + ':' + upper(member.name) + (binding ? ':' + upper(binding) : '');
};
const fragmentKey = file => [file.kind, file.component, upper(file.name)].join(':');
const modelKey = file => file.component + ':' + folded(file.name);
const location = (file, line, message) => ({ id: file.id, line, message });
const includeLocation = (files, edge) => location(files[edge.source], edge.line,
  files[edge.source].name + ' includes ' + files[edge.target].name + '.');

function groupBy(map, key, value) {
  const group = map.get(key);
  if (group) group.push(value);
  else map.set(key, [value]);
}

function deploymentGraph(files, out, coreOnly) {
  const profiles = new Map();
  const connections = new Map();
  for (const file of files) {
    if (file.kind !== 'component' || (coreOnly && file.layer !== 'Core')) continue;
    const source = upper(file.component);
    groupBy(profiles, source, file);
    const next = connections.get(source) ?? new Map();
    connections.set(source, next);
    for (const ref of file.refs ?? out[file.id]) {
      const type = ref.qualifier?.toUpperCase();
      if (ref.kind !== 'component' || (type !== 'STATIC' && type !== 'DYNAMIC')) continue;
      const target = upper(ref.name);
      if (next.get(target)?.type === 'STATIC') continue;
      next.set(target, { file, line: ref.line, source, target, type });
    }
  }

  const staticCache = new Map();
  function staticClosure(component) {
    if (staticCache.has(component)) return staticCache.get(component);
    const visited = new Map([[component, null]]);
    const queue = [component];
    for (const source of queue) {
      for (const edge of connections.get(source)?.values() ?? []) {
        if (edge.type === 'STATIC' && !visited.has(edge.target)) {
          visited.set(edge.target, edge);
          queue.push(edge.target);
        }
      }
    }
    staticCache.set(component, visited);
    return visited;
  }

  const dynamicCache = new Map();
  function dynamicClosure(component) {
    if (dynamicCache.has(component)) return dynamicCache.get(component);
    const optional = new Map();
    for (const edge of connections.get(component)?.values() ?? []) {
      if (edge.type !== 'DYNAMIC') continue;
      for (const target of staticClosure(edge.target).keys()) {
        if (!optional.has(target)) optional.set(target, edge);
      }
    }
    dynamicCache.set(component, optional);
    return optional;
  }

  function dynamicPath(dynamic, target) {
    const closure = staticClosure(dynamic.target);
    const path = [];
    for (let edge = closure.get(target); edge; edge = closure.get(edge.source)) path.push(edge);
    return [dynamic, ...path.reverse()];
  }

  return { profiles, staticClosure, dynamicClosure, dynamicPath };
}

function checkDeployment(files, out, issues, scope) {
  const effective = scope === 'core' ? null : deploymentGraph(files, out, false);
  const core = scope === 'cust' ? null : deploymentGraph(files, out, true);
  for (const file of files) {
    const graph = file.layer === 'Cust' ? effective : core;
    if (!graph) continue;
    const source = upper(file.component);
    const profiles = graph.profiles.get(source);
    if (!profiles || source === 'UNASSIGNED') continue;
    for (const ref of out[file.id]) {
      if (ref.kind !== 'include' && (ref.kind !== 'call' || !/_API\./i.test(ref.name))) continue;
      const target = files[ref.target];
      const destination = upper(target.component);
      if (destination === 'UNASSIGNED' || graph.staticClosure(source).has(destination)) continue;
      const dynamic = graph.dynamicClosure(source).get(destination);
      const guards = ref.guards ?? (ref.qualifier ? [ref.qualifier] : []);
      if (dynamic && guards.some(component => graph.staticClosure(upper(component)).has(destination))) continue;
      const subject = ref.kind === 'call' ? 'This API call' : 'This fragment include';
      const targetLine = ref.targetLine ?? Number(ref.targetMember?.split(':', 1)[0]);
      const definition = location(target, targetLine || target.line, 'The resolved target belongs to ' + destination + '.');
      const recognized = guards.length ? ' The recognized installation guards require ' + guards.map(upper).join(', ') + '.' : '';
      const evidence = [location(file, ref.line, subject + ' references ' + ref.name + '.' + recognized), definition];
      const common = { kind: ref.kind, name: ref.name, line: ref.line, severity: 'warning', candidates: [target.id], evidence };
      if (!dynamic) {
        for (const profile of profiles) {
          const entry = (profile.refs ?? out[profile.id]).find(ref => ref.kind === 'component');
          evidence.push(location(profile, entry?.line ?? profile.line, 'Indexed deployment profile for ' + source + '.'));
        }
        issues[file.id].push({ ...common, code: 'CONNECTION_MISSING',
          reason: subject + ' reaches ' + destination + ' without an indexed deployment connection from ' + source + '.',
          fix: 'Check the component deployment profiles. Declare a STATIC connection for mandatory access or a DYNAMIC connection with an installation guard for optional access.',
          assumption: 'The result uses the deployment profiles included in this index.' });
        continue;
      }
      for (const edge of graph.dynamicPath(dynamic, destination)) {
        evidence.push(location(edge.file, edge.line, edge.source + ' declares a ' + edge.type + ' connection to ' + edge.target + '.'));
      }
      issues[file.id].push({ ...common, code: 'DYNAMIC_NOT_GUARDED',
        reason: subject + ' reaches optional component ' + destination + ' without an installation guard that guarantees its presence.',
        fix: ref.kind === 'include' ? 'Annotate the include with @DynamicComponentDependency ' + dynamic.target + ' if that component controls availability.' :
          'Guard the call with conditional compilation that requires ' + dynamic.target + ' to be installed.',
        assumption: 'The result uses the installation guards recognized at this reference.' });
    }
  }
}

function marbleGraph(files, out) {
  const identities = new Map();
  for (const file of files) if (marble.has(file.kind)) groupBy(identities, fragmentKey(file), file);
  const units = [];
  const byFile = [];
  function unit(members) {
    const result = { id: units.length, files: members, kind: members[0].kind, links: new Map(), incoming: new Set() };
    for (const file of members) byFile[file.id] = result;
    units.push(result);
  }
  for (const members of identities.values()) {
    if (members.length === 2 && members[0].layer !== members[1].layer) unit(members);
    else for (const file of members) unit([file]);
  }
  for (const source of units) {
    for (const file of source.files) {
      for (const edge of out[file.id]) {
        if (edge.kind !== 'include') continue;
        const target = byFile[edge.target];
        if (!target) continue;
        const layer = file.layer;
        const variants = source.links.get(target) ?? {};
        variants[layer] ??= edge;
        source.links.set(target, variants);
        target.incoming.add(source);
      }
    }
  }
  return { units, byFile };
}

function includedUnits(origin, coreOnly = false, goal) {
  const queue = [origin];
  const reached = new Map([[origin, null]]);
  for (const current of queue) {
    for (const [next, links] of current.links) {
      const edge = links.Core ?? (coreOnly ? null : links.Cust);
      if (edge && !reached.has(next)) {
        reached.set(next, edge);
        if (next === goal) return reached;
        queue.push(next);
      }
    }
  }
  return reached;
}

function section(file, member) {
  if (file.kind !== 'fragment') return file.kind;
  const explicit = member.section?.toLowerCase();
  if (explicit === 'client' || explicit === 'projection') return explicit;
  if (projectionDefinitions.has(member.kind)) return 'projection';
  if (clientDefinitions.has(member.kind)) return 'client';
}

function marbleDefinition(member) {
  return (member.depth ?? 0) === 0 && member.definition !== false && !member.reference &&
    (projectionDefinitions.has(member.kind) || clientDefinitions.has(member.kind) || sharedDefinitions.has(member.kind));
}

function allDefinitions(closure, coreOnly, expectedSection, includeBound = false) {
  const symbols = new Map();
  for (const unit of closure.keys()) {
    for (const file of unit.files) {
      if (coreOnly && file.layer !== 'Core') continue;
      let owner;
      for (const member of file.members) {
        if ((member.depth ?? 0) === 0) owner = member;
        const namespace = section(file, member);
        if (namespace && expectedSection && namespace !== expectedSection) continue;
        const bound = includeBound && member.depth === 1 && member.definition !== false && !member.reference && namespace === 'projection' &&
          (member.kind === 'action' || member.kind === 'function') && /^(entity|query|virtual|summary|singleton):/i.test(member.scope ?? '');
        if (!bound && !marbleDefinition(member)) continue;
        const inheritsOverride = Boolean(bound && owner && owner.endLine >= member.line && overrideAnnotation(owner) &&
          upper(owner.kind + ':' + owner.name) === upper(member.scope));
        const key = definitionKey(member) + (bound ? ':' + upper(member.scope) : '');
        groupBy(symbols, key, { file, member, unit, namespace, inheritsOverride });
      }
    }
  }
  return symbols;
}

function includePath(unit, reached, byFile) {
  const path = [];
  for (let edge = reached.get(unit); edge; edge = reached.get(byFile[edge.source])) {
    path.push(edge);
  }
  return path.reverse();
}

function checkDuplicates(files, graph, issues, scope, redeclared) {
  const { units, byFile } = graph;
  const touched = new Set(units.filter(unit => unit.files.some(file => file.layer === 'Cust')));
  for (const unit of touched) for (const parent of unit.incoming) touched.add(parent);
  for (const origin of units) {
    if (origin.kind === 'fragment' || (scope === 'cust' && !touched.has(origin))) continue;
    const core = origin.files.find(file => file.layer === 'Core');
    const custom = origin.files.find(file => file.layer === 'Cust');
    const baseline = core ? includedUnits(origin, true) : new Map();
    if (scope !== 'cust' && core) report(core, baseline, true);
    if (scope !== 'core' && touched.has(origin)) report(custom ?? core, includedUnits(origin), false);

    function report(consumer, reached, coreOnly) {
      if (reached.size < 2) return;
      for (const definitions of allDefinitions(reached, coreOnly, origin.kind, true).values()) {
        let bases = definitions.filter(({ member }) => !overrideAnnotation(member) && !redeclared.has(member));
        if (bases.some(entry => entry.inheritsOverride) && bases.some(entry => !entry.inheritsOverride)) {
          bases = bases.filter(entry => !entry.inheritsOverride);
        }
        if (bases.length < 2) continue;
        const left = coreOnly ? bases[0] : bases.find(entry => entry.file.layer === 'Cust' || !baseline.has(entry.unit));
        if (!left) continue;
        const right = bases.find(entry => entry.unit !== left.unit);
        if (!right) continue;
        const leftPath = includePath(left.unit, reached, byFile);
        const rightPath = includePath(right.unit, reached, byFile);
        const definingInclude = !coreOnly && left.file.layer === 'Core' ?
          leftPath.findLast(edge => files[edge.source].layer === 'Cust') : null;
        const source = definingInclude ? files[definingInclude.source] : left.file.layer === 'Cust' ? left.file : consumer;
        const line = definingInclude?.line ?? (source.id === left.file.id ? left.member.line : consumer.line);
        const evidence = [location(consumer, consumer.line, 'The two fragment scopes reach this ' + origin.kind + '.'),
          ...leftPath.map(edge => includeLocation(files, edge)),
          location(left.file, left.member.line, 'One declaration of ' + left.member.name + '.'),
          ...rightPath.map(edge => includeLocation(files, edge)),
          location(right.file, right.member.line, 'Another declaration of ' + right.member.name + '.')];
        const owner = left.member.scope ? ' under ' + left.member.scope.replace(':', ' ') : '';
        issues[source.id].push({ code: 'DUPLICATE_DEFINITION', severity: 'error', kind: left.member.kind,
          name: left.member.name, line, consumer: consumer.id, candidates: [left.file.id, right.file.id], evidence,
          reason: 'Two separate units define ' + left.member.name + owner + ' in the scope of ' + consumer.name + '.',
          fix: 'Give the constructs distinct names or move their shared declaration to one included fragment.' });
      }
    }
  }
}

function generatedRoutine(file, member, models, hasCorePackage) {
  const name = upper(member.name);
  const origin = file.kind === 'plsvc' ? generatedServices : generatedEntities;
  const sources = models.filter(model => origin.has(model.kind));
  if (file.kind !== 'views' && sources.length && !hasCorePackage && sources.every(model => model.layer === 'Cust')) return true;
  if (file.kind === 'plsvc') {
    return /^(?:(?:CRUD_)?(?:CREATE|READ|UPDATE|DELETE)|CHECK_(?:INSERT|UPDATE|DELETE))___$/.test(name) &&
      models.some(model => generatedServices.has(model.kind));
  }
  if (!models.some(model => model.kind === 'entity')) return false;
  if (file.kind === 'views') return member.kind === 'relation' && folded(name) === folded(file.name);
  if (/^(?:(?:UNPACK(?:_CHECK(?:_INSERT|_UPDATE)?)?|PREPARE_INSERT|CHECK_(?:INSERT|UPDATE|DELETE|EXIST|UPDATE_KEYS)|INSERT|UPDATE|DELETE|LOCK|GET_OBJECT_BY_KEYS|RAISE_RECORD_(?:EXIST|NOT_EXIST)))___$/.test(name)) return true;
  if (/^(?:GET|NEW__|MODIFY__|REMOVE__|LOCK__|EXIST|EXISTS|GET_OBJKEY|GET_OBJSTATE)$/.test(name)) return true;
  const getter = /^GET_(.+?)(?:_DB)?$/.exec(name);
  return getter && models.some(model => model.kind === 'entity' && model.members.some(attribute =>
    attribute.kind === 'attribute' && folded(attribute.name) === folded(getter[1])));
}

function checkOverrides(files, out, graph, issues) {
  const modelsByName = new Map();
  const coreFiles = new Map();
  const redeclared = new Set();
  for (const file of files) {
    if (generatedEntities.has(file.kind) || generatedServices.has(file.kind)) groupBy(modelsByName, modelKey(file), file);
    if (file.layer === 'Core' && sql.has(file.kind)) groupBy(coreFiles, fragmentKey(file), file);
  }
  for (const file of files) {
    const marbleUnit = graph.byFile[file.id];
    if (file.layer !== 'Cust' || (!marbleUnit && !sql.has(file.kind))) continue;
    if (!file.members.some(member => !member.declaration && (!marbleUnit || marbleDefinition(member)))) continue;
    const definitions = marbleUnit ? allDefinitions(includedUnits(marbleUnit), false,
      file.kind === 'fragment' ? undefined : file.kind) : new Map();
    if (!marbleUnit) {
      const linked = out[file.id].filter(edge => edge.kind === 'layers').map(edge => files[edge.target]);
      for (const baseFile of linked.length ? linked : coreFiles.get(fragmentKey(file)) ?? []) {
        for (const member of baseFile.members) {
          if (!member.declaration) groupBy(definitions, definitionKey(member), { file: baseFile, member });
        }
      }
    }

    for (const member of file.members) {
      if (member.declaration || (marbleUnit && !marbleDefinition(member))) continue;
      const marked = overrideAnnotation(member);
      const namespace = marbleUnit ? section(file, member) : undefined;
      const lower = definitions.get(definitionKey(member))?.filter(entry => {
        if (namespace && entry.namespace && namespace !== entry.namespace) return false;
        if (entry.file.layer === 'Core') return true;
        // A distinct declaration in a pure Cust unit can be the generated base.
        return marked && entry.member !== member && !overrideAnnotation(entry.member) &&
          !entry.unit?.files.some(base => base.layer === 'Core');
      }) ?? [];
      const base = lower.find(entry => entry.file.layer === 'Core' &&
        (marbleUnit ? entry.unit === marbleUnit : entry.member.signature === member.signature));
      if (base && !marked) {
        redeclared.add(member);
        issues[file.id].push({ code: 'MISSING_OVERRIDE', severity: 'error', kind: member.kind, name: member.name,
          line: member.line, candidates: [base.file.id], evidence: [
            location(file, member.line, 'Cust redeclares ' + member.name + '.'),
            location(base.file, base.member.line, 'Core already declares this construct.')],
          reason: 'This Cust declaration redeclares ' + member.name + ' without a layer annotation.',
          fix: 'Add @Override to extend the lower declaration, or give the Cust construct its own name.' });
        continue;
      }
      if (lower.length || !marked) continue;
      const models = modelsByName.get(modelKey(file)) ?? [];
      if (!marbleUnit && generatedRoutine(file, member, models, coreFiles.has(fragmentKey(file)))) continue;
      const mayBeGenerated = Boolean(marbleUnit || models.length);
      issues[file.id].push({ code: 'OVERRIDE_NO_BASE', severity: marbleUnit ? 'info' : 'warning',
        kind: member.kind, name: member.name, line: member.line,
        evidence: [location(file, member.line, 'The declaration is marked @' + (member.annotation.toLowerCase() === 'override' ? 'Override' : 'Overtake') + '.')],
        reason: 'No source declaration was found for the base of ' + member.name + '.',
        fix: 'Check the lower layers and any generated source for this declaration before changing the annotation.',
        ...(mayBeGenerated ? { assumption: 'The base can be generated at build time.' } : {}) });
    }
  }
  return redeclared;
}

function annotateFileCycles(files, out, byFile, issues, scope) {
  const moves = [];
  for (const file of files) {
    for (const issue of issues[file.id]) {
      if (issue.code !== 'INCLUDE_CYCLE' || !issue.candidates?.length) continue;
      const members = issue.candidates;
      const path = members.map((id, i) => out[id].find(edge =>
        edge.kind === 'include' && edge.target === members[(i + 1) % members.length]));
      if (path.some(edge => !edge)) continue;
      const custom = path.filter(edge => files[edge.source].layer === 'Cust');
      if (custom.length && scope === 'core') continue;
      const anchor = custom.find(edge => byFile[edge.source]?.files.some(variant => variant.layer === 'Core')) ??
        custom[0] ?? path.at(-1);
      const start = path.indexOf(anchor);
      const explanation = [...path.slice(start), ...path.slice(0, start)];
      Object.assign(issue, { name: anchor.name, line: anchor.line, severity: 'error',
        candidates: explanation.map(edge => edge.source), evidence: explanation.map(edge => includeLocation(files, edge)),
        reason: custom.length ? 'The fragment includes form a cycle when Cust is included.' : 'The fragment includes form a cycle in Core.',
        ...(custom.length ? { fix: 'Review the Cust include at the start of this path and break the cycle.' } : {}),
      });
      if (anchor.source !== file.id) moves.push({ from: file.id, to: anchor.source, issue });
    }
  }
  for (const { from, to, issue } of moves) {
    issues[from].splice(issues[from].indexOf(issue), 1);
    issues[to].push(issue);
  }
}

function checkCustCycles(files, { units, byFile }, issues) {
  const reported = new Set();
  for (const origin of units) {
    if (origin.kind !== 'fragment') continue;
    for (const [target, variants] of origin.links) {
      const start = variants.Cust;
      if (!start || variants.Core || target === origin) continue;
      const reached = includedUnits(target, false, origin);
      if (!reached.has(origin)) continue;
      const path = [];
      for (let edge = reached.get(origin); edge; edge = reached.get(byFile[edge.source])) path.push(edge);
      if (path.every(edge => files[edge.source].layer === 'Cust')) continue;
      path.push(start);
      path.reverse();
      const members = path.map(edge => byFile[edge.source].id);
      const first = members.indexOf(Math.min(...members));
      const key = [...members.slice(first), ...members.slice(0, first)].join('/');
      if (reported.has(key)) continue;
      reported.add(key);
      issues[start.source].push({ code: 'CUST_INCLUDE_CYCLE', severity: 'error', kind: 'include', name: start.name,
        line: start.line, candidates: path.map(edge => edge.target),
        evidence: path.map(edge => includeLocation(files, edge)),
        reason: 'The effective fragment cycle appears after Core and Cust are combined.',
        fix: 'Break the circular include path by moving the shared declarations into a separate fragment.' });
    }
  }
}

export function analyzeDependencies({ files, out, issues = files.map(() => []) }, { scope = 'cust' } = {}) {
  const layer = scope.toLowerCase();
  checkDeployment(files, out, issues, layer);
  const graph = marbleGraph(files, out);
  annotateFileCycles(files, out, graph.byFile, issues, layer);
  const redeclared = layer === 'core' ? new Set() : checkOverrides(files, out, graph, issues);
  if (layer !== 'core') checkCustCycles(files, graph, issues);
  checkDuplicates(files, graph, issues, layer, redeclared);
  return issues;
}
