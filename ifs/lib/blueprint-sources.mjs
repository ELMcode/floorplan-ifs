import { reviewKey } from './review.mjs';
import { searchArtifacts } from './queries.mjs';
import { draftKinds, testKinds, verificationBasis } from './blueprint-model.mjs';

export function blueprintSource(index, file) {
  return { release: index.label, layer: file.layer, component: file.component, kind: file.kind,
    path: file.path, key: reviewKey(index, file), hash: file.hash };
}

export function blueprintFiles(index, options) {
  const { component, layer, kind } = options;
  if (!component || !index.components.has(component.toUpperCase()) || !draftKinds.includes(kind) ||
      (layer && !['Cust', 'Core'].includes(layer)) || (options.mode === 'test' && !testKinds.includes(kind))) {
    return { total: 0, items: [] };
  }
  const page = searchArtifacts(index, { component, layer, kind, q: options.q, limit: 12 });
  return { total: page.total, items: page.items.map(file => blueprintSource(index, index.files[file.id])) };
}

function testStem(file) {
  return file.path.split('/').at(-1).replace(/\.[^.]+$/, '').replace(/-(Core|Cust|Base|Ext)$/i, '').toLowerCase();
}

export function relatedBlueprintTests(index, id) {
  const file = index.files[id], choices = new Map();
  if (file.kind === 'projection') {
    for (const edge of index.incoming[id]) {
      const test = index.files[edge.source];
      if (edge.kind === 'rest-test' && test.kind === 'mkd') choices.set(test, 'References this projection');
    }
  }
  if (['plsql', 'plsvc'].includes(file.kind)) {
    const stem = testStem(file);
    for (const candidate of index.components.get(file.component) || []) {
      const test = index.files[candidate];
      if (['pltst', 'plsvt'].includes(test.kind) && testStem(test) === stem) choices.set(test, 'Same component and filename stem');
    }
  }
  return { total: choices.size, items: [...choices].sort(([a], [b]) => Number(b.layer === file.layer) - Number(a.layer === file.layer) ||
    a.path.localeCompare(b.path, 'en')).slice(0, 12).map(([test, reason]) => ({ source: blueprintSource(index, test), reason })) };
}

export const linkStates = {
  matched: 'Matches the saved source', changed: 'Source changed since linking', unavailable: 'Source unavailable or moved',
  outdated: 'Source on disk differs from the index or is unreadable', release: 'Linked release unavailable'
};

export async function resolveBlueprintSource(indexes, link, readIndexed) {
  const release = indexes.findIndex(index => index.label === link.release);
  if (release < 0) return { state: 'release' };
  const index = indexes[release];
  for (const id of index.components.get(link.component) || []) {
    const file = index.files[id];
    if (file.layer !== link.layer || file.kind !== link.kind || file.path !== link.path || reviewKey(index, file) !== link.key) continue;
    if (await readIndexed(index, id) === null) return { state: 'outdated' };
    return { state: file.hash === link.hash ? 'matched' : 'changed', release, id };
  }
  return { state: 'unavailable' };
}

export async function verifyBlueprintLinks(plan, indexes, readIndexed) {
  const resolved = new Map();
  for (const step of plan.steps) {
    let needsReview = false;
    for (const [key, label] of [['source', 'Artifact'], ['testSource', 'Test source']]) {
      const link = step[key];
      if (!link) continue;
      const cacheKey = JSON.stringify(link);
      if (!resolved.has(cacheKey)) resolved.set(cacheKey, await resolveBlueprintSource(indexes, link, readIndexed));
      const { state } = resolved.get(cacheKey);
      step[key + 'State'] = state;
      if (state === 'matched') continue;
      needsReview = true;
      plan.issues.push({ step: step.id, severity: 'medium', title: label + ' needs review', message: linkStates[state] + ' · ' + link.path });
    }
    if (step.report && (needsReview || step.report.basis !== verificationBasis(step))) {
      step.resultScope = 'Historical result · review the current step and linked revisions';
      plan.issues.push({ step: step.id, severity: 'medium', title: 'Reported outcome needs reconfirmation', message: step.resultScope });
    }
  }
  return plan;
}
