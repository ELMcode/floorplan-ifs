import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexRelease, checkIndexedInputs, prepareCache } from '../ifs/lib/index.mjs';
import { snapshotStore } from '../ifs/lib/snapshot.mjs';

test('saved graph restores Maps and shared edges and detects subsequent source changes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-snapshot-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const core = path.join(dir,'core'), cache = path.join(dir,'cache');
  await fs.mkdir(core);
  await fs.writeFile(path.join(core,'Orders.client'), 'client Orders;\ncomponent DEMO;\nlayer Core;\nprojection Work;');
  await fs.writeFile(path.join(core,'Work.projection'), 'projection Work;\ncomponent DEMO;\nlayer Core;');
  const config = [{ label: 'one', core }];
  const store = await snapshotStore(await prepareCache(cache, config), config);
  assert.equal(await store.read(), null);
  await store.save([await indexRelease(config[0])]);
  const [read] = await store.read();
  assert.ok(read.components.has('DEMO'));
  const edge = read.out.flat()[0];
  assert.equal(read.incoming[edge.target][0], edge);
  assert.equal((await checkIndexedInputs(read)).fresh, true);
  await fs.appendFile(path.join(core,'Work.projection'), '\n-- New version');
  const report = await checkIndexedInputs(read);
  assert.equal(report.fresh, false);
  assert.equal(report.changed, 1);
});
