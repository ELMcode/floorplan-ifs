import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadDependencyGraph, writeDependencyGraph } from '../ifs/lib/graph-exchange.mjs';
import { dependencyFinding, dependencyFindings, graphSummary, inspectDependencyNode, searchDependencyGraph,
  validateDependencyGraph } from '../ifs/lib/graph-model.mjs';
import { createGraphViewer } from '../ifs/lib/graph-viewer.mjs';

const here = new URL('../ifs/graph.mjs', import.meta.url);
const exec = promisify(execFile);

function sample() {
  return {
    version: 1, core_root: '/private/core', cust_root: '/private/cust',
    files: [{ id: 0, rel_path: 'shpord/ShopOrder.plsql', abs_path: '/private/core/shpord/ShopOrder.plsql', root: 'Core',
      kind: 'plsql', component: 'SHPORD', declared_layer: 'Core', unit: 'u0', role: 'base', lines: 10 }],
    units: [{ id: 'u0', kind: 'package', name: 'ShopOrder', component: 'SHPORD', origin: 'Core', files: [0], has_overlay: false }],
    objects: [{ id: 'o0', unit: 'u0', file: 0, kind: 'procedure', name: 'Release__', line: 3,
      modifier: null, section: null, target: null, dynamic: null, base: null, base_origin: null, base_generated: false, generated: false }],
    relations: [{ id: 'r0', name: 'SHOP_ORDER', kind: 'view', defs: [{ file: 0, line: 7, how: 'declared view' }] }],
    edges: [{ id: 0, from: 'o0', to: 'r0', kind: 'reads', file: 0, line: 5, layer: 'Core', dynamic: null, count: 1, detail: null }],
    components: [{ name: 'SHPORD', has_core: true, has_cust: false, description: null, deploy_files: [], connections: [] }],
    findings: [{ id: 'f0', severity: 'warning', rule: 'EXAMPLE', title: 'Review a declaration', message: 'An example.',
      nodes: ['o0', 'r0'], edges: [0], location: { file: 0, line: 5 }, suggestion: null,
      evidence: [{ title: 'Reads a relation', steps: [{ file: 0, line: 5, text: 'SELECT cost FROM shop_order;', note: null }] }],
      involves_cust: true, diff: { old_path: '/private/previous/ShopOrder.plsql', old_line: 4, new_file: 0, new_line: 5,
        cust_file: null, cust_line: 0, cust_code: [], lines: [{ op: '+', text: 'SELECT cost FROM shop_order;', old: null, new: 5, in_cust: null }] },
      upgrade: true }],
    stats: { files: 1, by_kind: { plsql: 1 }, units: 1, objects: 1, edges: 1, millis: 3 },
    notes: [],
  };
}

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'floorplan-ifs-exchange-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('reads and reviews version 1 graph records without opening their source paths', async t => {
  const dir = await temp(t);
  const filename = path.join(dir, 'native-graph.json');
  const original = sample();
  await fs.writeFile(filename, JSON.stringify(original));
  const graph = await loadDependencyGraph(filename);
  assert.deepEqual(graph, original);
  assert.equal(graphSummary(graph).upgradeFindings, 1);
  for (const query of ['ShopOrder.Release__', 'Shop_Order_API.Release__', 'shOp_ordeR_api.release__']) {
    assert.deepEqual(searchDependencyGraph(graph, query).items.map(item => item.ref), ['o0']);
  }
  assert.deepEqual(searchDependencyGraph(graph, 'Other_API.Release__').items, []);
  assert.deepEqual(searchDependencyGraph(graph, 'shpord/ShopOrder.plsql', { section: 'files' }).items.map(item => item.ref), ['file:0']);
  assert.equal(inspectDependencyNode(graph, 'o0', { direction: 'outgoing' }).items[0].toNode.ref, 'r0');
  assert.equal(inspectDependencyNode(graph, 'r0', { direction: 'incoming' }).items[0].fromNode.ref, 'o0');
  assert.equal(inspectDependencyNode(graph, 'r0', { direction: 'outgoing' }).total, 0);
  assert.equal(inspectDependencyNode(graph, 'file:0').total, 1);
  assert.equal(dependencyFindings(graph, { upgrade: true, cust: true }).total, 1);
  assert.equal(dependencyFinding(graph, 'f0').evidence[0].steps[0].source.path, 'shpord/ShopOrder.plsql');
  assert.doesNotMatch(JSON.stringify(inspectDependencyNode(graph, 'u0')), /\/private/);
});

test('rejects unsupported versions, malformed node IDs and dangling graph references', () => {
  assert.throws(() => validateDependencyGraph({ ...sample(), version: 2 }), /version 1/);
  const graph = sample();
  graph.edges[0].to = ['r0'];
  assert.throws(() => validateDependencyGraph(graph), /edges\[0\]/);
  graph.edges[0].to = 'r123';
  assert.throws(() => validateDependencyGraph(graph), /edges\[0\]/);
});

