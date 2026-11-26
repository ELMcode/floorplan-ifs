import { modelExtensions, sqlExtensions } from './artifact-kinds.mjs';

const format = 'floorplan/ifs-change-blueprint@1';
export const draftLimit = 512 * 1024;
export const draftKinds = [...new Set(['client', 'projection', 'fragment', 'entity', 'plsql', 'plsvc', 'views',
  ...modelExtensions, ...sqlExtensions, 'component', 'mkd', 'test', 'documentation'])];

function field(value, max) {
  if (typeof value !== 'string' || value.length > max) throw new Error('A blueprint text field is missing or exceeds its size limit.');
  return value;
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
        note: field(step.note, 800), test: field(step.test, 800), dependsOn: [...new Set(step.dependsOn)] };
    }) };
}

export function saveDraft(blueprint) {
  return JSON.stringify({ format, blueprint: draftModel(blueprint) }, null, 2);
}

export function readDraft(text) {
  if (typeof text !== 'string' || text.length > draftLimit) throw new Error('Choose a blueprint JSON file up to 512 KiB.');
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('The selected file contains invalid JSON.'); }
  if (value?.format !== format) throw new Error('Choose an editable Floorplan IFS blueprint draft.');
  return draftModel(value.blueprint);
}
