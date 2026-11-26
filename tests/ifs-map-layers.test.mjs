import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { renderIfsMap } from '../ifs/lib/map.mjs';
import { mapArchitecture } from '../ifs/lib/map-layers.mjs';

const compile = await readFile(new URL('../ifs/assets/ifs-map-layers.js', import.meta.url), 'utf8');
const record = (kind, layer = 'Core', component = 'ORDER') => ({ kind, layer, component });
const records = [
  ['u', record('client')], ['p', record('projection')],
  ['svc', record('plsvc')], ['overlay', record('plsql', 'Cust')],
  ['base', record('plsql')], ['same', record('plsql', 'Cust')],
  ['db', record('entity')], ['other', record('fragment')],
  ['getter', { ...record('generated-method'), artifactKind: 'entity' }],
  ['view', { ...record('view'), artifactKind: 'plsql' }],
  ['foreign', record('plsql', 'Core', 'STOCK')],
];

test('layer metadata classifies physical roles and pairs only uniquely confirmed overlays in scope', () => {
  const { nodes, pairs } = mapArchitecture(records, [
    { from: 'base', to: 'same' }, { from: 'overlay', to: 'db' }, { from: 'overlay', to: 'foreign' },
    { from: 'overlay', to: 'base' },
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(nodes).map(([id, node]) => [id, node.lane])), {
    u: 'client', p: 'projection', svc: 'service', overlay: 'plsql', base: 'plsql', same: 'plsql',
    db: 'data', other: 'fragment', getter: 'plsql', view: 'data', foreign: 'plsql',
  });
  assert.deepEqual(pairs, [{ cust: 'overlay', base: 'base' }]);
  assert.deepEqual(mapArchitecture(records, [{ from: 'overlay', to: 'base' }, { from: 'same', to: 'base' }]).pairs, []);
  assert.deepEqual(mapArchitecture(records, [{ from: 'overlay', to: 'unseen' }]).pairs, []);
});

function browser(architecture, address = 'http://127.0.0.1/map?id=4&generation=19#s=n%3Aartifact-0') {
  class Element {
    constructor() { this.attributes = new Map(); this.events = {}; }
    setAttribute(key, value) { this.attributes.set(key, value); }
    hasAttribute(key) { return this.attributes.has(key); }
    addEventListener(event, fn) { this.events[event] = fn; }
    matches(selector) { return selector === ':focus-visible'; }
    after(el) { this.next = el; }
    replaceChildren(...children) { this.children = children; }
    focus() { this.focused = true; }
  }
  let presentation, button, panel, renders = 0, fits = 0;
  const listeners = {}, location = { href: address }, selected = [], brought = [], zoomed = [];
  const control = new Element();
  const map = {
    graph: { ifs: { architecture } }, state: { container: 'root', selected: 'p', chipEls: new Map() },
    setPresentation(value) { presentation = value; },
    addHeaderButton(value) { button = value; return control; },
    addPanelSection(_where, value) { panel = value; },
    render() { renders++; },
    refreshSelection() {},
    on(name, fn) { listeners[name] = fn; },
    info: id => ({ name: id }),
    plural: (n, name) => n + ' ' + name + (n === 1 ? '' : 's'),
    select: id => selected.push(id),
    bringIntoView: id => brought.push(id),
    zoomToItem: id => zoomed.push(id),
    fit: () => { fits++; },
  };
  vm.runInNewContext(compile, { window: { Floorplan: map }, URL, location, document: {
    createElement: () => new Element(), head: { append() {} },
  }, history: { replaceState: (_old, _unused, url) => { location.href = url.href; } } });
  const change = (node, direction, extent) => {
    const side = new Element(), depth = new Element(), status = new Element();
    const fields = { '[data-direction]': side, '[data-extent]': depth, '[role=status]': status };
    panel(node).bind({ querySelector: query => fields[query] });
    side.value = direction;
    depth.value = extent;
    depth.events.change();
    return status.textContent;
  };
  return { presentation, toggle: () => button.onClick(null, control), change, control, location, map, listeners,
    rendered: () => renders, fitted: () => fits, selected, brought, zoomed, element: () => new Element() };
}

const connected = [
  { id: '1', a: 'u', b: 'p' }, { id: '2', a: 'p', b: 'svc' }, { id: '3', a: 'svc', b: 'db' },
  { id: '4', a: 'db', b: 'svc' }, { id: '5', a: 'u', b: 'other' }, { id: '6', a: 'overlay', b: 'base' },
];

