import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { changeComments, changePage, localFileHistory } from '../ifs/lib/change-history.mjs';
import { createWorkbench } from '../ifs/lib/server.mjs';

test('change comments keep date spellings and distinguish literal text from source comments', () => {
  const source = [
    "value := q'[",
    '-- (+) 270101 Sample OPS-987',
    "]';",
    '-- (+) 991399 Sample-Team DEMO_C_123-4(start) contact editor@example.invalid',
    '/* text',
    ' * (-/+) 25.3.4 Editor DEV.202(end)',
    ' */',
    '-- (+) 1234567 ? BAD',
    '-- ticket: REQ-77; author: Sample Editor',
  ].join('\n');
  const rows = changeComments(source, 'plsql').hits;
  assert.deepEqual(rows.map(r => r.line), [4, 6, 8, 9]);
  assert.deepEqual([rows[0].claimedDate, rows[0].claimedAuthor, rows[0].ticket], ['991399', 'Sample-Team', 'DEMO_C_123-4']);
  assert.deepEqual([rows[1].claimedDate, rows[1].ticket], ['25.3.4', 'DEV.202']);
  assert.equal(rows[2].claimedAuthor, undefined);
  assert.equal(rows[3].claimedAuthor, 'Sample Editor');
  assert.doesNotMatch(JSON.stringify(rows), /example\.invalid/);
  assert.deepEqual(changeComments('<A><![CDATA[<!-- DEMO-01 -->]]>\n<!-- issue: DEMO-02 -->\n</A>', 'entity').hits.map(r => r.ticket), ['DEMO-02']);
});

test('page cursors resume within a file, preserve missing-file counts and exclude Core from Cust search', async () => {
  const files = ['Core', 'Cust', 'Cust', 'Cust'].map((layer, id) => ({ layer, id, path: id + '.plsql', kind: 'plsql' }));
  files[3].stamp = { size: 2097153 };
  const index = { files };
  const raw = Array.from({ length: 63 }, () => '-- (+) 261101 Test QA-10').join('\n');
  const read = async (_, id) => { assert.notEqual(id, 0); return id === 1 ? raw : null; };
  const first = await changePage(index, { query: 'qa-10' }, read, () => true);
  assert.equal(first.hits.length, 60);
  assert.deepEqual(first.next, { cursor: 0, line: 61 });
  const end = await changePage(index, { ...first.next, query: 'QA-10' }, read, () => true);
  assert.deepEqual(end.hits.map(r => r.line), [61, 62, 63]);
  assert.equal(end.unavailable, 1);
  assert.equal(end.oversized, 1);
  assert.equal(end.next, null);
});

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'floorplan-changes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('local history is path-scoped, literal and bounded and omits email addresses', async t => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { t.skip('Git is unavailable'); return; }
  const root = await fixture(t);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=' + path.join(root, 'empty-hooks'), '-c', 'commit.gpgSign=false',
    '-c', 'user.name=Synthetic Editor', '-c', 'user.email=unit@example.invalid', ...args], { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  const file = 'test[2].plsql', other = 'test2.plsql';
  await writeFile(path.join(root, file), '-- ticket: DEMO-123\n');
  git('--literal-pathspecs', 'add', '--', file);
  git('commit', '-qm', 'Create test fixture for fixture@example.invalid');
  await writeFile(path.join(root, other), '-- ticket: OTHER-23\n');
  git('add', '--', other);
  git('commit', '-qm', 'Different path');
  const index = { roots: { Cust: root }, files: [{ id: 0, layer: 'Cust', path: file }] };
  const history = await localFileHistory(index, 0);
  assert.equal(history.status, 'ready');
  assert.equal(history.commits.length, 1);
  assert.equal(history.commits[0].author, 'Synthetic Editor');
  assert.match(history.commits[0].commit, /^[a-f\d]{40,64}$/);
  assert.match(history.commits[0].authorDate, /^\d{4}-/);
  assert.doesNotMatch(JSON.stringify(history), /example\.invalid|Different path/);
  const searchPath = process.env.PATH;
  try {
    process.env.PATH = '';
    assert.equal((await localFileHistory(index, 0)).status, 'unavailable');
  } finally { process.env.PATH = searchPath; }
  await mkdir(path.join(root, 'plain'));
  await writeFile(path.join(root, 'plain', file), '');
  index.roots.Cust = path.join(root, 'plain');
  assert.equal((await localFileHistory(index, 0)).status, 'no-repository');
});

test('workbench requires generation and indexed IDs, checks content hashes and serves the change search locally', async t => {
  const root = await fixture(t);
  const filename = path.join(root, 'Sample-Cust.plsql');
  await writeFile(filename, '-- (+) 270202 Fixture REQ-231\n');
  const app = createWorkbench([{ label: 'History fixture', cust: root }]);
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  await app.refresh();
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const { generation } = await (await fetch(base + '/api/state')).json();
  const get = query => fetch(base + '/api/change-annotations?release=0' + query);
  assert.equal((await get('&q=REQ')).status, 409);
  assert.equal((await get('&generation=' + generation + '&path=etc&q=REQ')).status, 400);
  assert.equal((await get('&generation=' + generation + '&id=999')).status, 400);
  assert.equal((await get('&generation=' + generation + '&q=x')).status, 400);
  const page = await (await get('&generation=' + generation + '&q=fixture')).json();
  assert.equal(page.hits[0].ticket, 'REQ-231');
  assert.equal(page.hits[0].line, 1);
  assert.equal((await (await fetch(base + '/api/file-history?release=0&id=0&generation=' + generation)).json()).status, 'no-repository');
  await writeFile(filename, '-- (+) 270203 Fixture REQ-232\n');
  assert.equal((await get('&generation=' + generation + '&id=0')).status, 409);
  const changed = await (await get('&generation=' + generation + '&q=REQ')).json();
  assert.equal(changed.unavailable, 1);
  assert.equal(changed.hits.length, 0);
  assert.equal((await fetch(base + '/change-history.js')).status, 200);
});
