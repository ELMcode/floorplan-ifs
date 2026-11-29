import assert from 'node:assert/strict';
import test from 'node:test';
import { searchSymbols } from '../ifs/lib/symbols.mjs';

test('routine browsing pages through executable declarations in component and layer scope', () => {
  const file = { id: 0, component: 'A', path: 'A.plsql', name: 'Example', kind: 'plsql', layer: 'Core', members:
    ['Test', 'Test_More', 'MyTest', 'Later'].map((name, i) => ({ kind: 'procedure', name, line: i + 1 })) };
  const index = { files: [file], ordered: [file], components: new Map([['A', [0]]]) };
  const options = { routines: '1', preview: '1', limit: '2', component: 'A' };
  const first = searchSymbols(index, options);
  assert.equal(first.hasMore, true); assert.equal(first.items.length, 2);
  const second = searchSymbols(index, { ...options, offset: 2 });
  assert.deepEqual(second.items.map(m => m.name), ['MyTest', 'Later']);
  assert.equal(searchSymbols(index, { ...options, layer: 'Cust' }).total, 0);
  const ranked = searchSymbols(index, { ...options, q: 'test', offset: 1 });
  assert.equal(ranked.total, 3); assert.deepEqual(ranked.items.map(m => m.name), ['Test_More', 'MyTest']);
});
