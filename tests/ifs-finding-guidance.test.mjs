import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { describeArtifact, listIssues } from '../ifs/lib/queries.mjs';
import { createWorkbench } from '../ifs/lib/server.mjs';

const workbench = await readFile(new URL('../ifs/assets/workbench.js', import.meta.url), 'utf8');

test('every indexed Findings rule has a review action and uses syntax appropriate to its artifact', async () => {
  const source = await readFile(new URL('../ifs/assets/finding-guidance.js', import.meta.url), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(source, context);
  const guide = vm.runInContext('findingGuidance', context);
  const codes = [...workbench.match(/const issueTypes = \[([^\]]+)\];/)[1].matchAll(/'([A-Z_]+)'/g)].map(match => match[1]);
  for (const code of codes) {
    const entry = guide({ code, kind: 'call' }, { kind: 'plsql', layer: 'Cust' });
    assert.ok(entry?.review?.length >= 25, code);
  }
  assert.match(guide({ code: 'DYNAMIC_NOT_GUARDED', kind: 'include' }, { kind: 'projection' }).pattern, /@DynamicComponentDependency/);
  assert.match(guide({ code: 'DYNAMIC_NOT_GUARDED', kind: 'call' }, { kind: 'plsql' }).pattern, /\$IF Component_.*\.INSTALLED/);
  assert.match(guide({ code: 'MISSING_OVERRIDE', kind: 'procedure' }, { kind: 'plsql' }).pattern, /super\(id_\)/);
  assert.match(guide({ code: 'COLUMN_AMBIGUOUS' }, { layer: 'Core' }).review, /Cust column/);
  assert.match(guide({ code: 'DATATYPE_MISMATCH', expected: 'TEXT(20)', actual: 'TEXT(50)' }).review, /TEXT\(20\).*TEXT\(50\)/);
  assert.equal(guide({ code: 'TO_BE_ADDED' }), null);
});

test('a filtered Findings row identifies the exact ordinal on its artifact issue page', () => {
  const findings = Array.from({ length: 14 }, (_, i) => ({ code: i === 12 ? 'COLUMN_AMBIGUOUS' : 'UNRESOLVED', name: 'Target' + i, line: i + 1 }));
  const file = { id: 0, name: 'Orders', layer: 'Cust', component: 'DEMO', path: 'demo/Orders-Cust.plsql', members: [] };
  const index = { files: [file], issues: [findings], out: [[]], incoming: [[]] };
  const filters = { code: 'COLUMN_AMBIGUOUS', withIssueIndex: '1' };
  const { items: [selected] } = listIssues(index, filters);
  assert.equal(selected.issueIndex, 12);
  assert.equal(listIssues(index, { code: 'COLUMN_AMBIGUOUS' }).items[0].issueIndex, undefined);
  const detail = describeArtifact(index, selected.id, { limit: 10, issueOffset: Math.floor(selected.issueIndex / 10) * 10 });
  assert.deepEqual(detail.issues.items[selected.issueIndex - detail.issues.offset], findings[12]);
});

test('a finding title opens its dedicated context while retaining a copyable link', async () => {
  const state = { release: 1, generation: 19 };
  let opened, focused = false;
  const appendable = () => ({ children: [], append(...nodes) { this.children.push(...nodes); } });
  const context = vm.createContext({ state, labels: { COLUMN_AMBIGUOUS: 'Ambiguous column' }, el: appendable,
    url: (route, options, release) => route + '?' + new URLSearchParams({ release, generation: state.generation,
      ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) }),
    anchor: (caption, href) => ({ caption, href, addEventListener(type, fn) { this[type] = fn; } }),
    beginInspection(next) { state.focus = { ...next, offsets: {} }; return state.focus; },
    loadFindingContext(frame, focusHeading) { opened = frame; focused = focusHeading; },
  });
  const focus = await readFile(new URL('../ifs/assets/finding-context.js', import.meta.url), 'utf8');
  const functions = workbench.slice(workbench.indexOf('function findingLabel('), workbench.indexOf('async function renderResults(')) +
    focus.slice(focus.indexOf('function findingEntry('), focus.indexOf('function findingNode('));
  vm.runInContext(functions, context);
  const [link] = vm.runInContext('findingLabel({ code: "COLUMN_AMBIGUOUS", id: 22, issueIndex: 12 }).children', context);
  const destination = new URL(link.href, 'http://127.0.0.1');
  assert.deepEqual(Object.fromEntries(destination.searchParams), { release: '1', generation: '19', view: 'issues', id: '22', finding: '12' });
  let handled = false;
  const event = { button: 0, ctrlKey: true, preventDefault() { handled = true; } };
  link.click(event);
  assert.equal(handled, false);
  assert.equal(opened, undefined);
  link.click({ ...event, ctrlKey: false });
  await Promise.resolve();
  assert.equal(handled, true);
  assert.deepEqual([opened.id, opened.release, opened.finding, opened.kind, opened.findingType, focused], [22, 1, 12, 'finding', 'diagnostic', true]);
});

test('the workbench loads finding guidance from the same local origin', async t => {
  const app = createWorkbench([{ label: 'fixture', core: 'unused' }]);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const html = await fetch(origin).then(res => res.text());
  assert.match(html, /<script defer src="\/finding-context\.js"><\/script>/);
  assert.match(html, /<script defer src="\/finding-guidance\.js"><\/script>\s*<script defer src="\/workbench\.js">/);
  const response = await fetch(origin + '/finding-guidance.js');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/javascript/);
  assert.match(await response.text(), /function findingReviewBlock/);
});
