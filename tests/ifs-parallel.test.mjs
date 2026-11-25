import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseInWorkers } from '../ifs/lib/parallel.mjs';
import { parseRecord } from '../ifs/lib/reader.mjs';

test('worker batches return identical metadata and read failures by input ordinal', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-parallel-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir,'Order.projection'),

    'projection Order;\ncomponent DEMO;\nlayer Core;\nentityset Items for OrderItem;');
  const work = ['Order.projection', 'Missing.projection', 'Order.projection']
    .map((path, id) => ({ record: { path, kind: 'projection', layer: 'Core' }, id }));
  const batches = [[work[0]],[work[1],work[2]]];
  const output = [];
  await parseInWorkers({Core: dir}, 2, () => batches.shift(), ({ id }, value) => { output[id] = value; });
  assert.deepEqual(output[0], await parseRecord(dir, work[0].record));
  assert.equal(output[1].code, 'ENOENT');
  assert.deepEqual(output[2], output[0]);
});