test('alternate layout keeps directed edges, orders lanes, and keeps selected scope and genuine pairs', () => {
  const { presentation, toggle, control, location, rendered } = browser(mapArchitecture(records, [{ from: 'overlay', to: 'base' }]));
  const view = { container: 'root', edges: connected };
  const children = records.map(([id]) => ({ id, width: 300, height: 128 })).reverse();
  assert.equal(presentation.layout(view, children), null);
  toggle();
  assert.equal(rendered(), 1);
  assert.equal(control.attributes.get('aria-pressed'), 'true');
  const current = new URL(location.href);
  assert.deepEqual([current.searchParams.get('id'), current.searchParams.get('generation'), current.searchParams.get('layout'), current.hash],
    ['4', '19', 'layers', '#s=n%3Aartifact-0']);
  const layout = presentation.layout(view, children);
  const byId = Object.fromEntries(layout.children.map(child => [child.id, child]));
  assert.deepEqual([...layout.guides].filter(guide => guide.kind === 'lane').map(guide => guide.label),
    ['Client', 'Projection', 'Service', 'PL/SQL', 'Data', 'Shared fragments']);
  assert.equal(layout.guides.filter(guide => guide.kind === 'pair').length, 1);
  assert.ok(byId.overlay.y < byId.base.y && byId.overlay.x === byId.base.x);
  assert.ok(byId.svc.x < byId.db.x);
  assert.equal(layout.directed, true);
  assert.deepEqual([...layout.edges].map(edge => edge.id), connected.map(edge => edge.id));
  for (const { id, sections: [section] } of layout.edges) {
    const edge = connected.find(edge => edge.id === id);
    const start = byId[edge.a], end = byId[edge.b];
    assert.ok([start.x, start.x + start.width].includes(section.startPoint.x));
    assert.ok([end.x, end.x + end.width].includes(section.endPoint.x));
    const points = [section.startPoint, ...section.bendPoints, section.endPoint];
    assert.ok(points.slice(1).every((point, i) => point.x === points[i].x || point.y === points[i].y));
  }
});

test('direct, upstream and downstream context preserve edge direction and terminate on cycles', () => {
  const work = browser(mapArchitecture(records, []));
  const view = { container: 'root', edges: connected };
  work.map.state.view = view;
  const current = () => [...work.presentation.context('p', view).edges].sort();
  assert.deepEqual(current(), ['1', '2']);
  assert.equal(work.change('p', 'outgoing', 'full'), '2 related items · 3 links');
  assert.deepEqual(current(), ['2', '3', '4']);
  assert.equal(work.change('p', 'incoming', 'full'), '1 related item · 1 link');
  assert.deepEqual(current(), ['1']);
  assert.equal(work.change('p', 'both', 'full'), '3 related items · 4 links');
  assert.deepEqual(current(), ['1', '2', '3', '4']);
  assert.equal(new URL(work.location.href).searchParams.get('highlight'), 'full');
  assert.equal(work.presentation.context('p', { ...view, container: 'q:answer' }), null);
  const card = work.element();
  work.map.state.chipEls.set('p', card);
  work.listeners.render();
  assert.deepEqual([...card.attributes], [['aria-pressed', 'true'], ['tabindex', '0'], ['role', 'button'], ['aria-label', 'p, Projection, Core']]);
  card.events.focus();
  card.events.keydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(work.selected, ['p']);
  assert.deepEqual(work.brought, ['p']);
});

test('layer jumps offer only occupied counts, prefer the selected card, and return to Fit', () => {
  const fixture = browser(mapArchitecture(records, []));
  const { control, map, listeners, element, selected, zoomed, fitted } = fixture;
  const jump = control.next;
  assert.equal(jump.attributes.get('aria-label'), 'Jump to layer');
  assert.equal(jump.hidden, true);
  fixture.toggle();
  map.state.selected = 'base';
  map.state.layout = { children: ['u', 'overlay', 'base'].map(id => ({ id })) };
  for (const { id } of map.state.layout.children) map.state.chipEls.set(id, element());
  listeners.render({ view: { container: 'root' } });
  assert.equal(jump.hidden, false);
  assert.deepEqual([...jump.children].map(option => option.textContent), ['Jump to layer', 'Client (1)', 'PL/SQL (2)', 'Fit entire map']);
  jump.value = 'plsql';
  jump.events.change();
  assert.deepEqual(zoomed, ['base']);
  assert.deepEqual(selected, []);
  jump.value = 'client';
  jump.events.change();
  assert.deepEqual(zoomed, ['base', 'u']);
  assert.deepEqual(selected, ['u']);
  assert.equal(map.state.chipEls.get('u').focused, true);
  jump.value = 'fit';
  jump.events.change();
  assert.equal(fitted(), 1);
  fixture.toggle();
  assert.equal(jump.hidden, true);
});

