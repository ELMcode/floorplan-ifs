import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { sourceDiff } from '../ifs/lib/diff.mjs';
import { createWorkbench } from '../ifs/lib/server.mjs';

const workbench = await readFile(new URL('../ifs/assets/workbench.js', import.meta.url), 'utf8');
const comparison = await readFile(new URL('../ifs/assets/source-comparison.js', import.meta.url), 'utf8');

class Element {
  constructor(tag, text, className = '') {
    this.tag = tag;
    this.textContent = text;
    this.className = className;
    this.children = [];
    this.attributes = {};
    this.handlers = {};
  }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  descendants() { return this.children.flatMap(child => [child, ...(child.descendants?.() ?? [])]); }
  querySelector(selector) {
    const classes = selector.split(', ').map(item => item.slice(1));
    return this.descendants().find(child => child.className?.split(' ').some(name => classes.includes(name)));
  }
  scrollIntoView() { this.scrolled = true; }
  showModal() { this.open = true; this.openCount = (this.openCount ?? 0) + 1; }
}

function dialogModel(request) {
  const nodes = Object.fromEntries(['source', 'editor', 'source-lines', 'source-title', 'source-path', 'source-tools']
    .map(id => [id, new Element('div')]));
  const el = (...args) => new Element(...args);
  const context = vm.createContext({
    state: { release: 1, generation: 19, sourceRequest: 0 },
    $: id => nodes[id], el, request, URLSearchParams,
    anchor: (title, href) => Object.assign(el('a', title), { href }),
    copyContextButton: selection => Object.assign(el('button', 'Copy context for AI'), { selection }),
  });
  vm.runInContext(workbench.slice(workbench.indexOf('function option('), workbench.indexOf('async function request('))
    + comparison + workbench.slice(workbench.indexOf('async function showSource('), workbench.indexOf('function setTrace(')), context);
  return { nodes, run: script => vm.runInContext(script, context) };
}

const excerpt = { path: 'demo/Order.plsql', line: 25, start: 24, lines: ['BEGIN', '  SELECT id;', 'END;'],
  editor: 'vscode://file/C:/fixture/Order.plsql:25' };

test('only validated distinct finding excerpts are compared, with the added column preferred', () => {
  const { run } = dialogModel();
  assert.equal(run('typeof findingEvidencePair'), 'function');
  assert.equal(run('findingEvidencePair({ line: 25, evidence: [{ line: 25 }, { line: 27 }, { id: 3 }] }, 0)'), null);
  const issue = '{ line: 25, evidence: [{ id: 2, line: 25 }, { id: 3, line: 1, added: true }] }';
  assert.deepEqual(JSON.parse(run('JSON.stringify(findingEvidencePair(' + issue + ', 0))')), [
    { id: 0, line: 25, label: 'Finding' }, { id: 3, line: 1, label: 'Added Cust column' },
  ]);
  assert.equal(run('findingEvidencePair({ line: 0, evidence: [{ id: 3, line: 1 }] }, 0)'), null);
  assert.equal(run('findingEvidencePair({ line: 25, evidence: [{ line: 39 }] }, 0)[1].id'), 0);
});

test('split diff pairs change runs, retaining original source numbers, additions and removals', () => {
  const { run } = dialogModel();
  assert.equal(run('typeof pairedDiffRows'), 'function');
  const { rows } = sourceDiff('start\nold 1\nold 2\nseparator\nend', 'start\nnew 1\nseparator\nnew 2\nend');
  const actual = JSON.parse(run('JSON.stringify(pairedDiffRows(' + JSON.stringify(rows) + '))'));
  assert.deepEqual(actual.map(({ before, after }) => [before?.line, after?.line]), [[1, 1], [2, 2], [3, undefined], [4, 3], [undefined, 4], [5, 5]]);
  assert.deepEqual(actual[1], { before: { line: 2, text: 'old 1', kind: 'remove' }, after: { line: 2, text: 'new 1', kind: 'add' } });
});

