import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const graph = { nodes: [{ id: 'component-DEMO', label: 'DEMO', kind: 'feature', summary: 'Core and Cust', stats: { files: 2, loc: 30 } },
  { id: 'artifact-0', label: 'Service', kind: 'api', summary: 'Routine', stats: { files: 1, loc: 8 } },
  { id: 'object-1', label: 'Verify_', kind: 'api', summary: 'Declaration', stats: { files: 1, loc: 8 } }],
  files: [], routes: [], links: [{ a: 'n:component-DEMO', b: 'n:artifact-0', k: 'call', w: 1 }],
  ifs: { release: 0, generation: 3, label: 'Fixture release', home: '/', linesByNode: { 'n:object-1': 8 }, filesByNode: { 'n:artifact-0': 0, 'n:object-1': 2 }, items: {
    'n:component-DEMO': '/?inspectComponent=DEMO', 'n:artifact-0': '/?id=0',
    'n:object-1': '/?object=2%2F8%3Aprocedure%3AVERIFY_&execution=effective' } } };
function viewer() {
  const runtime = vm.createContext({ location: { origin: 'http://127.0.0.1:4000', search: '' }, URL, URLSearchParams });
  vm.runInContext(read('../skills/floorplan/assets/graph-query.js'), runtime);
  const contexts = [], state = {}, buttons = new Map();
  let flow, copyContext;
  runtime.window = { ifsAssistantContext: { open(context) { contexts.push(JSON.parse(JSON.stringify(context))); } },
    Floorplan: { graph, query: runtime.createGraphQuery(graph), state, refreshPanel() {}, addPanelSection() {},
      addHeaderButton(options) { buttons.set(options.label, options.onClick); },
      setFlowProvider(label, builder) { flow = builder; },
      setContextExporter(handler) { copyContext = handler; } } };
  vm.runInContext(read('../ifs/assets/ifs-map.js'), runtime);
  return { contexts, state, buttons, flow, copyContext };
}

test('map Copy context for AI opens the panel with the release, selected component, file or exact object occurrence', () => {
  const { contexts, state, buttons, copyContext } = viewer();
  buttons.get('Copy context for AI')();
  assert.deepEqual(contexts.pop(), { release: 0, generation: 3, label: 'Fixture release' });
  state.selected = 'n:component-DEMO';
  copyContext();
  assert.deepEqual(contexts.pop(), { release: 0, generation: 3, component: 'DEMO', label: 'DEMO' });
  state.selected = 'n:artifact-0';
  copyContext();
  assert.deepEqual(contexts.pop(), { release: 0, generation: 3, id: 0, label: 'Service' });
  copyContext(['n:object-1']);
  assert.deepEqual(contexts.pop(), { release: 0, generation: 3, id: 2, line: 8, ref: '2/8:procedure:VERIFY_', execution: 'effective', label: 'Verify_' });
  copyContext(['n:component-DEMO', 'n:artifact-0']);
  assert.deepEqual(contexts.pop(), { generation: 3, label: 'Map connection', selections: [
    { release: 0, generation: 3, component: 'DEMO', label: 'DEMO' },
    { release: 0, generation: 3, id: 0, label: 'Service' },
  ] });
});

test('guided paths between map items continue to use the local graph', () => {
  const { flow, contexts } = viewer();
  const route = flow({ question: 'from DEMO to Service', mode: 'flow', context: [] });
  assert.equal(route.steps.length, 2);
  assert.equal(route.steps[1].id, 'n:artifact-0');
  assert.deepEqual(contexts, []);
});
