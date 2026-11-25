import assert from 'node:assert/strict';
import test from 'node:test';
import { componentDirectory } from '../ifs/lib/components.mjs';
import { describeArtifact, linkOccurrences } from '../ifs/lib/queries.mjs';

test('the inspector groups both directions by physical artifact and keeps every source occurrence', () => {
  const files = ['Orders', 'Order', 'Order'].map((name, id) => ({
    id, name, kind: 'projection', layer: id === 2 ? 'Cust' : 'Core', path: 'demo/' + id, members: [],
  }));
  const edge = (source, target, line, kind) => ({ source, target, line, kind, name: 'Order' });
  const out = [edge(0, 1, 4, 'projection'), edge(0, 2, 5, 'projection'), edge(0, 1, 12, 'binding'), edge(0, 0, 15, 'ui-use')];
  const incoming = [edge(1, 0, 91, 'binding'), edge(1, 0, 104, 'binding'), out[3]];
  const index = { files, out: [out], incoming: [incoming], issues: [[]] };
  const plain = describeArtifact(index, 0);
  assert.equal(plain.outgoing.total, 4);
  assert.equal(plain.outgoing.items[2].file.id, 1);
  const grouped = describeArtifact(index, 0, { groupLinks: '1', limit: 2 });
  assert.equal(grouped.outgoing.total, 3);
  assert.deepEqual(grouped.outgoing.items.map(g => [g.file.id, g.count, g.kinds]),
    [[1, 2, ['projection', 'binding']], [2, 1, ['projection']]]);
  assert.equal(grouped.incoming.total, 2);
  assert.equal(grouped.incoming.items[0].first.source, 1);
  const page = linkOccurrences(index, 0, 1, { direction: 'incoming', offset: 1, limit: 1 });
  assert.equal(page.total, 2);
  assert.deepEqual(page.items, [incoming[1]]);
  assert.deepEqual(linkOccurrences(index, 0, 0, { direction: 'outgoing' }).items, [out[3]]);
  assert.equal(linkOccurrences(index, 0, 45, { direction: 'incoming' }), null);
  assert.equal(linkOccurrences(index, 0, 1, { direction: 'both' }), null);
});

test('component directory accounts for every component, direct Cust links and layered descriptions', async () => {
  const files = [
    ['custom', 'Cust'], ['orders', 'Core'], ['orders', 'Cust'], ['shared', 'Core'], ['other', 'Core'],
  ].map(([component, layer], id) => ({ id, component, layer, kind: 'component' }));
  const components = new Map([['custom', [0]], ['orders', [1, 2]], ['shared', [3]], ['other', [4]]]);
  const index = { files, components, out: [[{ target: 3 }], [], [], [], []] };
  const descriptions = ['[ComponentName]\nDescription=Customer Extension', '[ComponentName]\nDescription=Orders',
    '[Connections]\nDescription=Wrong section', '', ''];
  const read = async (_, id) => descriptions[id];
  const entries = await componentDirectory(index, read);
  assert.deepEqual(entries.map(({ name, group, core, cust }) => [name, group, core, cust]), [
    ['custom', 'cust', 0, 1], ['orders', 'customized', 1, 1], ['other', 'core', 1, 0], ['shared', 'linked', 1, 0],
  ]);
  assert.equal(entries[1].description, 'Orders');
  descriptions[2] = '[ComponentName]\nDescription=Custom Orders';
  assert.equal((await componentDirectory(index, read))[1].description, 'Custom Orders');
});
