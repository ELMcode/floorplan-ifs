import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [executable, target, port] = process.argv.slice(2);
if (!path.isAbsolute(executable) || !path.isAbsolute(target)) throw new Error('Provide the standalone executable and a new absolute test directory.');
await mkdir(target);
const core = path.join(target, 'Core files');
await mkdir(core);
const options = ['--core', core, '--cache-dir', path.join(target, 'index')];
const sample = 'layer Core;\nPROCEDURE Apply(value_ IN NUMBER) IS\nBEGIN\n  INSERT INTO posting_tab VALUES (value_);\nEND Apply;\n';
const file = path.join(core, 'Posting.plsql');
await writeFile(file, sample);
for (const [name, dependency] of [['First', 'Second'], ['Second', 'First']]) {
  await writeFile(path.join(core, name + '.fragment'), 'fragment ' + name + ';\ncomponent DEMO;\nlayer Core;\ninclude fragment ' + dependency + ';');
}
function run(args, expected = 0, text = false) {
  const child = spawnSync(executable, args, { cwd: target, encoding: 'utf8', timeout: 240000,
    env: { ...process.env, PATH: '', NODE_OPTIONS: '' }, windowsHide: true });
  assert.ifError(child.error);
  assert.equal(child.status, expected, args[0] + ': ' + child.stderr);
  return text ? child.stdout : JSON.parse(child.stdout);
}
assert.match(run(['--help'], 0, true), /floorplan-ifs-query.exe/);
const licenses = run(['--licenses'], 0, true);
assert.match(licenses, /MIT License/);
assert.match(licenses, /Node.js/);
const trace = run(['trace', '--source', file, '--line', '3']);
assert.ok(trace.rows.some(row => row.kind === 'write'));
const audit = run(['audit', '--core', core, '--strict'], 1);
assert.ok(audit.counts.error > 0);
// Cross the production parallel-parser threshold with public synthetic inputs.
for (let start = 0; start < 8189; start += 64) {
  const names = Array.from({length: Math.min(64, 8189 - start)}, (_, i) => 'Unit' + (i + start));
  await Promise.all(names.map(name => writeFile(path.join(core, name + '.fragment'),
    'fragment ' + name + ';\ncomponent DEMO;\nlayer Core;\n')));
}
const built = run(['init', ...options]);
assert.equal(built.releases[0].stats.files, 8192);
assert.ok(built.releases[0].stats.workers >= 1);
const lookup = run(['find', 'Posting', ...options]);
assert.ok(lookup.objects.items.some(item => item.name === 'Apply') || lookup.artifacts.items.some(item => item.name === 'Posting'));
const indexedTrace = run(['trace', 'Posting_API.Apply', ...options]);
assert.ok(indexedTrace.rows.some(row => row.kind === 'write'));
const status = run(['status', ...options]);
assert.equal(status.source.fresh, true);
if (port) assert.ok(run(['status', '--port', port]).releases.length);
assert.equal(await readFile(file, 'utf8'), sample);
assert.equal((await readdir(core)).length, 8192);
console.log(JSON.stringify({ files: built.releases[0].stats.files, workers: built.releases[0].stats.workers,
  auditErrors: audit.counts.error, traceRows: trace.rows.length, savedSnapshot: status.snapshot, onlineStatus: Boolean(port) }));
