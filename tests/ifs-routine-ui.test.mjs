import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../ifs/assets/advanced.js', import.meta.url), 'utf8');

function fixture(request, globals = {}) {
  const state = { release: 1, routineStack: [] };
  const context = vm.createContext({ state, request, url: (route, options, release) => ({ route, options, release }),
    setView: view => { state.view = view; }, renderResults() {}, ...globals });
  vm.runInContext(script, context);
  return { state, ...vm.runInContext('({ openRoutine, activateRoutine, closeRoutine, readRoutine, openInlineRoutine, closeInlineRoutine, pruneInlineRoutines, renderRoutine })', context) };
}

test('routine tabs retain independent scenarios and closing the active tab preserves its neighbors', () => {
  const ui = fixture();
  const caller = { id: 3, line: 4, name: 'Caller' };
  const callee = { id: 7, line: 18, name: 'Callee' };
  ui.openRoutine(caller);
  const root = ui.state.routineStack[0];
  root.selections['branch:2'] = 1;
  ui.openRoutine(callee, 1, { key: root.key, id: 3, line: 7, name: 'Caller' });
  const child = ui.state.routineStack.at(-1);
  child.selections['branch:8'] = 2;
  ui.activateRoutine(root.key);
  ui.openRoutine(callee);
  assert.equal(ui.state.routineStack.length, 2);
  assert.equal(ui.state.routineActive, child.key);
  assert.equal(child.selections['branch:8'], 2);
  assert.equal(root.selections['branch:2'], 1);
  assert.equal(child.origin.line, 7);
  ui.closeRoutine(child.key);
  assert.equal(ui.state.routineActive, root.key);
  assert.equal(ui.state.routineStack.length, 1);
});

test('inline traces are independent, bounded, and forget only their closed subtree', () => {
  const ui = fixture();
  ui.openRoutine({ id: 1, line: 2, name: 'Root' });
  const root = ui.state.routineStack[0];
  const child = ui.openInlineRoutine(root, 'call:1', { id: 2, line: 4, name: 'Child' }, 1);
  const nested = ui.openInlineRoutine(root, `${child.path}/call:2`, { id: 3, line: 5, name: 'Nested' }, 1);
  const sibling = ui.openInlineRoutine(root, 'call:3', { id: 4, line: 6, name: 'Sibling' }, 1);
  assert.equal(child.selections['branch:1'], undefined);
  assert.equal(nested.selections['branch:1'], undefined);
  assert.equal(root.inline.size, 3);
  ui.closeInlineRoutine(root, child.path);
  assert.equal(root.inline.has(sibling.path), true);
  assert.equal(root.inline.has(nested.path), false);
  for (let i = 0; i < 11; i++) assert.ok(ui.openInlineRoutine(root, `call:limit:${i}`, { id: i + 5, line: 1, name: 'Leaf' }, 1));
  assert.equal(ui.openInlineRoutine(root, 'overflow', { id: 99, line: 1, name: 'Limit' }, 1), null);
});

test('routine requests reuse a scenario until its branches change and a failed read can retry', async () => {
  const requests = [];
  let fail = false;
  const ui = fixture(async input => { requests.push(input); if (fail) throw Error('read failed'); return { rows: [] }; });
  ui.openRoutine({ id: 1, line: 2, name: 'Root' });
  const root = ui.state.routineStack[0];
  await Promise.all([ui.readRoutine(root), ui.readRoutine(root)]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.select, '{}');
  root.selections['branch:4'] = 1;
  fail = true;
  await assert.rejects(ui.readRoutine(root), /read failed/);
  fail = false;
  await ui.readRoutine(root);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].options.select, '{"branch:4":1}');
});

test('a different branch releases inline traces whose call sites are no longer present', () => {
  const ui = fixture();
  ui.openRoutine({ id: 1, line: 2, name: 'Root' });
  const root = ui.state.routineStack[0];
  const nested = { id: 2, line: 3, name: 'Nested' };
  const active = { id: 3, line: 4, name: 'Active' };
  const old = ui.openInlineRoutine(root, 'call:19/1:2:3', nested, 1);
  ui.openInlineRoutine(root, `${old.path}/call:20/1:3:4`, active, 1, old.path);
  const visible = ui.openInlineRoutine(root, 'call:30/1:3:4', active, 1);
  ui.pruneInlineRoutines(root, root, [{ id: 'call:30', targets: [active] }]);
  assert.deepEqual([...root.inline.keys()], [visible.path]);
});

function testDocument() {
  class Element {
    constructor(tag, text = '') { Object.assign(this, { tag, textContent: text, childNodes: [], events: new Map() }); }
    get isConnected() { return this.root || this.parent?.isConnected || false; }
    append(...nodes) { for (const node of nodes) { node.parent = this; this.childNodes.push(node); } }
    replaceChildren(...nodes) { for (const node of this.childNodes) delete node.parent; this.childNodes = []; this.append(...nodes); }
    setAttribute() {}
    removeAttribute() {}
    addEventListener(name, handler) { this.events.set(name, handler); }
    fire(name) { this.events.get(name)?.(); }
    find(test) { return test(this) ? this : this.childNodes.map(node => node.find(test)).find(Boolean); }
  }
  const results = new Element('main');
  results.root = true;
  return { results, globals: {
    $: () => results,
    el: (tag, text) => new Element(tag, text),
    button(text, action) { const item = new Element('button', text); item.addEventListener('click', action); return item; },
    choose(text, options, value) {
      const label = new Element('label', text);
      const input = new Element('select', text);
      input.value = value;
      label.append(input);
      return { label, input };
    },
  } };
}

test('opening an inline callee and a separate tab keeps their branch views independent', async () => {
  const { results, globals } = testDocument();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const target = { id: 2, name: 'Callee', line: 4, layer: 'Core', action: 'trace' };
  const page = (label, rows) => ({ routine: { label }, rows: rows.map(row => ({ reachable: true, depth: 0, ...row })) });
  const ui = fixture(async ({ options }) => {
    if (options.id === 1) return page('Caller', [{ id: 'call:24', kind: 'call', label: 'Invokes Callee', line: 6, targets: [target] }]);
    const branchIndex = JSON.parse(options.select)['branch:51'] ?? 0;
    return page('Callee', [{ id: 'branch:51', kind: 'branch', label: 'IF approved_', line: 5, branchIndex,
      branches: [{ label: 'Approved' }, { label: 'Other path' }] }, { id: 'call:53', kind: 'call',
      label: branchIndex ? 'Alternative action' : 'Default action', line: 7 }]);
  }, globals);
  const exists = text => Boolean(results.find(node => node.textContent === text));
  const render = current => { ui.state.resultRequest = current; return ui.renderRoutine(current); };
  ui.openRoutine({ id: 1, name: 'Caller', line: 2 });
  const caller = ui.state.routineStack[0];
  await render(1);
  const inline = results.find(node => node.tag === 'details');
  inline.open = true;
  inline.fire('toggle');
  await settle();
  assert.ok(exists('Default action'));
  const branch = inline.find(node => node.tag === 'select' && node.textContent === 'Branch');
  branch.value = '1';
  branch.fire('change');
  await settle();
  assert.ok(exists('Alternative action'));
  results.find(node => node.tag === 'button' && node.textContent.startsWith('Open trace Callee')).fire('click');
  await render(2);
  assert.ok(exists('Return to caller trace'));
  assert.ok(exists('Default action'));
  assert.ok(!exists('Alternative action'));
  ui.activateRoutine(caller.key);
  await render(3);
  await settle();
  assert.equal(ui.state.routineStack.length, 2);
  assert.ok(exists('Alternative action'));
});
