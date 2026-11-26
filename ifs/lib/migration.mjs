import { indexRelease } from './index.mjs';
import { compareReleases } from './queries.mjs';
import { inspectPatchAnchors } from './patch-impact.mjs';
import { observeCoreColumnAmbiguity } from './upgrade-contracts.mjs';
import { inspectDeliveryContinuity } from './delivery-continuity.mjs';
import { classifyReplayEdits } from './replay-evidence.mjs';

const keyOf = f => [f.component, f.kind, f.name.toUpperCase()].join(':');
const riskKey = (file, risk) => [keyOf(file), risk.code, risk.check, risk.referenceKey ?? risk.member.toUpperCase()].join(':');
const fileFinding = risk => ['DEPENDENCY_LOST', 'NEW_DIAGNOSTIC'].includes(risk.code);

export function updateKind(before, after) {
  const release = name => /^(\d{2})\.([12])\.(\d+)$/.exec(name);
  const a = release(before), b = release(after);
  if (!a || !b) return 'Upgrade';
  return a[1] === b[1] && a[2] === b[2] ? 'Service Update' : 'Release Update';
}

function onlyUnits(files, layer) {
  const groups = new Map();
  for (const file of files) {
    if (file.layer !== layer) continue;
    const key = keyOf(file);
    groups.set(key, groups.has(key) ? null : file);
  }
  return groups;
}

function correlate(projected, delivered, predictions, observed, baseline, deliveredCoreIds) {
  const previous = onlyUnits(baseline.files, 'Cust');
  const shipped = onlyUnits(delivered.files, 'Cust');
  const current = new Map();
  for (const risk of observed.risks) {
    const key = riskKey(delivered.files[risk.id], risk);
    const occurrences = current.get(key) ?? [];
    occurrences.push(risk);
    current.set(key, occurrences);
  }
  const used = new Set();
  const rows = predictions.risks.map(risk => {
    const predicted = projected.files[risk.id];
    const key = keyOf(predicted);
    const old = previous.get(key);
    const actual = shipped.get(key);
    const id = riskKey(predicted, risk);
    used.add(id);
    const deliveredColumn = observeCoreColumnAmbiguity(projected, delivered, risk, actual, deliveredCoreIds);
    let state, reason;
    if (shipped.has(key) && !actual) {
      state = 'ambiguous';
      reason = 'Multiple delivered Cust artifacts have the same identity.';
    } else if (!actual) {
      state = 'removed';
      reason = 'There is no uniquely matching Cust artifact in the delivered tree.';
    } else if (old?.hash === actual.hash) {
      state = 'unchanged';
      reason = 'The delivered Cust artifact is byte-for-byte identical.';
    } else if (current.has(id) || deliveredColumn) {
      state = 'still-reported';
      reason = 'The delivered file changed and the same analysis still reports this risk.';
    } else if (risk.code === 'DEPENDENCY_LOST') {
      const name = risk.member.toUpperCase();
      const reopened = delivered.out[actual.id].find(e => e.name.toUpperCase() === name);
      const unresolved = delivered.issues[actual.id].some(e => e.name.toUpperCase() === name);
      state = reopened || !unresolved ? 'addressed' : 'edited';
      reason = reopened ? 'The named reference resolves in the delivered index.' : unresolved ?
        'Other findings still mention this reference.' : 'The failing reference is no longer observed in the delivered artifact.';
    } else {
      state = 'addressed';
      reason = 'The Cust artifact was edited and the same risk no longer appears in the delivered analysis.';
    }
    const occurrences = current.get(id) ?? [];
    const members = actual?.members.filter(member => member.name.toUpperCase() === risk.member.toUpperCase()) ?? [];
    const deliveredLine = deliveredColumn?.line ?? (old && actual && old.hash === actual.hash ? risk.line :
      occurrences.length === 1 ? occurrences[0].line : members.length === 1 ? members[0].line : null);
    return { ...risk, id: undefined, status: state, evidence: reason, path: predicted.path,
      oldCust: old?.id ?? null, newCust: actual?.id ?? null, oldCustLine: risk.line,
      newCustLine: deliveredLine,
      oldCore: fileFinding(risk) ? null : risk.before ?? null,
      newCore: fileFinding(risk) ? null : risk.after ?? null };
  });
  const changed = observed.items.filter(item => item.layer === 'Cust');
  const predictedCust = new Set(rows.filter(row => row.oldCust !== null).map(row => row.oldCust));
  const oldCore = onlyUnits(baseline.files, 'Core');
  const newCore = onlyUnits(delivered.files, 'Core');
  const edits = changed.map(change => {
    const original = change.before === null ? null : baseline.files[change.before];
    const current = change.after === null ? null : delivered.files[change.after];
    const key = keyOf(current ?? original);
    const baseBefore = oldCore.get(key), baseAfter = newCore.get(key);
    const related = (original ? baseline.out[original.id] : []).find(e => {
      const before = baseline.files[e.target];
      if (before.layer !== 'Core' || e.kind === 'layers') return false;
      const after = newCore.get(keyOf(before));
      // A duplicate target in the new model is ambiguous, not a removed artifact.
      return after ? after.hash !== before.hash : !newCore.has(keyOf(before));
    });
    const status = predictedCust.has(change.before) ? 'forecast-alert' : !original ? 'added-cust' :
      baseBefore && (baseAfter ? baseBefore.hash !== baseAfter.hash : !newCore.has(key)) ? 'core-changed' :
      related ? 'dependency-changed' : 'no-observed-link';
    const target = related && baseline.files[related.target];
    const oldEvidence = status === 'dependency-changed' ? target : baseBefore;
    const newEvidence = status === 'dependency-changed' ? newCore.get(keyOf(target)) : baseAfter;
    return { ...change, state: status, oldCore: oldEvidence?.id ?? null, newCore: newEvidence?.id ?? null,
      sourceLine: status === 'dependency-changed' ? related.line : original?.line };
  });
  return { rows,
    counts: rows.reduce((acc, row) => { acc[row.status] = (acc[row.status] ?? 0) + 1; return acc; }, {}),
    custChanges: changed.length,
    edits,
    editCounts: edits.reduce((acc, edit) => { acc[edit.state] = (acc[edit.state] ?? 0) + 1; return acc; }, {}),
    changedCustWithAlarm: changed.filter(item => predictedCust.has(item.before)).length,
    remainingDeliveredRisks: observed.risks.filter(r => !used.has(riskKey(delivered.files[r.id], r))).length,
    before: baseline.label, target: delivered.label, update: updateKind(baseline.label, delivered.label) };
}

