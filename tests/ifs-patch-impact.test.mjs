import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { indexRelease } from '../ifs/lib/index.mjs';
import { inspectPatchAnchors } from '../ifs/lib/patch-impact.mjs';

test('search/replace anchor is reported only when the old anchor matched and the new one does not', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ifs-patch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const make = async (folder, filename, source) => {
    const root = path.join(dir, folder);
    await mkdir(path.join(root,'demo'), { recursive: true });
    await writeFile(path.join(root,'demo',filename), source);
    return root;
  };
  const core = (body) => 'layer Core;\nPROCEDURE Post IS\nBEGIN\n ' + body + '\nEND Post;';
  const original = await make('old', 'Order.plsql', core("log('original');"));
  const target = await make('new', 'Order.plsql', core("log('renamed');"));
  const cust = await make('cust', 'Order-Cust.plsql', 'layer Cust;\n@Overtake Core\nPROCEDURE Post IS\nBEGIN\n$SEARCH\n log(\'original\');\n$REPLACE\n log(\'cust\');\n$END\nEND Post;');
  const before = await indexRelease({ label: 'old', core: original, cust });
  const after = await indexRelease({ label: 'new', core: target, cust });
  const risks = await inspectPatchAnchors(before, after);
  assert.equal(risks.length, 1);
  assert.equal(risks[0].code, 'SEARCH_ANCHOR_LOST');
  assert.equal(risks[0].line, 5);
  assert.equal(risks[0].beforeLine, 2);
});
