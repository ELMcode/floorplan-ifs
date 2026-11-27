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
    files: [], routes: [], links: [{ a:'n:demo', b:'n:service', k:'call', w:1 }], ifs: { filesByNode: {}, home: '/', items: {}, aiProvider: null, aiRevision: 0 } };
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
  const aiProvider = { kind: 'custom', baseUrl: 'https://fixture.invalid/v1', model: 'fixture' };
  const graph = { ifs: { filesByNode: { selected: 0 }, release: 0, generation: 1, aiProvider, aiRevision: 8 } };
  const query = { find: () => [], exists: () => true, brief: () => ({ description: 'Test artifact' }) };
  const evidence = Array.from({ length: 18 }, (_, i) => ({ ref: 'E' + (i + 1), file: 'Caller.plsql',
    line: 15 + i, layer: 'Core', text: 'Index fact' }));
  let ask;
  const map = { graph, query, state: { selected: 'selected' }, addHeaderButton() {}, addPanelSection() {},
    refreshPanel() {}, setAskProvider(label, handler) { ask = handler; } };
  let current = { token: 'fixture', generation: 1, aiProvider, aiRevision: 8 };
  const sent = [];
  const fetch = async (url, options) => {
    if (url === '/api/state') return { ok: true, json: async () => current };
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ answer: 'Claim [E18] and [E88].', evidence,
      citations: { cited: ['E18'], note: 'Unrecognized evidence references: E88.' } }) };
  };
  const scope = vm.createContext({ window: { Floorplan: map }, fetch, URLSearchParams });
  for (const asset of ['ai-destination.js', 'ifs-map.js']) {
    vm.runInContext(fs.readFileSync(new URL('../ifs/assets/' + asset, import.meta.url), 'utf8'), scope);
  }
  const answer = await ask({ question: 'Which call?', context: [], progress() {} });
  assert.match(answer.answer, /\[E18\] Core · Caller.plsql · L32/);
  assert.match(answer.answer, /Unrecognized evidence references: E88/);
  assert.doesNotMatch(answer.answer, /\[E1\]/);
  assert.deepEqual(sent, [{ question: 'Which call?', providerRevision: 8 }]);
  for (const update of [{ aiRevision: 9 }, { aiRevision: 10, aiProvider: { ...aiProvider, baseUrl: 'https://changed.invalid/v1' } },
    { aiRevision: 11, aiProvider: null }]) {
    current = { ...current, ...update };
    await assert.rejects(ask({ question: 'Which call?', context: [], progress() {} }), /Review the destination/);
    assert.equal(sent.length, 1);
  }
  current.generation++;
  await assert.rejects(ask({ question: 'Which call?', context: [], progress() {} }), /release index changed/);
  assert.equal(sent.length, 1);
});

test('object map Ask pins the selected declaration and resolution ahead of adjacent graph context', async () => {
  const selected = 'n:object-1', other = 'n:object-0';
  const ref = '2/procedure:Verify_:8', provider = { kind: 'local', model: 'fixture', port: 12345 };
  const graph = { ifs: { filesByNode: { [selected]: 2, [other]: 0 }, items: {
    [selected]: '/?object=' + encodeURIComponent(ref) + '&execution=effective'
  }, release: 1, generation: 3, aiProvider: provider, aiRevision: 7 } };
  let send, requested;
  const map = { graph, query: { exists: () => true, find: () => [], brief: () => ({}) },
    state: { selected }, addHeaderButton() {}, addPanelSection() {}, refreshPanel() {},
    setAskProvider(label, handler) { send = handler; } };
  const origin = 'http://127.0.0.1:4000';
  const fetch = async url => {
    if (url === '/api/state') return { ok: true, json: () => ({ generation: 3, aiProvider: provider, aiRevision: 7 }) };
    requested = new URL(url, origin).searchParams;
    return { ok: true, json: () => ({ answer: 'Example', evidence: [], citations: { cited: [] } }) };
  };
  const scope = vm.createContext({ window: { Floorplan: map }, fetch, URL, URLSearchParams, location: { origin, search: '' } });
  for (const asset of ['ai-destination.js', 'ifs-map.js']) {
    vm.runInContext(fs.readFileSync(new URL('../ifs/assets/' + asset, import.meta.url), 'utf8'), scope);
  }
  await send({ question: 'Which declaration?', context: [other], progress() {} });
  assert.deepEqual(Object.fromEntries(requested), { id: '2', ref, execution: 'effective', release: '1', generation: '3' });
});
