import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('IFS map registers a local provider and uses the public Floorplan graph query API', async () => {
  const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  const scope = vm.createContext({});
  vm.runInContext(read('../skills/floorplan/assets/graph-query.js'), scope);
  const graph = { nodes: [{ id:'demo',label:'DEMO',kind:'feature',summary:'Core and Cust', stats:{files:2,loc:30} },
    { id:'service',label:'Service',kind:'api',summary:'Routine',stats:{files:1,loc:8} }],
    files: [], routes: [], links: [{ a:'n:demo', b:'n:service', k:'call', w:1 }], ifs: { filesByNode: {}, home: '/', items: {}, localAi: false } };
  const query = scope.createGraphQuery(graph);
  const indexed = scope.createGraphQuery({ ...graph, project: { name: 'Demo' }, meta: {
    ifsMapLevel: 'components', counts: { files: 3, loc: 38, projectionFiles: 1 } },
    nodes: graph.nodes.map(n => ({ ...n, stats: { ...n.stats, projectionFiles: 1 } })) });
  assert.equal(indexed.overview().counts.files, 3);
  assert.equal(indexed.show('n:demo').size.projectionFiles, 1);
  assert.equal(indexed.show('n:demo').endpoints, undefined);
  let provider;
  scope.window = { Floorplan: { graph, query, state: {}, addHeaderButton() {}, addPanelSection() {},
    refreshPanel() {}, setAskProvider(label, implementation) { assert.equal(label,'IFS index'); provider = implementation; } } };
  vm.runInContext(read('../ifs/assets/ifs-map.js'), scope);
  const result = await provider({ question:'DEMO',context:[] });
  assert.match(result.answer, /DEMO.*Core and Cust/);
  assert.equal(result.items[0].id, 'n:demo');
  const flow = await provider({ question:'from DEMO to Service', mode:'flow', context:[] });
  assert.equal(flow.steps.length, 2);
  assert.equal(flow.steps[1].id, 'n:service');
});

test('model answers on the map include cited occurrences after the first page and identify unmatched IDs', async () => {
  const graph = { ifs: { filesByNode: { selected: 0 }, release: 0, generation: 1, localAi: true } };
  const query = { find: () => [], exists: () => true, brief: () => ({ description: 'Test artifact' }) };
  const evidence = Array.from({ length: 18 }, (_, i) => ({ ref: 'E' + (i + 1), file: 'Caller.plsql',
    line: 15 + i, layer: 'Core', text: 'Index fact' }));
  let ask;
  const map = { graph, query, state: { selected: 'selected' }, addHeaderButton() {}, addPanelSection() {},
    refreshPanel() {}, setAskProvider(label, handler) { ask = handler; } };
  const fetch = async url => ({ ok: true, json: async () => url === '/api/state' ? { token: 'fixture' } :
    { answer: 'Claim [E18] and [E88].', evidence, citations: { cited: ['E18'], note: 'Unrecognized evidence references: E88.' } } });
  vm.runInNewContext(fs.readFileSync(new URL('../ifs/assets/ifs-map.js', import.meta.url), 'utf8'),
    { window: { Floorplan: map }, fetch, URLSearchParams });
  const answer = await ask({ question: 'Which call?', context: [], progress() {} });
  assert.match(answer.answer, /\[E18\] Core · Caller.plsql · L32/);
  assert.match(answer.answer, /Unrecognized evidence references: E88/);
  assert.doesNotMatch(answer.answer, /\[E1\]/);
});