test('ports remain inside short densely connected cards and same-lane routes stay outside both cards', () => {
  const { presentation, toggle } = browser(mapArchitecture(records, []));
  toggle();
  const edges = Array.from({ length: 60 }, (_, id) => ({ id: 'dense-' + id, a: 'overlay', b: 'base' }));
  const layout = presentation.layout({ container: 'root', edges }, [
    { id: 'overlay', width: 300, height: 90 }, { id: 'base', width: 280, height: 50 },
  ]);
  const [source, target] = layout.children;
  for (const { sections: [edge] } of layout.edges) {
    assert.ok(edge.startPoint.y >= source.y + 12 && edge.startPoint.y <= source.y + source.height - 12);
    assert.ok(edge.endPoint.y >= target.y + 12 && edge.endPoint.y <= target.y + target.height - 12);
    assert.ok(edge.bendPoints.every(point => point.x > Math.max(source.x + source.width, target.x + target.width)));
  }
});

test('ordinary artifact and object pages serve the extension, with route-specific flow scope and no offline controls', () => {
  const files = ['client', 'projection', 'plsvc'].map((kind, id) => ({ ...record(kind), id, path: 'order/Unit' + id + '-Cust.' + kind,
    name: 'Unit' + id, line: 1, lines: 20, members: [] }));
  const out = [[{ source: 0, target: 1, kind: 'projection', name: 'Unit1', line: 4 }],
    [{ source: 1, target: 2, kind: 'implementation', name: 'Unit2', line: 6 }], []];
  const incoming = [[], [out[0][0]], [out[1][0]]];
  const index = { files, out, incoming, label: 'Synthetic' };
  const data = options => {
    const html = renderIfsMap(index, 0, 6, options);
    return { html, graph: JSON.parse(html.match(/window\.FLOORPLAN = (\{[^\n]+\});<\/script>/)[1]) };
  };
  const { html, graph } = data({ id: 0, depth: 3 });
  assert.match(html, /ifs-map-layers\.js/);
  assert.equal(graph.nodes[0].label, 'Unit0-Cust.client');
  assert.deepEqual(Object.values(graph.ifs.architecture.nodes).map(node => node.lane), ['client', 'projection', 'service']);
  assert.deepEqual(Object.values(data({ ref: '0/', depth: 3 }).graph.ifs.architecture.nodes).map(node => node.lane),
    ['client', 'projection', 'service']);
  assert.notEqual(data({ id: 0, target: 1 }).graph.meta.flowScope, data({ id: 0, target: 2 }).graph.meta.flowScope);
  assert.doesNotMatch(data({ id: 0, export: '1' }).html, /ifs-map-layers\.js/);
});

test('panning without a synthetic click does not suppress the next mouse selection', async () => {
  const html = await readFile(new URL('../skills/floorplan/assets/viewer.html', import.meta.url), 'utf8');
  const handlers = new Map();
  const target = name => ({ addEventListener(type, fn) {
    const key = name + ':' + type;
    handlers.set(key, [...(handlers.get(key) ?? []), fn]);
  }, classList: { add() {}, remove() {} } });
  const context = vm.createContext({ svg: target('canvas'), window: target('window'), vp: target('view'),
    state: { t: { x: 0, y: 0 } }, hideTip() {}, setT() {}, select() {} });
  vm.runInContext(html.slice(html.indexOf('let drag = null;'), html.indexOf('const pinchNow =')), context);
  const gesture = (where, name, x) => (handlers.get(where + ':' + name) ?? [])
    .forEach(fn => fn({ pointerId: 5, pointerType: 'mouse', button: 0, clientX: x, clientY: 0 }));
  const click = () => {
    let stopped = false;
    handlers.get('canvas:click')[0]({ stopPropagation() { stopped = true; } });
    return stopped;
  };
  gesture('canvas', 'pointerdown', 0);
  gesture('window', 'pointermove', 15);
  gesture('window', 'pointerup', 15);
  assert.equal(click(), true);
  gesture('canvas', 'pointerdown', 0);
  gesture('window', 'pointermove', 15);
  gesture('window', 'pointerup', 15);
  gesture('canvas', 'pointerdown', 12);
  gesture('window', 'pointerup', 12);
  assert.equal(click(), false);
});