test('exports outside protected source roots, re-imports complete records and refuses overwrite', async t => {
  const dir = await temp(t);
  const source = path.join(dir, 'source');
  await fs.mkdir(source);
  const core = await fs.realpath(source);
  const output = path.join(dir, 'exported.json');
  await assert.rejects(writeDependencyGraph(sample(), path.join(core, 'inside.json'), [core]), /outside/);
  assert.deepEqual(await fs.readdir(core), []);
  await writeDependencyGraph(sample(), output, [core]);
  assert.deepEqual(await loadDependencyGraph(output), sample());
  await assert.rejects(writeDependencyGraph({ ...sample(), notes: ['different'] }, output, [core]), { code: 'EEXIST' });
  assert.deepEqual((await loadDependencyGraph(output)).notes, []);
});

test('exports and imports a Cust-only release with no ambient Core paths', async t => {
  const dir = await temp(t);
  const cust = path.join(dir, 'cust');
  const component = path.join(cust, 'demo');
  await fs.mkdir(component, { recursive: true });
  const original = 'client Example;\ncomponent DEMO;\nlayer Cust;\npage AddPage { }\n';
  const filename = path.join(component, 'Example-Cust.client');
  await fs.writeFile(filename, original);
  await fs.writeFile(path.join(component, 'deploy.ini'), '[ComponentName]\nDescription=Demo\n[Connections]\nFndbas=STATIC\n');
  const out = path.join(dir, 'graph.json');
  const run = (...args) => exec(process.execPath, [fileURLToPath(here), ...args]);
  await run('export', '--cust', cust, '--out', out);
  const graph = await loadDependencyGraph(out);
  assert.equal(graph.core_root, null);
  assert.equal(graph.cust_root, 'Cust');
  assert.equal(graph.units[0].origin, 'Cust');
  assert.equal(graph.files.find(file => file.unit).role, 'base');
  assert.equal(graph.components[0].connections[0].target, 'FNDBAS');
  assert.equal(graph.components[0].description, 'Demo');
  assert.doesNotMatch(await fs.readFile(out, 'utf8'), /(?:[A-Z]:\\\\|\/home\/)/);
  assert.equal(await fs.readFile(filename, 'utf8'), original);
});

test('serves a loopback viewer and one preauthorized graph with no upload or path-selection route', async t => {
  const graph = sample();
  const viewer = createGraphViewer(graph);
  viewer.server.listen(0, '127.0.0.1');
  await once(viewer.server, 'listening');
  t.after(() => { viewer.server.close(); viewer.server.closeAllConnections(); });
  const url = new URL(viewer.url());
  const page = await fetch(url);
  assert.match(await page.text(), /type="file"/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const script = await fetch(url.origin + '/graph-exchange.js');
  assert.match(await script.text(), /file\.arrayBuffer/);
  const key = encodeURIComponent(url.searchParams.get('preloaded'));
  const data = url.origin + '/graph-exchange-data?key=' + key;
  assert.deepEqual(await fetch(data).then(response => response.json()), graph);
  assert.equal((await fetch(data, { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal((await fetch(data, { method: 'POST' })).status, 405);
  assert.equal((await fetch(url.origin + '/graph-exchange-data?path=etc/passwd')).status, 404);
});

test('round-trips a generated Core getter and the Cust source of its effective call', async t => {
  const dir = await temp(t);
  const core = path.join(dir, 'core'), cust = path.join(dir, 'cust');
  await fs.mkdir(path.join(core, 'demo'), { recursive: true });
  await fs.mkdir(path.join(cust, 'demo'), { recursive: true });
  await fs.writeFile(path.join(core, 'demo', 'Item.entity'), [
    '<ENTITY><NAME>Item</NAME><COMPONENT>DEMO</COMPONENT>',
    '<ATTRIBUTE><NAME>Cost</NAME><IS_PUBLIC>1</IS_PUBLIC><DATATYPE>NUMBER</DATATYPE></ATTRIBUTE></ENTITY>',
  ].join('\n'));
  await fs.writeFile(path.join(cust, 'demo', 'Item-Cust.entity'), [
    '<ENTITY><NAME>Item</NAME><COMPONENT>DEMO</COMPONENT>',
    '<ATTRIBUTE><NAME>NetCost</NAME><IS_PUBLIC>1</IS_PUBLIC><DATATYPE>NUMBER</DATATYPE>',
    '<DB_SQL_IMPLEMENTATION>Pricing_API.Tax()</DB_SQL_IMPLEMENTATION></ATTRIBUTE></ENTITY>',
  ].join('\n'));
  await fs.writeFile(path.join(core, 'demo', 'Pricing.plsql'), 'FUNCTION Tax RETURN NUMBER IS\nBEGIN RETURN 1; END Tax;');
  const out = path.join(dir, 'effective.json');
  await exec(process.execPath, [fileURLToPath(here), 'export', '--core', core, '--cust', cust, '--out', out]);
  const graph = await loadDependencyGraph(out);
  const getter = graph.objects.find(item => item.generated && item.name === 'GET' && graph.files[item.file].root === 'Core');
  const edge = inspectDependencyNode(graph, getter.id, { direction: 'outgoing' }).items.find(item => item.floorplan_effective_only);
  assert.deepEqual([edge.fromNode.path, edge.fromNode.line, edge.toNode.name], ['demo/Item.entity', 1, 'Tax']);
  assert.deepEqual([edge.path, edge.line, edge.layer], ['demo/Item-Cust.entity', 3, 'Cust']);
});
