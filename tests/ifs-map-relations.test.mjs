import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { componentNeighbors } from '../ifs/lib/file-trail.mjs';

test('full-index component neighbors include every external peer and every kind in each direction', () => {
  const names = ['INVENT', 'INVENT', 'ORDER', ...Array.from({ length: 31 }, (_, i) => 'S' + i)];
  const files = names.map(component => ({ component }));
  const index = { files, components: new Map([['INVENT', [0, 1]]]), out: files.map(() => []), incoming: files.map(() => []) };
  const add = (source, target, kind) => {
    const edge = { source, target, kind };
    index.out[source].push(edge);
    index.incoming[target].push(edge);
  };
  for (let i = 2; i < files.length; i++) add(i, 0, 'call');
  add(2, 1, 'read');
  add(2, 1, 'read');
  add(2, 1, 'component');
  add(0, 2, 'write');
  add(0, 1, 'layers');
  const incoming = { component: 'invent', direction: 'incoming' };
  const result = componentNeighbors(index, incoming);
  assert.equal(result.total, 32);
  assert.equal(result.items[0].component, 'ORDER');
  assert.equal(result.items[0].count, 4);
  assert.deepEqual({ ...result.items[0].relations }, { call: 1, read: 2, component: 1 });
  const second = componentNeighbors(index, { ...incoming, offset: result.pageSize });
  assert.equal(new Set([...result.items, ...second.items].map(item => item.component)).size, 32);
  const outgoing = componentNeighbors(index, { component: 'INVENT', direction: 'outgoing' });
  assert.equal(outgoing.total, 1);
  assert.deepEqual({ ...outgoing.items[0].relations }, { write: 1 });
  assert.equal(componentNeighbors(index, { ...incoming, component: 'absent' }), null);
  assert.equal(componentNeighbors(index, { ...incoming, direction: 'both' }), null);
});

test('a map inspector counts unique peers per direction and spells out every relationship beside its color', async () => {
  const source = await readFile(new URL('../skills/floorplan/assets/viewer.html', import.meta.url), 'utf8');
  const G = { links: [
    { a: 'ORDER', b: 'INVENT', k: 'call', w: 5, relations: { call: 5 } },
    { a: 'ORDER', b: 'INVENT', k: 'data', w: 4, relations: { read: 3, write: 1 } },
    { a: 'INVENT', b: 'ORDER', k: 'config', w: 2, relations: { component: 2 } },
  ] };
  const context = vm.createContext({ G, chain: id => [id, 'root'], info: id => ({ name: id, desc: 'Core' }),
    humanize: text => text[0].toUpperCase() + text.slice(1), nameOf: String, h: String, hk: String,
    KINDS: ['call', 'data', 'config'] });
  const functions = source.slice(source.indexOf('function accumulateRelations('), source.indexOf('function itemPanel('));
  vm.runInContext(functions, context);
  const rows = context.connections('INVENT');
  assert.equal(rows.inn.length, 1);
  assert.equal(rows.out.length, 1);
  assert.match(rows.inn[0], /data-go="ORDER"/);
  for (const label of ['Call · 5', 'Read · 3', 'Write · 1']) assert.ok(rows.inn[0].includes(label));
  assert.ok(rows.out[0].includes('Deployment dependency · 2'));
});
