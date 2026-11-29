import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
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
  assert.deepEqual(changeComments(source, 'plsql', { lines: new Set([2, 4, 9]) }).hits.map(r => r.line), [4, 9]);
  assert.deepEqual([rows[0].claimedDate, rows[0].claimedAuthor, rows[0].ticket], ['991399', 'Sample-Team', 'DEMO_C_123-4']);
  assert.deepEqual([rows[1].claimedDate, rows[1].ticket], ['25.3.4', 'DEV.202']);
  assert.equal(rows[2].claimedAuthor, undefined);
  assert.equal(rows[3].claimedAuthor, 'Sample Editor');
  assert.doesNotMatch(JSON.stringify(rows), /example\.invalid/);
  assert.deepEqual(changeComments('<A><![CDATA[<!-- DEMO-01 -->]]>\n<!-- issue: DEMO-02 -->\n</A>', 'entity').hits.map(r => r.ticket), ['DEMO-02']);
});

test('free search finds directory tickets and authors beyond the displayed comment excerpt', () => {
  const source = '-- ' + 'change description '.repeat(16) + 'ticket: QA-123; author: Editor';
  for (const query of ['qa-123', 'edit']) {
    const [row] = changeComments(source, 'plsql', { query }).hits;
    assert.equal(row.ticket, 'QA-123');
    assert.equal(row.claimedAuthor, 'Editor');
    assert.ok(!row.text.toLowerCase().includes(query));
  }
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

test('Cust history subtracts complete comment text per occurrence before filtering or pagination', async () => {
  const common = '-- 240201 CoreAuthor DEM-111 Shared';
  const long = '-- 240201 CoreAuthor DEM-222 ' + 'x'.repeat(700);
  const added = '-- 251101 CustAuthor DEM-333 Added';
  const index = { files: [
    ['Core', 'BASE', 'Unit'], ['Core', 'OTHER', 'Unit'], ['Cust', 'BASE', 'unit_Cust'], ['Cust', 'BASE', 'New']
  ].map(([layer, component, name], id) => ({ layer, component, name, kind: 'plsql', id, path: name + '.plsql' })) };
  const sources = [
    [common, long + 'original', common, '-- ticket: DEM-444 contact alpha@example.invalid'].join('\n'), added,
    [long + 'amended', common, ...Array(61).fill(added), common, common, '-- ticket: DEM-444 contact beta@example.invalid'].join('\n'),
    common,
  ];
  const read = async (_, id) => sources[id], current = () => true;
  const first = await changePage(index, {}, read, current);
  assert.equal(first.hits.length, 60);
  assert.deepEqual(first.next, { cursor: 0, line: 62 });
  const last = await changePage(index, first.next, read, current);
  assert.deepEqual(last.hits.map(hit => [hit.id, hit.line, hit.origin]), [
    [2, 62, 'cust-difference'], [2, 63, 'cust-difference'], [2, 65, 'cust-difference'],
    [2, 66, 'cust-difference'], [3, 1, 'cust-file'],
  ]);
  const expected = [...first.hits, ...last.hits];
  assert.equal(expected[0].ticket, 'DEM-222');
  assert.doesNotMatch(JSON.stringify(expected), /example\.invalid|x{300}/);
  const matched = await changePage(index, { id: 2, author: 'CoreAuthor', query: 'dem-111', ticket: 'DEM-111' }, read, current);
  assert.deepEqual(matched.hits.map(hit => hit.line), [65]);
  const physical = await changePage(index, { layer: 'all', id: 2, ticket: 'DEM-111' }, read, current);
  assert.deepEqual(physical.hits.map(hit => hit.line), [2, 64, 65]);
  assert.deepEqual((await changePage(index, { id: 0 }, read, current)).hits.map(hit => hit.line), [1, 2, 3, 4]);
  const directory = await changeDirectoryPage(index, { layer: 'Cust' }, read, current);
  assert.equal(directory.comments, expected.length);
  assert.deepEqual(directory.authors.map(a => [a.author, a.count]), [['CoreAuthor', 3], ['CustAuthor', 61]]);
  assert.equal((await changeDirectoryPage(index, { layer: 'all' }, read, current)).comments, 72);
});

test('Cust coverage distinguishes unreadable, oversized and ambiguous comparison sources from unpaired files', async () => {
  const names = ['Unreadable', 'Large', 'Ambiguous', 'Ambiguous', 'Unreadable', 'Large', 'Ambiguous', 'New'];
  const files = names.map((name, id) => ({ name, id, layer: id < 4 ? 'Core' : 'Cust', component: 'BASE', kind: 'plsql', path: id + '.plsql' }));
  files[1].stamp = { size: 2097153 };
  const read = async (_, id) => {
    assert.ok(![1, 2, 3].includes(id));
    return id === 0 ? null : '-- ticket: DEM-555';
  };
  const index = { files }, current = () => true;
  for (const scan of [changePage, changeDirectoryPage, contributorPage]) {
    const page = await scan(index, { layer: 'Cust' }, read, current);
    assert.equal(page.comparisonUnavailable, 3);
    assert.equal(page.unavailable, 0);
    assert.equal(page.completedFiles, 4);
    assert.deepEqual(page.hits?.map(hit => hit.id) ?? page.tickets[0].files, [7]);
  }
  const file = await changePage(index, { id: 4 }, read, current);
  assert.deepEqual(file.hits, []);
  assert.equal(file.comparisonUnavailable, 1);
  let reads = 0;
  const canceled = await changePage(index, { id: 4 }, async () => { reads++; return '-- ticket: DEM-555'; }, () => reads < 2);
  assert.equal(canceled.completedFiles, 0);
  assert.deepEqual(canceled.hits, []);
});

test('the relative path resolves matching logical names in different Core subfolders', async () => {
  const paths = ['src/db/2520.upg', 'src/db/reports/2520.upg', 'src/db/2520-cust.upg'];
  const files = paths.map((path, id) => ({ id, layer: id === 2 ? 'Cust' : 'Core', component: 'SHIP', kind: 'upg', name: '2520', path }));
  const sources = ['/* ticket: QA-30 */ /* ticket: QA-31 */', '-- ticket: QA-32',
    '/* ticket: QA-31 */ /* ticket: QA-33 */\n-- ticket: QA-30\n-- ticket: QA-32'];
  const page = await changePage({ files }, { id: 2 }, async (_, id) => sources[id], () => true);
  assert.equal(page.comparisonUnavailable, 0);
  assert.deepEqual(page.hits.map(hit => [hit.line, hit.ticket]), [[1, 'QA-33'], [3, 'QA-32']]);
});

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'floorplan-changes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('release and file HTTP history agree on Cust defaults and report changed comparison files', async t => {
  const root = await fixture(t), core = path.join(root, 'core'), cust = path.join(root, 'cust');
  await Promise.all([mkdir(core), mkdir(cust)]);
  const inherited = '-- 250101 Standard QA-35';
  const coreFile = path.join(core, 'Widget.plsql');
  await writeFile(coreFile, inherited);
  await writeFile(path.join(cust, 'Widget-Cust.plsql'), inherited + '\n-- 250102 Custom QA-36');
  const app = createWorkbench([{ label: 'History', core, cust }]);
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  await app.refresh();
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const { generation } = await (await fetch(base + '/api/state')).json();
  const get = async (route, options = {}) => {
    const response = await fetch(base + '/api/' + route + '?' + new URLSearchParams({ release: 0, generation, ...options }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const dir = await get('change-directory');
  assert.equal(dir.comments, 1);
  assert.equal((await get('change-directory', { layer: 'Core' })).comments, 1);
  assert.equal((await get('change-directory', { layer: 'all' })).comments, 3);
  const id = dir.authors[0].files[0];
  assert.equal((await get('change-annotations', { ticket: 'QA-35' })).hits.length, 0);
  assert.equal((await get('change-annotations', { id })).hits[0].line, 2);
  assert.equal((await get('change-annotations', { id, layer: 'all' })).hits.length, 2);
  await writeFile(coreFile, '-- ticket: QA-37');
  assert.equal((await get('change-directory')).comparisonUnavailable, 1);
  const changed = await get('change-annotations', { id });
  assert.equal(changed.comparisonUnavailable, 1);
  assert.deepEqual(changed.hits, []);
});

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
  const alias = path.join(root, 'core-alias');
  await symlink(core, alias, 'junction');
  const { roots } = await localReleaseHistory({ roots: { Core: alias, Cust: cust } });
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
