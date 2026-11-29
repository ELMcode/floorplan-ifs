import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const scripts = await Promise.all(['index-picker.js', 'advanced.js'].map(name =>
  readFile(new URL('../ifs/assets/' + name, import.meta.url), 'utf8')));

function fixture(request, globals = {}) {
  const state = { release: 1, routineStack: [] };
  const context = vm.createContext({ state, request, url: (route, options, release) => ({ route, options, release }),
    setView: view => { state.view = view; }, renderResults() {}, ...globals });
  for (const script of scripts) vm.runInContext(script, context);
  return { state, ...vm.runInContext('({ openRoutine, activateRoutine, closeRoutine, readRoutine, openInlineRoutine, closeInlineRoutine, pruneInlineRoutines, renderRoutine, compareRoutines, restoreRoutineHistory, resetRoutineReview, showRoutineColumns, openRoutineColumn, removeRoutineColumn, moveRoutineColumn, leaveRoutineColumns })', context) };
}

test('column movement preserves call sites, independent selections, and the original comparison', () => {
  const ui = fixture();
  ui.openRoutine({id: 1, line: 3, name: 'Apply', layer: 'Cust'});
  ui.openRoutine({id: 2, line: 4, name: 'Apply', layer: 'Core'});
  const [cust, core] = ui.state.routineStack;
  ui.state.routinePinned = core.key;
  ui.compareRoutines(cust, core, 'core');
  ui.showRoutineColumns([cust, core]);
  const origin = {key: cust.key, id: cust.id, name: cust.name, line: 8};
  const child = {id: 3, line: 3, name: 'Post'};
  ui.openRoutineColumn(child, 1, origin);
  const columns = ui.state.routineColumns;
  const childKey = columns[1].key;
  assert.deepEqual(Array.from(columns, c => c.key), [cust.key, childKey, core.key]);
  assert.equal(columns[1].origin, origin);
  ui.openRoutineColumn(child, 1, origin);
  assert.equal(columns.length, 3);
  cust.selections['branch:1'] = 1;
  core.selections['branch:1'] = 0;
  ui.moveRoutineColumn(columns, columns[1], 2);
  assert.deepEqual(Array.from(columns, c => c.key), [cust.key, core.key, childKey]);
  ui.leaveRoutineColumns();
  assert.equal(ui.state.routineColumnsOpen, false);
  assert.equal(ui.state.routineComparison.left, cust.key);
  assert.equal(ui.state.routinePinned, core.key);
  assert.equal(cust.selections['branch:1'], 1);
  assert.equal(core.selections['branch:1'], 0);
  ui.closeRoutine(cust.key);
  assert.deepEqual(Array.from(ui.state.routineColumns, c => c.key), [core.key, childKey]);
});

test('a full column workspace keeps visible routines and accepts another after a column is removed', () => {
  const status = {};
  const ui = fixture(undefined, {$: () => status});
  ui.openRoutine({id: 1, line: 1, name: 'Start'});
  ui.showRoutineColumns(ui.state.routineStack);
  for (let id = 2; id <= 12; id++) ui.openRoutineColumn({id, line: 1, name: 'Step ' + id}, 1);
  const extra = {id: 13, line: 1, name: 'Extra'};
  ui.openRoutineColumn(extra, 1);
  assert.equal(ui.state.routineColumns.length, 12);
  assert.match(status.textContent, /12 traces/);
  assert.equal(ui.state.routineStack.at(-1).id, 12);
  ui.removeRoutineColumn(ui.state.routineColumns[1].key);
  ui.openRoutineColumn(extra, 1);
  assert.equal(ui.state.routineColumns.length, 12);
  assert.equal(ui.state.routineStack.at(-1).id, 13);
});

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
  const nested = ui.openInlineRoutine(root, `${child.inlinePath}/call:2`, { id: 3, line: 5, name: 'Nested' }, 1);
  const sibling = ui.openInlineRoutine(root, 'call:3', { id: 4, line: 6, name: 'Sibling' }, 1);
  assert.equal(child.selections['branch:1'], undefined);
  assert.equal(nested.selections['branch:1'], undefined);
  assert.equal(root.inline.size, 3);
  ui.closeInlineRoutine(root, child.inlinePath);
  assert.equal(root.inline.has(sibling.inlinePath), true);
  assert.equal(root.inline.has(nested.inlinePath), false);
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
  ui.openInlineRoutine(root, `${old.inlinePath}/call:20/1:3:4`, active, 1, old.inlinePath);
  const visible = ui.openInlineRoutine(root, 'call:30/1:3:4', active, 1);
  ui.pruneInlineRoutines(root, root, [{ id: 'call:30', targets: [active] }]);
  assert.deepEqual([...root.inline.keys()], [visible.inlinePath]);
});

