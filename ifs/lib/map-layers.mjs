const ui = new Set(['client', 'app', 'offline', 'lobbyelement']);
const routines = new Set(['plsql', 'api', 'apy', 'generated-method']);
const data = new Set(['entity', 'enumeration', 'view', 'views', 'table', 'materialized-view', 'column', 'attribute',
  'storage', 'ddlsource', 'dmlsource', 'cre', 'upg', 'cdb']);

function lane({ artifactKind, kind }) {
  const artifact = artifactKind ?? kind;
  if (kind === 'generated-method') return 'plsql';
  if (data.has(kind) && (kind !== 'attribute' || data.has(artifact))) return 'data';
  if (ui.has(artifact)) return 'client';
  if (artifact === 'projection') return 'projection';
  if (artifact === 'plsvc') return 'service';
  if (routines.has(artifact)) return 'plsql';
  if (data.has(artifact)) return 'data';
  if (artifact === 'fragment') return 'fragment';
  return 'support';
}

export function mapArchitecture(records, evidence) {
  const nodes = new Map(records.map(([id, record]) => [id, { lane: lane(record), layer: record.layer, component: record.component }]));
  const bases = new Map(), overlays = new Map();
  for (const { from, to } of evidence) {
    const source = nodes.get(from), base = nodes.get(to);
    if (source?.layer !== 'Cust' || base?.layer !== 'Core' || source.component !== base.component || source.lane !== base.lane) continue;
    if (!bases.has(from)) bases.set(from, new Set());
    if (!overlays.has(to)) overlays.set(to, new Set());
    bases.get(from).add(to);
    overlays.get(to).add(from);
  }
  const pairs = [];
  for (const [cust, targets] of bases) {
    const [base] = targets;
    if (targets.size === 1 && overlays.get(base).size === 1) pairs.push({ cust, base });
  }
  return { nodes: Object.fromEntries(nodes), pairs };
}
