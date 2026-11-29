import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createWorkbench } from '../ifs/lib/server.mjs';

const descriptor = (name, lines = []) => ['[Component]', 'Name=' + name, '', '[Connections]', ...lines, ''].join('\n');
const definition = (kind, name, component, layer, ...body) =>
  [kind + ' ' + name + ';', 'component ' + component + ';', 'layer ' + layer + ';', ...body].join('\n');

async function launchFixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'floorplan-component-detail-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = {
    'core/shop/deploy.ini': descriptor('Shop', ['Used=STATIC', 'Unused=DYNAMIC']),
    'cust/shop/deploy.ini': descriptor('Shop', ['Unused=STATIC', 'Missing=DYNAMIC']),
    'core/used/deploy.ini': descriptor('Used'),
    'core/unused/deploy.ini': descriptor('Unused'),
    'core/consumer/deploy.ini': descriptor('Consumer', ['Shop=STATIC']),
    'core/shop/Shop.projection': definition('projection', 'Shop', 'SHOP', 'Core', 'include fragment Common;',
      'include fragment MissingFragment;'),
    'core/shop/ShopPart.fragment': definition('fragment', 'ShopPart', 'SHOP', 'Core'),
    'cust/shop/ShopExtra-Cust.fragment': definition('fragment', 'ShopExtra', 'SHOP', 'Cust', 'include fragment Common;'),
    'core/used/Common.fragment': definition('fragment', 'Common', 'USED', 'Core'),
    'core/consumer/Consumer.projection': definition('projection', 'Consumer', 'CONSUMER', 'Core', 'include fragment ShopPart;',
      'include fragment AnotherMissingFragment;'),
  };
  for (const [name, content] of Object.entries(fixture)) {
    const filename = path.join(root, name);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, content);
  }
  const app = createWorkbench([{ label: 'Public-style synthetic test', core: path.join(root, 'core'), cust: path.join(root, 'cust') }], {
    discoverStudio: async () => null, discoverDesktopStudio: async () => null,
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  await app.refresh();
  const { generation } = await fetch(origin + '/api/state').then(response => response.json());
  const endpoint = '/api/component-detail?';
  const get = (options = {}) => fetch(origin + endpoint + new URLSearchParams({ generation, release: 0, component: 'shop', ...options }));
  const data = async options => {
    const response = await get(options);
    const item = await response.json();
    assert.equal(response.status, 200, JSON.stringify(item));
    return item;
  };
  return { root, origin, generation, get, data };
}

test('expired or missing map links provide a route back to the current release', async t => {
  const { origin, generation } = await launchFixture(t);
  for (const [query, code, heading] of [
    ['generation=' + (generation + 1), 409, 'The index changed'],
    ['level=files&component=ABSENT', 404, 'Map unavailable'],
    ['release=999', 404, 'Release unavailable'],
  ]) {
    const res = await fetch(origin + '/map?' + query);
    assert.equal(res.status, code);
    assert.match(res.headers.get('Content-Type'), /text\/html/);
    const page = await res.text();
    assert.ok(page.includes(heading) && page.includes('href="/"'));
  }
  assert.match((await fetch(origin + '/api/components?generation=' + (generation + 1))).headers.get('Content-Type'), /json/);
});

test('live component detail preserves every layered declaration and exposes exact verified source anchors', async t => {
  const { root, origin, generation, get, data } = await launchFixture(t);
  const response = await data({ section: 'connections' });
  assert.equal(response.component, 'SHOP');
  assert.deepEqual([response.core, response.cust, response.total], [3, 2, 4]);
  assert.deepEqual(response.items.map(row => [row.component, row.type, row.source.layer, row.line, row.indexed]), [
    ['USED', 'STATIC', 'Core', 5, true], ['UNUSED', 'DYNAMIC', 'Core', 6, true],
    ['UNUSED', 'STATIC', 'Cust', 5, true], ['MISSING', 'DYNAMIC', 'Cust', 6, false],
  ]);
  const line = response.items[2];
  const proof = await fetch(origin + '/api/source?' + new URLSearchParams({ release: 0, generation, id: line.source.id, line: line.line }))
    .then(res => res.json());
  assert.equal(proof.lines[proof.line - proof.start], 'Unused=STATIC');
  assert.equal((await get({ generation: generation - 1 })).status, 409);
  assert.equal((await get({ component: 'unknown' })).status, 404);
  await writeFile(path.join(root, 'cust', 'shop', 'deploy.ini'), descriptor('Shop', ['Used=DYNAMIC']));
  const changed = await data({ section: 'connections', limit: 1 });
  assert.equal(changed.total, 2);
  assert.equal(changed.items.length, 1);
  assert.equal(changed.unavailable, 1);
});

test('component source uses and where-used exclude deployment rows and retain file-line evidence', async t => {
  const { data, origin, generation } = await launchFixture(t);
  const uses = await data({ section: 'uses' });
  assert.deepEqual(uses.items, [{ component: 'USED', core: 1, cust: 1 }]);
  const incoming = await data({ section: 'used-by' });
  assert.deepEqual(incoming.items, [{ component: 'CONSUMER', core: 1, cust: 0 }]);
  const source = await data({ section: 'used-by', peer: 'consumer' });
  assert.deepEqual(source.items.map(item => [item.source.path, item.target.path, item.kind, item.line]),
    [['consumer/Consumer.projection', 'shop/ShopPart.fragment', 'include', 4]]);
  assert.equal((await data({ section: 'uses', peer: 'unused' })).total, 0);
  assert.equal((await data({ section: 'uses', offset: 1 })).items.length, 0);
  const directory = await fetch(origin + '/api/component-directory?' + new URLSearchParams({ release: 0, generation })).then(res => res.json());
  assert.equal(directory.find(item => item.name === 'UNUSED').group, 'core');
  assert.equal(directory.find(item => item.name === 'USED').group, 'linked');
});

test('component artifact types drill into a bounded list and findings resolve to the component’s file', async t => {
  const { data } = await launchFixture(t);
  const counts = await data({ section: 'artifacts' });
  assert.deepEqual(counts.kinds.map(item => [item.kind, item.core, item.cust]),
    [['component', 1, 1], ['fragment', 1, 1], ['projection', 1, 0]]);
  const filtered = await data({ section: 'artifacts', kind: 'fragment', limit: 1, offset: 1 });
  assert.equal(filtered.total, 2);
  assert.deepEqual(filtered.items.map(item => item.name), ['ShopPart']);
  const findings = await data({ section: 'findings' });
  assert.ok(findings.items.some(item => item.name === 'MissingFragment' && item.issueIndex >= 0));
  assert.ok(findings.items.every(item => item.component === 'SHOP'));
});

test('component details lazily load keyboard tabs and restore filter, release and search on Back', async () => {
  class Element {
    constructor(tag, textContent = '') { Object.assign(this, { tag, textContent, children: [], handlers: {}, attributes: {} }); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    focus() { document.activeElement = this; }
    contains(node) { return this === node || this.children.some(child => child.contains?.(node)); }
    querySelectorAll() { return []; }
    get childElementCount() { return this.children.length; }
  }
  const create = (...args) => new Element(...args);
  const nodes = Object.fromEntries(['detail', 'source', 'results', 'search'].map(name => [name, create('div')]));
  nodes.search.value = 'Shop';
  nodes.search.isConnected = true;
  const document = { body: { classList: { add() {}, remove() {} } }, activeElement: nodes.search };
  const requests = [], historyFrames = [], shown = [];
  let popstate;
  const navigate = position => popstate({ state: historyFrames.find(frame => frame.position === position) });
  const window = { addEventListener: (_, callback) => { popstate = callback; }, scrollTo() {} };
  const state = { view: 'components', release: 0, detailRequest: 0, info: { releases: [{ label: 'Fixture' }] } };
  const context = vm.createContext({ window, document, state, crypto: { randomUUID: () => 'component-fixture' },
    history: { pushState: item => historyFrames.push(item), replaceState: item => historyFrames.push(item),
      back: () => navigate(0) },
    viewTitles: { components: 'Components' }, $: id => nodes[id], el: create, fmt: String,
    statusLayer: layer => create('span', layer),
    anchor: (caption, href) => Object.assign(create('a', caption), { href }),
    button: (caption, click) => Object.assign(create('button', caption), { click }),
    copyContextButton: selection => Object.assign(create('button', 'Copy context for AI'), { selection }),
    url: (route, options, release) => route + '?' + new URLSearchParams({ release, generation: 7,
      ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) }),
    fillTable(columns, rows) {
      const result = create('table');
      result.append(...rows.flatMap(row => row.cells));
      return result;
    },
    async request(uri) {
      const query = Object.fromEntries(new URLSearchParams(uri.split('?')[1]));
      requests.push(query);
      if (query.section === 'artifacts' && !query.kind) return { kinds: [{ kind: 'projection', core: 1, cust: 0 }] };
      if (query.section === 'artifacts') return { total: 1, offset: 0, items: [{ id: 22, name: 'Shop', path: 'Shop.projection', layer: 'Core' }] };
      const items = query.section === 'connections' && query.component === 'SHOP'
        ? [{ component: 'USED', type: 'STATIC', line: 5, indexed: true, source: { id: 7, path: 'shop/deploy.ini', layer: 'Core' } }] : [];
      return { component: query.component, total: items.length, offset: 0, items };
    },
    showSource: (...args) => shown.push(args),
  });
  const asset = name => readFile(new URL('../ifs/assets/' + name, import.meta.url), 'utf8');
  const [details, workbench, focus] = await Promise.all([asset('component-details.js'), asset('workbench.js'), asset('finding-context.js')]);
  const range = (start, end) => workbench.slice(workbench.indexOf(start), workbench.indexOf(end));
  vm.runInContext(focus + details + range('let inspectionSession,', 'function inspectorHeading(')
    + range('function inspectionTabs(', 'function detailRow('), context);

  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  vm.runInContext('selectComponent("SHOP", "Shop Orders")', context);
  await flush();
  assert.deepEqual(requests.map(query => query.section), ['connections']);
  let [, heading, actions, tabs] = nodes.detail.children;
  let [tabList, connections] = tabs.children;
  assert.equal(tabList.attributes['aria-label'], 'Component details');
  assert.equal(heading.children[1].textContent, 'SHOP');
  assert.match(actions.children[1].href, /component=SHOP&level=files&mode=continuous$/);
  const graph = connections.children.find(child => child.attributes['aria-label'] === 'Component context');
  assert.equal(graph.children[1].children[0].children[1].children[1].textContent, 'Declared STATIC');
  const table = connections.children.find(child => child.tag === 'table');
  table.children[3].click();
  assert.deepEqual(shown, [[7, 5, 0]]);
  table.children[0].click();
  await flush();
  assert.equal(state.focus.component, 'USED');
  navigate(0);
  await flush();
  [, , , tabs] = nodes.detail.children;
  [tabList, connections] = tabs.children;
  tabList.children[0].handlers.keydown({ key: 'ArrowRight', preventDefault() {} });
  await flush();
  assert.deepEqual([requests.at(-1).section, tabList.children[1].attributes['aria-selected']], ['uses', 'true']);
  tabList.children[3].click();
  await flush();
  tabs.children[4].children[0].children[0].click();
  await flush();
  assert.deepEqual([requests.at(-1).section, requests.at(-1).kind], ['artifacts', 'projection']);
  navigate(-1);
  assert.equal(nodes.search.value, 'Shop');
  assert.equal(document.activeElement, nodes.search);
  assert.equal(state.focus, null);
  navigate(0);
  await flush();
  assert.deepEqual([state.focus.tab, requests.at(-1).kind, requests.at(-1).release], ['Artifacts', 'projection', '0']);
});
