import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { changeComments, changeDirectoryPage, changePage, contributorPage, localFileHistory, localReleaseHistory } from '../ifs/lib/change-history.mjs';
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
  const authors = await contributorPage(index, {}, read, () => true);
  assert.deepEqual(authors.authors.map(a => [a.author, a.count, a.files]), [['Test', 60, [1]]]);
  const rest = await contributorPage(index, authors.next, read, () => true);
  assert.deepEqual(rest.authors.map(a => [a.author, a.count]), [['Test', 3]]);
  assert.equal(rest.unavailable, 1);
  assert.equal(rest.oversized, 1);
  let reads = 0;
  const canceled = await changePage(index, {}, async () => { reads++; return raw; }, () => reads === 0);
  assert.equal(reads, 1);
  assert.equal(canceled.completedFiles, 0);
  assert.deepEqual(canceled.hits, []);
});

test('the shared directory scans each file once, retains inherited comments and groups exact tickets across case', async () => {
  const files = ['Core', 'Cust', 'Cust'].map((layer, id) => ({ layer, id, component: 'SHPMNT', path: id + '.plsql', kind: 'plsql' }));
  const index = { files, components: new Map([['SHPMNT', [0, 1, 2]]]) };
  const inherited = '-- (+) 241215 Sample OPS-123 (see OPS-456 and OPS-1234)';
  const source = [inherited, ...Array.from({ length: 63 }, () => '-- (+) 251212 Example ops-123')].join('\n');
  const reads = [];
  const read = async (_, id) => { reads.push(id); return [inherited, source, null][id]; };
  const directory = await changeDirectoryPage(index, { layer: 'all', component: 'SHPMNT' }, read, () => true);
  assert.deepEqual(reads, [0, 1, 2]);
  assert.equal(directory.comments, 65);
  assert.equal(directory.completedFiles, 3);
  assert.equal(directory.unavailable, 1);
  assert.equal(directory.next, null);
  assert.deepEqual(directory.tickets.map(row => [row.ticket, row.count, row.files, row.layers]), [
    ['OPS-123', 65, [0, 1], ['Core', 'Cust']], ['OPS-456', 2, [0, 1], ['Core', 'Cust']], ['OPS-1234', 2, [0, 1], ['Core', 'Cust']]
  ]);
  assert.deepEqual(directory.authors.map(row => [row.author, row.count]), [['Sample', 2], ['Example', 63]]);
  const exact = await changePage(index, { layer: 'Cust', ticket: 'ops-456' }, read, () => true);
  assert.deepEqual(exact.hits.map(row => [row.layer, row.line, row.claimedAuthor, row.claimedDate]), [['Cust', 1, 'Sample', '241215']]);
  const caseInsensitive = changeComments(source, 'plsql', { ticket: 'OPS-123', limit: 100 });
  assert.equal(caseInsensitive.hits.length, 64);
  assert.deepEqual(changeComments('-- ticket: OPS-1234\n-- issue: OPS-123. field', 'plsql', { ticket: 'OPS-123' }).hits.map(row => row.line), [2]);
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
  const index = { roots: { Cust: root }, files: [{ id: 0, layer: 'Cust', component: 'DEMO', path: file }] };
  const history = await localFileHistory(index, 0);
  assert.equal(history.status, 'ready');
  assert.equal(history.commits.length, 1);
  assert.equal(history.commits[0].author, 'Synthetic Editor');
  assert.match(history.commits[0].commit, /^[a-f\d]{40,64}$/);
  assert.match(history.commits[0].authorDate, /^\d{4}-/);
  assert.doesNotMatch(JSON.stringify(history), /example\.invalid|Different path/);
  const release = await localReleaseHistory(index);
  assert.equal(release.roots[0].layer, 'Cust');
  assert.deepEqual(release.roots[0].commits.map(c => c.subject), ['Different path', 'Create test fixture for [address removed]']);
  assert.deepEqual(release.roots[0].commits[0].files, [{ path: other }]);
  assert.deepEqual(release.roots[0].commits[0].folders, ['.']);
  const filtered = await localReleaseHistory(index, { layer: 'Cust', component: 'DEMO' });
  assert.equal(filtered.roots[0].commits.length, 1);
  assert.deepEqual(filtered.roots[0].commits[0].files, [{ id: 0, component: 'DEMO', path: file }]);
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

test('repository author coverage includes only the newest 100 commits on local HEAD and reports missing roots', async t => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { t.skip('Git is unavailable'); return; }
  const root = await fixture(t), core = path.join(root, 'core'), cust = path.join(root, 'cust');
  await Promise.all([mkdir(core), mkdir(cust)]);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: core });
  const commits = [];
  for (let i = 0; i < 102; i++) {
    commits.push('commit refs/heads/main\ncommitter ' + (i < 2 ? 'Older' : 'Recent') + ' <fixture@example.invalid> ' +
      (1700000000 + i) + ' +0000\ndata ' + String(i).length + '\n' + i + '\n');
  }
  execFileSync('git', ['fast-import', '--quiet'], { cwd: core, input: commits.join('\n') + '\ndone\n', stdio: ['pipe', 'pipe', 'pipe'] });
  const { roots } = await localReleaseHistory({ roots: { Core: core, Cust: cust } });
  assert.equal(roots[0].more, true);
  assert.equal(roots[0].commits.length, 100);
  assert.ok(roots[0].commits.every(c => c.author === 'Recent'));
  assert.equal(roots[1].status, 'no-repository');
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
  const directory = route => fetch(base + route + '?release=0&generation=' + generation);
  assert.equal((await get('&q=REQ')).status, 409);
  assert.equal((await get('&generation=' + generation + '&path=etc&q=REQ')).status, 400);
  assert.equal((await get('&generation=' + generation + '&id=999')).status, 400);
  assert.equal((await get('&generation=' + generation + '&q=x')).status, 400);
  assert.equal((await fetch(base + '/api/contributors?release=0')).status, 409);
  assert.equal((await fetch(base + '/api/change-directory?release=0')).status, 409);
  assert.equal((await fetch(base + '/api/release-history?release=0&generation=' + generation + '&path=elsewhere')).status, 400);
  const listing = await (await directory('/api/contributors')).json();
  assert.deepEqual(listing.authors.map(a => [a.author, a.count, a.layers]), [['Fixture', 1, ['Cust']]]);
  assert.equal(listing.completedFiles, 1);
  const current = await (await directory('/api/change-directory')).json();
  assert.deepEqual(current.tickets.map(a => [a.ticket, a.count, a.layers]), [['REQ-231', 1, ['Cust']]]);
  assert.deepEqual(current.authors, listing.authors);
  assert.equal((await (await directory('/api/release-history')).json()).roots[0].status, 'no-repository');
  const partialName = await (await get('&generation=' + generation + '&author=Fix')).json();
  assert.deepEqual(partialName.hits, []);
  const exactName = await (await get('&generation=' + generation + '&author=Fixture')).json();
  assert.equal(exactName.hits.length, 1);
  assert.equal((await get('&generation=' + generation + '&ticket=REQ+231')).status, 400);
  const exactTicket = await (await get('&generation=' + generation + '&ticket=req-231')).json();
  assert.equal(exactTicket.hits.length, 1);
  const partialTicket = await (await get('&generation=' + generation + '&ticket=req-23')).json();
  assert.deepEqual(partialTicket.hits, []);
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