// Forecasting is deliberately finished before the delivered Cust is used for correlation.
export async function migrationReplay(config, baseline, delivered, { cacheDir, onProgress = () => {} } = {}) {
  if (config.length !== 2 || !config.every(release => release.core && release.cust)) return null;
  const projected = await indexRelease({ label: 'Baseline Cust on target Core',
    core: config[1].core, cust: config[0].cust, cacheDir }, onProgress);
  const inputs = new Map([...baseline.files.filter(f => f.layer === 'Cust'), ...delivered.files.filter(f => f.layer === 'Core')]
    .map(f => [f.layer + ':' + f.path, f.hash]));
  if (inputs.size !== projected.files.length || projected.files.some(f => inputs.get(f.layer + ':' + f.path) !== f.hash)) {
    throw Object.assign(new Error('An input changed since the original scan. Reindex the releases before replaying the migration.'),
      { code: 'SOURCE_CHANGED' });
  }
  const predictions = compareReleases(baseline, projected);
  const observed = compareReleases(baseline, delivered);
  predictions.risks.push(...await inspectPatchAnchors(baseline, projected));
  observed.risks.push(...await inspectPatchAnchors(baseline, delivered));

  // Convert projected Core IDs to delivered Core IDs by path. The two graphs index the same Core tree.
  const core = new Map(delivered.files.filter(f => f.layer === 'Core').map(f => [f.path, f.id]));
  const replay = correlate(projected, delivered, predictions, observed, baseline, core);
  await classifyReplayEdits(baseline, delivered, replay);
  for (const row of replay.rows) {
    if (row.newCore !== null) {
      const f = projected.files[row.newCore];
      row.newCore = f?.layer === 'Core' ? core.get(f.path) ?? null : null;
    }
  }
  replay.continuity = await inspectDeliveryContinuity(baseline, delivered, config[1], { onProgress });
  return replay;
}

export function listReplay(replay, options = {}) {
  const query = (options.q ?? '').trim().toLowerCase();
  const showEdits = options.view === 'edits';
  const showContinuity = options.view === 'delivery-continuity';
  const selected = showEdits ? replay.edits : showContinuity ? replay.continuity?.rows ?? [] : replay.rows;
  const filtered = selected.filter(r => (!options.status || (showEdits ? r.state : r.status) === options.status ||
    (showContinuity && r.operations?.classification === options.status)) &&
    (!query || [r.code, r.component, r.path, r.member, r.name, r.oldPath, r.newPath]
      .filter(Boolean).join(' ').toLowerCase().includes(query)));
  const integer = (value, fallback) => Number.isSafeInteger(+value) && +value >= 0 ? +value : fallback;
  const offset = integer(options.offset, 0);
  const limit = Math.min(200, Math.max(1, integer(options.limit, 40)));
  const items = filtered.slice(offset, offset + limit);
  const { rows, edits, continuity, ...summary } = replay;
  const continuitySummary = continuity ? {
    target: continuity.target, scanned: continuity.scanned, substantive: continuity.substantive,
    empty: continuity.empty, incomplete: continuity.incomplete, counts: continuity.counts,
    operationCoverage: continuity.operationCoverage, operationCounts: continuity.operationCounts,
  } : null;
  return { ...summary, continuity: continuitySummary, total: filtered.length, offset,
    items: showEdits || showContinuity || options.withFindingIndex !== '1' ? items :
      items.map(item => ({ ...item, findingIndex: selected.indexOf(item) })) };
}
