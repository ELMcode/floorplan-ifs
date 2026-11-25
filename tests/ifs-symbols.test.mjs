import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexRelease } from '../ifs/lib/index.mjs';
import { inspectObject, objectImpact, searchSymbols } from '../ifs/lib/symbols.mjs';
import { compilerGuards } from '../ifs/lib/source-context.mjs';

test('object graph follows the command, action, service routine and target method', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-symbols-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'demo'));
  for (const [name, content] of [
    ['Orders.client', 'client Orders;\ncomponent DEMO;\nlayer Core;\nprojection OrderHandling;\ncommand ReleaseNow {\n execute {\n  call ReleaseOrder();\n }\n}'],
    ['OrderHandling.projection', 'projection OrderHandling;\ncomponent DEMO;\nlayer Core;\naction ReleaseOrder;'],
    ['OrderHandling.plsvc', 'layer Core;\nPROCEDURE Release_Order___ IS\nBEGIN\n Stock_API.Do_Work(1);\nEND;'],
    ['Stock.plsql', 'layer Core;\nPROCEDURE Do_Work(id_ NUMBER) IS\nBEGIN\n Log_It(id_);\nEND;\nPROCEDURE Log_It(id_ NUMBER) IS\nBEGIN\n NULL;\nEND;'],
  ]) await fs.writeFile(path.join(root, 'demo', name), content);
  const index = await indexRelease({ label: 'test', core: root });
  const start = searchSymbols(index, { q: 'Orders.ReleaseNow' }).items[0];
  const graph = objectImpact(index, start.ref, { direction: 'outgoing', depth: 5 });
  assert.deepEqual(graph.nodes.map(n => n.name), ['ReleaseNow', 'ReleaseOrder', 'Release_Order___', 'Do_Work', 'Log_It']);
  const end = searchSymbols(index, { q: 'Stock_API.Log_It' }).items[0];
  assert.equal(inspectObject(index, end.ref, { direction: 'incoming' }).items[0].other.name, 'Do_Work');
});

test('component requirements are proven on the chosen branch only', () => {
  const src = '$IF ((Component_A_SYS.INSTALLED AND Installed_Component_SYS."B") OR Component_A_SYS.INSTALLED) $THEN\nfirst' +
    '\n$ELSIF NOT Component_D_SYS.INSTALLED $THEN\nsecond\n$ELSE\nthird\n$END\nafter';
  const inside = compilerGuards(src);
  assert.deepEqual(inside(src.indexOf('first')), ['A']);
  assert.deepEqual(inside(src.indexOf('second')), []);
  assert.deepEqual(inside(src.indexOf('third')), []);
  assert.deepEqual(inside(src.indexOf('after')), []);
});
