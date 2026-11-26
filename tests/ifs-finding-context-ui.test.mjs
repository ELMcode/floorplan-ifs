import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../ifs/assets/finding-context.js', import.meta.url), 'utf8');

function fixture(request) {
  class Element {
    constructor(tag, text, className) {
      Object.assign(this, { tag, text, className, children: [], classList: new Set(), attributes: new Map() });
    }
    setAttribute(key, value) { this.attributes.set(key, value); }
    removeAttribute(key) { this.attributes.delete(key); }
    append(...elements) { this.children.push(...elements); }
    replaceChildren(...elements) { this.children = elements; }
  }
  const context = vm.createContext({ request, url: (...parts) => parts, el: (...args) => new Element(...args) });
  vm.runInContext(source, context);
  return vm.runInContext('anchoredExcerpt', context);
}

test('automatically loads five hash-checked excerpt lines with exact line selection and literal text', async () => {
  let fulfill;
  const load = fixture(input => {
    assert.equal(input[0], '/api/source');
    assert.equal(input[1].id, 8);
    assert.equal(input[1].line, 11);
    assert.equal(input[2], 0);
    return new Promise(resolve => { fulfill = resolve; });
  });
  const panel = load({ id: 8, release: 0, line: 11 }, () => true);
  assert.equal(panel.attributes.get('aria-busy'), 'true');
  assert.equal(panel.children[0].attributes.get('role'), 'status');
  const lines = Array.from({ length: 21 }, (_, i) => 'line ' + i);
  lines[10] = '<COLUMN name="Status"/>';
  fulfill({ line: 11, start: 1, lines });
  await setImmediate();
  const excerpt = panel.children[0];
  assert.equal(panel.attributes.has('aria-busy'), false);
  assert.deepEqual(excerpt.children.map(row => row.children[0].text), [9, 10, 11, 12, 13]);
  assert.deepEqual(excerpt.children.filter(row => row.attributes.get('aria-current') === 'true').map(row => row.children[0].text), [11]);
  const raw = excerpt.children[2].children[1];
  assert.equal(raw.tag, 'code');
  assert.equal(raw.text, lines[10]);
  assert.equal(raw.children.length, 0);
});

test('reports stale source and skips detached excerpts after moving to another finding', async () => {
  const stale = fixture(() => Promise.reject(new Error('The file changed after indexing.')));
  const invalid = stale({ id: 1, release: 0, line: 8 }, () => true);
  await setImmediate();
  assert.equal(invalid.children[0].text, 'The file changed after indexing.');
  assert.equal(invalid.children[0].attributes.get('role'), 'alert');
  assert.equal(invalid.attributes.has('aria-busy'), false);

  let active = true, fulfill;
  const postponed = fixture(() => new Promise(resolve => { fulfill = resolve; }));
  const detached = postponed({ id: 1, release: 0, line: 8 }, () => active);
  active = false;
  fulfill({ line: 8, start: 7, lines: ['old A', 'old B', 'old C'] });
  await setImmediate();
  assert.equal(detached.children[0].text, 'Loading anchored source…');
});
