const maxArtifacts = 10;
const maxSources = 20;
const maxRelationships = 12;
const key = (release, id) => release + '/' + id;
const validId = value => Number.isSafeInteger(value) && value >= 0;
const validLine = value => Number.isSafeInteger(value) && value > 0;

function evidenceCatalog(indexes) {
  const artifacts = new Map(), sources = new Map();
  let omitted = false;
  function add(release, id, line, label, detail) {
    const file = validId(id) ? indexes[release]?.files[id] : undefined;
    if (!file) return undefined;
    const artifactKey = key(release, id);
    const location = validLine(line) ? line : file.line || 1;
    const sourceKey = artifactKey + ':' + location;
    const current = sources.get(sourceKey);
    if (current) {
      if (detail && !current.detail) current.detail = detail;
      return current;
    }
    if ((!artifacts.has(artifactKey) && artifacts.size === maxArtifacts) || sources.size === maxSources) {
      omitted = true;
      return undefined;
    }
    if (!artifacts.has(artifactKey)) artifacts.set(artifactKey, { key: artifactKey, release, id, name: file.name,
      path: file.path, layer: file.layer, kind: file.kind, component: file.component, line: location });
    const evidence = { key: sourceKey, artifact: artifactKey, release, id, line: location, label, ...(detail && { detail }) };
    sources.set(sourceKey, evidence);
    return evidence;
  }
  return { add, artifacts, sources, limited: () => omitted };
}

function graphRelationships(indexes, artifacts, anchors) {
  const links = new Map();
  const anchorSet = new Set([...anchors.values()].map(anchor => anchor.key));
  let omitted = false;
  for (const source of artifacts.values()) {
    const { release, id } = source;
    for (const edge of indexes[release].out[id] ?? []) {
      const target = key(release, edge.target);
      if (!artifacts.has(target) || target === source.key) continue;
      const identity = [source.key, target, edge.kind, Boolean(edge.inferred)].join('|');
      const locationId = edge.evidence?.id ?? edge.source;
      const line = edge.evidence?.line ?? edge.line;
      const anchored = anchorSet.has(key(release, locationId) + ':' + line);
      const prior = links.get(identity);
      if (prior && (prior.anchored || !anchored)) continue;
      const evidenceFile = indexes[release].files[locationId];
      if (!evidenceFile || !validLine(line)) continue;
      if (!prior && links.size >= maxRelationships) {
        omitted = true;
        const replace = anchored && [...links].find(([, link]) => !link.anchored);
        if (!replace) continue;
        links.delete(replace[0]);
      }
      links.set(identity, { from: source.key, to: target, kind: edge.kind, inferred: Boolean(edge.inferred), name: edge.name, anchored,
        source: { release, id: locationId, path: evidenceFile.path, line } });
    }
  }
  return { relationships: [...links.values()].sort((left, right) => Number(right.anchored) - Number(left.anchored)), omitted };
}

function occurrencePeers(index, primary, add, artifacts) {
  for (const edge of index.out[primary.id] ?? []) {
    if (edge.line === primary.line && !edge.inferred && !artifacts.has(key(primary.release, edge.target))) {
      add(primary.release, edge.target, undefined, 'Indexed reference');
    }
  }
}

export function findingContext(indexes, request) {
  const { kind, release, id, item } = request;
  if (!item) return null;
  const { add, artifacts, sources, limited } = evidenceCatalog(indexes);
  const diffs = [];
  let primary;
  const compare = (label, before, after, beforeLine, afterLine) => {
    const role = label.replace(/ diff$/, '').toLowerCase();
    const left = add(0, before, beforeLine, 'Baseline ' + role);
    const right = add(1, after, afterLine, 'Target ' + role);
    if (left && right) diffs.push({ label, before: left.id, after: right.id, beforeLine: left.line, afterLine: right.line });
    return left ?? right;
  };
  if (kind === 'diagnostic') {
    primary = add(release, id, item.line, 'Finding location');
    if (!primary) return null;
    for (const evidence of item.evidence ?? []) add(release, evidence.id ?? id, evidence.line,
      evidence.added ? 'Added Cust declaration' : 'Supporting source', evidence.message ?? evidence.name);
    for (const candidate of item.candidates ?? []) {
      if (!artifacts.has(key(release, candidate))) add(release, candidate, undefined, 'Candidate artifact');
    }
    occurrencePeers(indexes[release], primary, add, artifacts);
  } else if (kind === 'upgrade') {
    primary = add(1, item.id, item.line, 'Affected source');
    if (!primary) return null;
    compare('Supporting source diff', item.before, item.after, item.beforeLine, item.afterLine);
    occurrencePeers(indexes[1], primary, add, artifacts);
  } else if (kind === 'forecast') {
    primary = compare('Cust source diff', item.oldCust, item.newCust, item.oldCustLine, item.newCustLine);
    const core = compare('Core source diff', item.oldCore, item.newCore, item.beforeLine, item.afterLine);
    primary ??= core;
    if (!primary) return null;
  } else return null;

  const { relationships, omitted } = graphRelationships(indexes, artifacts, sources);
  const file = artifacts.get(primary.artifact);
  return { kind, primary, artifacts: [...artifacts.values()], sources: [...sources.values()], relationships, diffs,
    truncated: limited() || omitted,
    finding: { code: item.code, name: item.name ?? item.member ?? file.name, line: primary.line,
      kind: item.kind, severity: item.severity, reason: item.reason ?? item.message, assumption: item.assumption, fix: item.fix,
      expected: item.expected, actual: item.actual,
      ...(kind === 'forecast' && { observed: item.evidence }) } };
}