test('diff dialog defaults to unified and switches accessible layout without another request', async () => {
  const requests = [];
  const { nodes, run } = dialogModel(async uri => {
    requests.push(uri);
    return { ...sourceDiff('old', 'new'), before: 'Core/A.plsql', after: 'Core/B.plsql' };
  });
  await run('showDiff({ before: 0, after: 1, beforeLine: 12, afterLine: 15 })');
  assert.ok(nodes['source-lines'].querySelector('.diff-remove'));
  assert.equal(nodes['source-tools'].hidden, false);
  const label = nodes['source-tools'].children[0];
  const choice = label.children[0];
  assert.equal(label.textContent, 'Layout');
  assert.deepEqual(JSON.parse(JSON.stringify(nodes['source-tools'].children[1].selection.selections)), [
    { release: 0, id: 0, line: 12, label: 'Before' },
    { release: 1, id: 1, line: 15, label: 'After' }
  ]);
  assert.equal(choice.value, 'unified');
  choice.value = 'split';
  choice.handlers.change();
  const table = nodes['source-lines'].descendants().find(node => node.tag === 'table');
  assert.deepEqual(table.descendants().filter(node => node.tag === 'th').map(node => node.textContent),
    ['Before', 'After']);
  assert.match(requests[0], /^\/api\/diff\?/);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[0].split('?')[1])),
    { release: '1', generation: '19', before: '0', after: '1', beforeLine: '12', afterLine: '15' });
  choice.value = 'unified';
  choice.handlers.change();
  assert.ok(nodes['source-lines'].querySelector('.diff-add'));
  assert.equal(requests.length, 1);
  assert.equal(nodes.source.openCount, 1);
});

test('evidence uses indexed source requests and retains the healthy excerpt when the other is stale', async () => {
  const requests = [];
  const { nodes, run } = dialogModel(async uri => {
    const query = Object.fromEntries(new URLSearchParams(uri.split('?')[1]));
    requests.push(query);
    if (query.id === '3') throw new Error('The file changed after indexing. Reindex to see its current contents.');
    return excerpt;
  });
  assert.equal(run('typeof showEvidenceComparison'), 'function');
  await run('showEvidenceComparison([{ id: 0, line: 25, label: "Finding" }, { id: 3, line: 1, label: "Added Cust column" }], 0)');
  const sections = nodes['source-lines'].descendants().filter(node => node.tag === 'section');
  assert.deepEqual(sections.map(section => section.children[0].textContent), ['Finding', 'Added Cust column']);
  assert.equal(sections[0].querySelector('.active').children[0].textContent, 25);
  assert.equal(sections[0].descendants().find(node => node.tag === 'a').href, excerpt.editor);
  assert.match(sections[1].children[1].textContent, /changed after indexing/);
  assert.deepEqual(requests, [{ release: '0', generation: '19', id: '0', line: '25' }, { release: '0', generation: '19', id: '3', line: '1' }]);
});

test('a subsequent source action supersedes comparison responses in the same dialog', async () => {
  const pending = [];
  const { nodes, run } = dialogModel(uri => uri.includes('id=99') ? Promise.resolve(excerpt)
    : new Promise(resolve => pending.push(resolve)));
  assert.equal(run('typeof showEvidenceComparison'), 'function');
  const loading = run('showEvidenceComparison([{ id: 0, line: 25, label: "Finding" }, { id: 3, line: 1, label: "Related evidence" }], 0)');
  await run('showSource(99, 25)');
  for (const resolve of pending) resolve({ ...excerpt, path: 'stale-result' });
  await loading;
  assert.equal(nodes.source.openCount, 1);
  assert.equal(nodes['source-title'].textContent, 'Source evidence');
  assert.match(nodes['source-path'].textContent, /Order\.plsql/);
  assert.deepEqual(JSON.parse(JSON.stringify(nodes['source-tools'].children[0].selection)),
    { release: 1, generation: 19, id: 99, line: 25 });
});

test('the workbench serves the split comparison asset from its local origin', async t => {
  const app = createWorkbench([{ label: 'fixture', core: 'unused' }]);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const page = await fetch(origin).then(res => res.text());
  assert.match(page, /<script defer src="\/source-comparison\.js"><\/script>/);
  const response = await fetch(origin + '/source-comparison.js');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/javascript/);
  assert.match(await response.text(), /function showEvidenceComparison/);
});