function testDocument() {
  class Element {
    constructor(tag, text = '', className = '') { Object.assign(this, { tag, textContent: text, className, childNodes: [], events: new Map() }); }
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
    $: id => id === 'component' ? { options: [{ value: '', textContent: 'All components' }] } : results,
    el: (tag, text, className) => new Element(tag, text, className),
    button(text, action) { const item = new Element('button', text); item.addEventListener('click', action); return item; },
    copyContextButton: () => new Element('button', 'Copy context for AI'),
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

test('a pinned trace can be compared across releases and restored by browser history', async () => {
  const { results, globals } = testDocument();
  const frames = [{}];
  const history = {
    get state() { return frames.at(-1); },
    replaceState(value) { frames[frames.length - 1] = value; },
    pushState(value) { frames.push(value); },
  };
  const sources = [];
  const ui = fixture(async ({ options, release }) => ({ routine: { label: 'Get quantity' },
    source: { id: options.id, line: options.line, path: 'read/Inventory.plsql', layer: release ? 'Cust' : 'Core' },
    rows: [] }), { ...globals, history, showSource: (...args) => sources.push(args) });
  ui.state.info = { releases: [{ label: '23R2' }, { label: '25R2' }] };
  const render = current => { ui.state.resultRequest = current; return ui.renderRoutine(current); };
  const action = name => results.find(node => node.tag === 'button' && node.textContent === name);
  ui.state.generation = 83;
  ui.resetRoutineReview();
  ui.openRoutine({ id: 8, name: 'Get', line: 2, path: 'read/Inventory.plsql' }, 0);
  const older = ui.state.routineStack[0];
  await render(1);
  action('Pin for comparison').fire('click');
  ui.state.release = 1;
  ui.resetRoutineReview();
  ui.openRoutine({ id: 8, name: 'Get', line: 2 }, 1);
  const newer = ui.state.routineStack[1];
  assert.equal(ui.state.routinePinned, older.key);
  await render(2);
  assert.ok(results.find(node => node.textContent.startsWith('Pinned · 23R2') && node.textContent.includes('read/Inventory.plsql')));
  action('Compare with pinned').fire('click');
  await render(3);
  const comparison = results.find(node => node.className === 'routine-comparison');
  assert.equal(comparison.childNodes.length, 2);
  assert.ok(comparison.childNodes[0].find(node => node.textContent.startsWith('23R2 · Core')));
  assert.ok(comparison.childNodes[1].find(node => node.textContent.startsWith('25R2 · Cust')));
  comparison.childNodes[0].find(node => node.textContent === 'Open declaration').fire('click');
  comparison.childNodes[1].find(node => node.textContent === 'Open declaration').fire('click');
  assert.deepEqual(sources, [[8, 2, 0], [8, 2, 1]]);
  assert.equal(ui.state.routineComparison.left, older.key);
  assert.equal(ui.state.routineComparison.right, newer.key);
  assert.equal(ui.restoreRoutineHistory(frames[0].routineReview), true);
  assert.equal(ui.state.routineComparison, undefined);
  assert.equal(ui.state.routineActive, newer.key);
  assert.equal(ui.restoreRoutineHistory(frames[1].routineReview), true);
  assert.equal(ui.state.routineComparison.left, older.key);
  await render(4);
  action('Close comparison').fire('click');
  assert.equal(ui.state.routineStack.length, 2);
  assert.equal(ui.state.routinePinned, older.key);
  ui.state.generation++;
  ui.resetRoutineReview();
  assert.equal(ui.restoreRoutineHistory(frames[1].routineReview), false);
  assert.equal(ui.state.routineStack.length, 0);
});

test('a verified Core base can be opened directly without changing the pinned routine', async () => {
  const { results, globals } = testDocument();
  const target = { id: 4, name: 'Posting', line: 6, path: 'ledger/Posting.plsql', layer: 'Core', action: 'trace' };
  const ui = fixture(async ({ options }) => {
    if (options.id === 2) return { routine: { label: 'Cust posting' }, coreBase: target, rows: [{
      kind: 'call', line: 8, id: 'call:8', depth: 0, label: 'super', base: true, reachable: true, targets: [target],
    }] };
    return { routine: { label: 'Other routine' }, rows: [] };
  }, globals);
  const render = current => { ui.state.resultRequest = current; return ui.renderRoutine(current); };
  ui.openRoutine({ id: 7, line: 3, name: 'Unrelated' });
  ui.state.routinePinned = ui.state.routineActive;
  const pin = ui.state.routinePinned;
  ui.openRoutine({ id: 2, name: 'Posting', line: 4, layer: 'Cust' });
  await render(1);
  assert.ok(results.find(node => node.textContent === 'Compare with Core base'));
  results.find(node => node.textContent === 'Compare super with Core').fire('click');
  assert.equal(ui.state.routinePinned, pin);
  assert.equal(ui.state.routineComparison.type, 'core');
  await render(2);
  assert.ok(results.find(node => node.textContent === 'Cust and Core base traces'));
  assert.ok(!results.find(node => node.textContent === 'Compare with Core base'));
  ui.closeRoutine(ui.state.routineComparison.right);
  assert.equal(ui.state.routineComparison, undefined);
  assert.ok(ui.state.routineStack.some(entry => entry.key === pin));
});

test('searching beyond the trace tab limit keeps the pinned routine available', () => {
  const ui = fixture();
  ui.openRoutine({ id: 1, line: 2, name: 'Pinned' });
  ui.state.routinePinned = ui.state.routineActive;
  for (let id = 2; id <= 16; id++) ui.openRoutine({ id, line: 3, name: 'Routine ' + id });
  assert.equal(ui.state.routineStack.length, 12);
  assert.ok(ui.state.routineStack.some(entry => entry.key === ui.state.routinePinned));
  assert.equal(ui.state.routineStack.at(-1).id, 16);
});
