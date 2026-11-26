import { renderMap } from '../../skills/floorplan/scripts/lib/map-page.mjs';
import { draftKinds, stepTracking } from './blueprint-model.mjs';
import { linkStates } from './blueprint-sources.mjs';

const limit = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const readKinds = new Set(draftKinds);

export function reviewBlueprint(input) {
  if (!Array.isArray(input?.steps) || !input.steps.length || input.steps.length > 40) {
    throw new Error('Enter between 1 and 40 blueprint steps.');
  }
  const title = limit(input.title, 120);
  if (!title) throw new Error('Enter a blueprint title.');
  const steps = input.steps.map((entry, id) => {
    const name = limit(entry?.name, 140);
    const component = limit(entry?.component, 30).toUpperCase();
    const kind = limit(entry?.kind, 30);
    if (!name || !/^[A-Z][A-Z0-9_]*$/.test(component) || !readKinds.has(kind)) {
      throw new Error('Each step needs a name, IFS component and supported artifact type.');
    }
    const dependsOn = [...new Set((Array.isArray(entry.dependsOn) ? entry.dependsOn : []).filter(Number.isSafeInteger))];
    if (dependsOn.some(other => other < 0 || other >= input.steps.length)) throw new Error('A step refers to an unknown dependency.');
    return { id, name, component, kind, note: limit(entry.note, 800), test: limit(entry.test, 800), dependsOn,
      ...stepTracking({ ...entry, component }) };
  });
  const issues = [];
  for (const step of steps) {
    if (step.kind === 'other' && !step.plannedKind?.trim()) issues.push({ step: step.id, severity: 'medium',
      title: 'Planned file type is missing', message: 'Enter the file type you intend to create.' });
    if (!step.test) issues.push({ step: step.id, severity: 'medium', title: 'Acceptance criteria are missing', message: 'Describe the test and its expected behavior.' });
    if (step.report && !step.report.evidence.trim()) issues.push({ step: step.id, severity: 'medium',
      title: 'Reported result has no evidence', message: 'Record what happened or give a test-run reference.' });
    if (['failed', 'blocked'].includes(step.report?.status)) issues.push({ step: step.id, severity: 'high',
      title: 'Manually reported test ' + step.report.status, message: step.report.evidence || 'Review the test outcome.' });
    if (step.kind === 'ddlsource' && !step.dependsOn.length) {
      issues.push({ step: step.id, severity: 'medium', title: 'Schema change needs an ordering review',
        message: 'Review the owning entity, the deployment prerequisite and the application change that consumes it.' });
    }
    const seen = new Set(), queue = [...step.dependsOn];
    for (const id of queue) {
      if (id === step.id) {
        issues.push({ step: id, severity: 'high', title: 'Plan dependencies contain a cycle',
          message: 'This step lists itself as a direct or indirect prerequisite.' });
        break;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...steps[id].dependsOn);
    }
  }
  return { title, reference: limit(input.reference, 80), summary: limit(input.summary, 800), steps, issues };
}

export function renderBlueprint(plan) {
  const refs = id => 'n:plan-' + id;
  function stepDetails(step) {
    const linkText = (key, label) => step[key] && [label, step[key].release, step[key].layer, step[key].path,
      linkStates[step[key + 'State']]].filter(Boolean).join(' · ');
    return [step.note, linkText('source', 'Indexed artifact') || ['Planned artifact', step.targetRelease, step.plannedPath || step.name].filter(Boolean).join(' · '),
      step.test && 'Acceptance criteria · ' + step.test, linkText('testSource', 'Test source'),
      step.report ? 'Manually reported ' + step.report.status + ' · ' + step.report.at : 'Test status · Not run',
      step.report?.evidence && 'Observed outcome / evidence · ' + step.report.evidence, step.resultScope].filter(Boolean).join('\n\n');
  }
  const graph = {
    schema: 'floorplan/graph@1',
    meta: { rootName: 'IFS design', audience: 'developer', agent: 'none', root: null, repos: [],
      blueprint: { source: 'IFS workbench', stack: ['IFS Cloud', 'Cust'], assumptions: [] },
      exported: { at: new Date().toISOString() }, counts: { files: plan.steps.length, loc: 0, unassigned: 0 } },
    project: { name: plan.title, summary: [plan.reference, plan.summary].filter(Boolean).join(' · ') },
    nodes: plan.steps.map(s => ({ id: 'plan-' + s.id, label: s.name, parent: null, kind: 'feature',
      summary: [s.component, s.plannedKind || s.kind, s.layer || 'Cust'].join(' · '), details: stepDetails(s),
      paths: [], packages: [], hosts: [], tags: [], stats: { files: 1, loc: 0, repos: [], endpoints: 0 } })),
    files: [], routes: [], links: plan.steps.flatMap(s => s.dependsOn.map(other => ({ a: refs(s.id), b: refs(other), k: 'config', w: 1 }))),
    flows: [{ id: 'plan-review', title: 'Review the change', steps: plan.steps.map(s => ({
      ref: refs(s.id), title: s.name, note: stepDetails(s)
    })) }],
    tour: [], screens: []
  };
  return renderMap(graph, { policy: 'export', extensions: ['ui/05-theme.js', 'ui/06-blueprint.js', 'ui/40-tour.js'] });
}
