import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { indexRelease } from '../ifs/lib/index.mjs';
import { migrationReplay } from '../ifs/lib/migration.mjs';
import { classifyReplayEdits } from '../ifs/lib/replay-evidence.mjs';

async function input(t, files) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-replay-evidence-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  if (Object.keys(files).length) await fs.mkdir(path.join(folder, 'demo'));
  for (const [name, source] of Object.entries(files)) await fs.writeFile(path.join(folder, 'demo', name), source);
  return folder;
}

test('replay marks only pinned lexical equivalents and inert storage placeholders', async t => {
  const oldCore = await input(t, {});
  const newCore = await input(t, {});
  const oldCust = await input(t, {
    'Trivial-Cust.storage': '-- history\n\nlayer Cust;\n',
    'Useful-Cust.storage': 'layer Cust;\nINDEX active_idx ON demo_tab (id);\n',
    'Example-Cust.entity': '<ENTITY><NAME>Example</NAME><COMPONENT>DEMO</COMPONENT><LAYER>Cust</LAYER><COMMENT_TEXT>  textA  </COMMENT_TEXT></ENTITY>',
    'Comments.ins': 'SET DEFINE OFF\n-- Old history\nDECLARE\n  text_ VARCHAR2(10) := q\'[a  b]\';\nBEGIN\n  NULL;\nEND;\n/',
    'Literal.ins': 'DECLARE\n  text_ VARCHAR2(10) := q\'[a  b]\';\nBEGIN\n  NULL;\nEND;\n/',
    'Directive.ins': 'SET DEFINE OFF\nSELECT a FROM demo_tab;\n',
    'Hint.ins': 'SELECT --+ INDEX (demo_tab a_idx)\n a FROM demo_tab;\n',
    'Include.ins': '@a_script.sql\n',
  });
  const newCust = await input(t, {
    'Example-Cust.entity': '<ENTITY><NAME>Example</NAME><COMPONENT>DEMO</COMPONENT><LAYER>Cust</LAYER><COMMENT_TEXT>textB</COMMENT_TEXT></ENTITY>',
    'Comments.ins': '-- New header\nSET DEFINE OFF\nDECLARE\n  text_  VARCHAR2(10) := q\'[a  b]\';\nBEGIN\n  NULL;\nEND;\n/',
    'Literal.ins': 'DECLARE\n  text_ VARCHAR2(10) := q\'[a b]\';\nBEGIN\n  NULL;\nEND;\n/',
    'Directive.ins': 'SET DEFINE ON\nSELECT a FROM demo_tab;\n',
    'Hint.ins': 'SELECT --+ INDEX (demo_tab b_idx)\n a FROM demo_tab;\n',
    'Include.ins': '@b_script.sql\n',
  });
  const config = [{ label: '23.2.7', core: oldCore, cust: oldCust }, { label: '25.2.6', core: newCore, cust: newCust }];
  const [before, after] = await Promise.all(config.map(release => indexRelease(release)));
  const replay = await migrationReplay(config, before, after);
  const edits = new Map(replay.edits.map(edit => [edit.name, edit]));
  assert.equal(edits.get('Trivial').state, 'empty-layer-placeholder');
  assert.equal(edits.get('Trivial').sourceLine, 3);
  assert.equal(edits.get('Example').state, 'comment-or-format-only');
  assert.equal(edits.get('Comments').state, 'comment-or-format-only');
  for (const name of ['Useful', 'Literal', 'Directive', 'Hint', 'Include']) assert.equal(edits.get(name).state, 'no-observed-link');
  assert.deepEqual(replay.editCounts, { 'comment-or-format-only': 2, 'no-observed-link': 5, 'empty-layer-placeholder': 1 });
  assert.equal(replay.changedCustWithAlarm, 0);
  assert.equal(replay.rows.length, 0);
});

function relatedFixture() {
  const files = ['utility', 'plsql', 'plsvc', 'projection', 'client', 'projection', 'client']
    .map((kind, id) => ({ id, kind, path: 'demo/' + id + '.' + kind, name: id < 2 ? 'Feature' : 'UserFlow', component: 'DEMO',
      layer: id < 5 ? 'Cust' : 'Core' }));
  const link = (source, target, kind) => ({ source, target, kind });
  const out = [[link(0, 1, 'implementation')], [], [], [link(3, 2, 'action-implementation'), link(3, 5, 'layers')],
    [link(4, 3, 'projection'), link(4, 6, 'layers')], [], []];
  const incoming = files.map(file => out.flat().filter(edge => edge.target === file.id));
  const rows = [
    { oldCust: 1, oldCustLine: 9, code: 'OVERRIDE_BASE_MISSING' },
    { oldCust: 4, oldCustLine: 20, code: 'DEPENDENCY_LOST' },
  ];
  const edits = files.slice(0, 5).map(file => ({ before: file.id, after: null, status: 'removed',
    state: rows.some(row => row.oldCust === file.id) ? 'forecast-alert' : 'no-observed-link' }));
  return { before: { files, out, incoming }, replay: { edits, rows, changedCustWithAlarm: 2 } };
}

test('links uniquely retired model companions to their own existing forecast without increasing the forecast count', async () => {
  const { before, replay } = relatedFixture();
  await classifyReplayEdits(before, { files: [] }, replay);
  assert.equal(replay.edits[0].state, 'companion-forecast');
  assert.deepEqual(replay.edits[0].companion, { id: 1, path: 'demo/1.plsql', kind: 'plsql', line: 9, code: 'OVERRIDE_BASE_MISSING' });
  assert.equal(replay.edits[2].state, 'companion-forecast');
  assert.deepEqual(replay.edits[2].companion, { id: 4, path: 'demo/4.client', kind: 'client', line: 20, code: 'DEPENDENCY_LOST' });
  assert.equal(replay.edits[3].state, 'no-observed-link');
  assert.equal(replay.rows.length, 2);
  assert.equal(replay.changedCustWithAlarm, 2);
});

test('companion evidence excludes unretired implementations and retained Core owner units', async () => {
  const { before, replay } = relatedFixture();
  replay.edits[1].status = 'modified';
  await classifyReplayEdits(before, { files: [before.files[5]] }, replay);
  assert.equal(replay.edits[0].state, 'no-observed-link');
  assert.equal(replay.edits[2].state, 'no-observed-link');
});
