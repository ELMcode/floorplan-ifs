import { modelExtensions, sqlExtensions } from './artifact-kinds.mjs';

const format = 'floorplan/ifs-change-blueprint@1';
export const draftLimit = 512 * 1024;
export const testOutcomes = ['passed', 'failed', 'blocked'];
export const testKinds = ['pltst', 'mkd', 'plsvt'];
export const planOnlyKinds = ['test', 'documentation', 'other'];
export const draftKinds = [...new Set(['client', 'projection', 'fragment', 'entity', 'plsql', 'plsvc', 'views',
  ...modelExtensions, ...sqlExtensions, 'component', 'mkd', ...planOnlyKinds])];

function field(value, max) {
  if (typeof value !== 'string' || value.length > max) throw new Error('A blueprint text field is missing or exceeds its size limit.');
  return value;
}

function relativePath(value) {
  field(value, 1024);
  if (value && (/[\\:\x00-\x1f]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..'))) {
    throw new Error('Use a relative artifact path with forward slashes.');
  }
  return value;
}

export function sourceIdentity(value) {
  if (!value || !['Cust', 'Core'].includes(value.layer) || !draftKinds.includes(value.kind) || planOnlyKinds.includes(value.kind) ||
      !/^[a-f0-9]{64}$/.test(value.key) || !/^[A-Za-z0-9_-]{43}$/.test(value.hash) ||
      !value.release || !value.component || !value.path) throw new Error('Invalid indexed blueprint link.');
  return { release: field(value.release, 256), layer: value.layer, component: field(value.component, 80),
    kind: value.kind, path: relativePath(value.path), key: value.key, hash: value.hash };
}

// Store the scope as text so a reported outcome survives edits as a historical observation.
export function verificationBasis(step) {
  const version = link => link ? [link.release, link.key, link.hash] : null;
  return JSON.stringify([step.name.trim(), step.component.trim().toUpperCase(), step.kind, step.layer || 'Cust',
    step.targetRelease || step.source?.release || '', step.plannedKind || '', step.plannedPath || '', step.note.trim(), step.test.trim(),
    version(step.source), version(step.testSource)]);
}

export function stepTracking(step) {
  const extra = {};
  if (step.targetRelease) extra.targetRelease = field(step.targetRelease, 256);
  if (step.kind === 'other' && step.plannedKind) extra.plannedKind = field(step.plannedKind, 60);
  if (step.layer !== undefined) {
    if (!['Cust', 'Core'].includes(step.layer)) throw new Error('Choose a supported blueprint layer.');
    extra.layer = step.layer;
  }
  if (step.plannedPath) extra.plannedPath = relativePath(step.plannedPath);
  if (step.source) {
    extra.source = sourceIdentity(step.source);
    if (extra.source.component !== step.component.toUpperCase() || extra.source.kind !== step.kind ||
        extra.source.layer !== (step.layer || 'Cust') || (extra.targetRelease && extra.targetRelease !== extra.source.release) ||
        extra.plannedPath) throw new Error('The linked artifact differs from the step target.');
  }
  if (step.testSource) {
    extra.testSource = sourceIdentity(step.testSource);
    if (!testKinds.includes(extra.testSource.kind)) throw new Error('Choose an indexed IFS test source.');
  }
  if (step.report) {
    const { status, evidence, at, basis } = step.report;
    if (!testOutcomes.includes(status) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at) ||
        !Number.isFinite(Date.parse(at))) throw new Error('Invalid manually reported test result.');
    extra.report = { status, evidence: field(evidence, 1600), at, basis: field(basis, 32768) };
  }
  return extra;
}

// Drafts deliberately allow unfinished steps. Review applies the implementation checks.
function draftModel(value) {
  if (!Array.isArray(value?.steps) || !value.steps.length || value.steps.length > 40) throw new Error('A draft must contain 1 to 40 steps.');
  return { title: field(value.title, 120), reference: field(value.reference ?? '', 80),
    summary: field(value.summary, 800), steps: value.steps.map(step => {
      if (!draftKinds.includes(step?.kind)) throw new Error('The draft contains an unsupported artifact type.');
      if (!Array.isArray(step.dependsOn) || step.dependsOn.length > 40 ||
          step.dependsOn.some(i => !Number.isSafeInteger(i) || i < 0 || i >= value.steps.length)) {
        throw new Error('A draft prerequisite points outside the plan.');
      }
      return { name: field(step.name, 140), component: field(step.component, 30), kind: step.kind,
        note: field(step.note, 800), test: field(step.test, 800), dependsOn: [...new Set(step.dependsOn)], ...stepTracking(step) };
    }) };
}

export function saveDraft(blueprint) {
  const text = JSON.stringify({ format, blueprint: draftModel(blueprint) }, null, 2);
  if (new TextEncoder().encode(text).length > draftLimit) throw new Error('This draft exceeds 512 KiB. Shorten the step notes or evidence.');
  return text;
}

export function readDraft(text) {
  if (typeof text !== 'string' || text.length > draftLimit) throw new Error('Choose a blueprint JSON file up to 512 KiB.');
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('The selected file contains invalid JSON.'); }
  if (value?.format !== format) throw new Error('Choose an editable Floorplan IFS blueprint draft.');
  return draftModel(value.blueprint);
}
