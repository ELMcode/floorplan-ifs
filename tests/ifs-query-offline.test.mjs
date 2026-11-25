import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const entry = fileURLToPath(new URL('../ifs/query.mjs', import.meta.url));
const workbench = fileURLToPath(new URL('../ifs/workbench.mjs', import.meta.url));
const exec = promisify(execFile);

async function run(...args) {
  const { stdout } = await exec(process.execPath, [entry, ...args]);
  return JSON.parse(stdout);
}

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ifs-offline-query-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const core = path.join(root, 'core'), cache = path.join(root, 'local-index');
  await mkdir(core);
  const source = path.join(core, 'Part.plsql');
  await writeFile(source, [
    'layer Core;',
    'PROCEDURE Read_Part__ IS',
    'BEGIN',
    '  Status_API.Refresh();',
    'END Read_Part__;',
  ].join('\n'));
  await writeFile(path.join(core, 'Status.plsql'), [
    'layer Core;', 'PROCEDURE Refresh IS', 'BEGIN', '  NULL;', 'END Refresh;',
  ].join('\n'));
  return { core, cache, source };
}

test('initializes a saved index and queries it without an app, with independently reported freshness', async t => {
  const { core, cache, source } = await fixture(t);
  const flags = ['--core', core, '--cache-dir', cache];
  const initialized = await run('init', ...flags);
  assert.equal(initialized.snapshot, 'saved');
  assert.ok((await readdir(cache)).some(file => file.endsWith('.index.gz')));
  const result = await run('find', 'Part.Read_Part__', ...flags);
  assert.equal(result.objects.items[0].name, 'Read_Part__');
  const trace = await run('trace', 'Part.Read_Part__', ...flags);
  assert.equal(trace.rows.find(row => row.kind === 'call').targets[0].name, 'Refresh');
  const links = await run('callees', 'Part.Read_Part__', ...flags);
  assert.ok(links.nodes.some(item => item.name === 'Refresh'));
  const status = await run('status', ...flags);
  assert.equal(status.source.fresh, true);

  await writeFile(source, 'layer Core;\nPROCEDURE Added IS BEGIN NULL; END Added;\n');
  const stale = await run('status', ...flags);
  assert.equal(stale.source.fresh, false);
  assert.equal(stale.source.changed, 1);
  await assert.rejects(run('trace', 'Part.Read_Part__', ...flags), /indexed source changed/i);
});

test('runs a strict audit offline and fails for matching error-level diagnostics', async t => {
  const { core } = await fixture(t);
  await writeFile(path.join(core, 'Loop.fragment'), [
    'fragment Loop;', 'component CORE;', 'layer Core;', 'include fragment Loop;',
  ].join('\n'));
  const ordinary = await run('audit', '--core', core);
  assert.equal(ordinary.counts.error, 1);
  await assert.rejects(run('audit', '--core', core, '--strict', '--limit', '1'), failure => {
    assert.equal(failure.code, 1);
    const result = JSON.parse(failure.stdout);
    assert.equal(result.counts.error, 1);
    assert.equal(result.findings.items[0].code, 'INCLUDE_CYCLE');
    return true;
  });
  const filtered = await run('audit', '--core', core, '--strict', '--file', 'Part.plsql');
  assert.equal(filtered.counts.error, 0);
});

test('strict two-release audit distinguishes a Cust routine retaining the previous Core signature', async t => {
  const { core } = await fixture(t);
  const previous = path.join(path.dirname(core), 'previous'), cust = path.join(path.dirname(core), 'cust');
  await mkdir(previous);
  await mkdir(cust);
  const routine = (type, layer, annotation = '') => `layer ${layer};\n${annotation}\n` +
    `PROCEDURE Post(id_ IN ${type}) IS\nBEGIN NULL; END Post;\n`;
  await Promise.all([
    writeFile(path.join(previous, 'Order.plsql'), routine('NUMBER', 'Core')),
    writeFile(path.join(core, 'Order.plsql'), routine('VARCHAR2', 'Core')),
    writeFile(path.join(cust, 'Order-Cust.plsql'), routine('NUMBER', 'Cust', '@Override')),
  ]);
  const flags = ['--core', core, '--previous-core', previous, '--cust', cust, '--rule', 'OVERRIDE_SIGNATURE_CHANGED'];
  await assert.rejects(run('audit', ...flags, '--strict'), failure => {
    assert.equal(failure.code, 1);
    const result = JSON.parse(failure.stdout);
    assert.equal(result.counts.error, 0);
    assert.equal(result.upgrade.counts.error, 1);
    assert.equal(result.upgrade.items[0].path, 'Order-Cust.plsql');
    assert.equal(result.upgrade.items[0].beforePath, 'Order.plsql');
    assert.equal(result.upgrade.items[0].afterLine, 3);
    return true;
  });
  await writeFile(path.join(cust, 'Order-Cust.plsql'), routine('DATE', 'Cust', '@Override'));
  const ambiguous = await run('audit', ...flags, '--strict');
  assert.equal(ambiguous.upgrade.counts.warning, 1);
  await writeFile(path.join(cust, 'Order-Cust.plsql'), routine('VARCHAR2', 'Cust', '@Override'));
  const adjusted = await run('audit', ...flags, '--strict');
  assert.equal(adjusted.upgrade.total, 0);
});

test('traces an explicit source file and rejects cache initialization in an input tree', async t => {
  const { core, source } = await fixture(t);
  const trace = await run('trace', '--source', source, '--line', '2');
  assert.equal(trace.routine.name, 'Read_Part__');
  assert.ok(trace.rows.some(row => row.kind === 'call' && row.method === 'Refresh'));
  await assert.rejects(run('init', '--core', core, '--cache-dir', path.join(core, 'generated-cache')), /outside the IFS input trees/);
  assert.equal((await readdir(core)).includes('generated-cache'), false);
});

test('Cust-only flags and relative configuration share the saved Cust graph with the workbench launcher', async t => {
  const { core, cache } = await fixture(t);
  const root = path.dirname(core), cust = path.join(root, 'cust');
  const config = path.join(root, 'workspace.json');
  await mkdir(cust);
  await Promise.all([
    writeFile(path.join(cust, 'Extra-Cust.plsql'), 'layer Cust;\nPROCEDURE Run IS BEGIN NULL; END Run;\n'),
    writeFile(config, JSON.stringify({ releases: [{ label: 'Cust workspace', cust: 'cust' }] })),
  ]);
  const flags = ['--cust', cust, '--cache-dir', cache];
  const initialized = await run('init', ...flags);
  assert.deepEqual(initialized.releases[0].layers, ['Cust']);
  const found = await run('find', 'Extra.Run', '--config', config, '--cache-dir', cache);
  assert.equal(found.objects.items[0].layer, 'Cust');
  assert.equal((await run('status', ...flags)).source.fresh, true);
  assert.equal((await run('find', 'Extra.Run', ...flags, '--layer', 'Core')).objects.total, 0);
  await assert.rejects(run('init', '--cust', cust, '--cache-dir', path.join(cust, 'cache')), /outside the IFS input trees/);
  const baseline = await run('init', '--core', cust, '--cache-dir', cache);
  assert.deepEqual(baseline.releases[0].layers, ['Core']);
  assert.equal((await readdir(cache)).filter(file => file.endsWith('.index.gz')).length, 2);
  const role = await run('findings', '--core', cust, '--cache-dir', cache, '--layer', 'Core', '--rule', 'LAYER_MISMATCH');
  assert.equal(role.total, 1);
  assert.equal(role.items[0].layer, 'Core');

  const child = spawn(process.execPath, [workbench, ...flags], { windowsHide: true });
  t.after(() => child.kill());
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The workbench did not start.')), 10000);
    let output = '';
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('exit', code => { clearTimeout(timeout); reject(new Error('Workbench exited with ' + code)); });
    child.stdout.on('data', chunk => {
      output += chunk;
      const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(output)?.[0];
      if (url) { clearTimeout(timeout); resolve(url); }
    });
  });
  const response = await fetch(new URL('/api/state', origin));
  assert.equal(response.status, 200);
  let state = await response.json();
  for (let attempt = 0; attempt < 60 && state.snapshot !== 'current' && !state.error; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    state = await (await fetch(new URL('/api/state', origin))).json();
  }
  assert.equal(state.error, null);
  assert.equal(state.snapshot, 'current');
  assert.deepEqual(state.releases[0].layers, ['Cust']);
  assert.equal(state.replay, null);
  const query = await run('find', 'Extra.Run', '--port', new URL(origin).port);
  assert.equal(query.objects.items[0].layer, 'Cust');
});

test('two Cust-only releases can compare files without reporting an upgrade against missing Core', async t => {
  const { core } = await fixture(t);
  const root = path.dirname(core), initial = path.join(root, 'initial'), delivered = path.join(root, 'delivered');
  const config = path.join(root, 'workspace.json');
  await Promise.all([mkdir(initial), mkdir(delivered)]);
  await Promise.all([
    writeFile(path.join(initial, 'Widget-Cust.plsql'), 'layer Cust;\nPROCEDURE Run IS BEGIN NULL; END Run;\n'),
    writeFile(path.join(delivered, 'Widget-Cust.plsql'), 'layer Cust;\nPROCEDURE Run IS BEGIN Process__(); END Run;\n'),
    writeFile(config, JSON.stringify({ releases: [{ label: 'Before', cust: 'initial' }, { label: 'After', cust: 'delivered' }] })),
  ]);
  const flags = ['--config', config];
  const changes = await run('changes', ...flags, '--rule', 'files');
  assert.equal(changes.total, 1);
  assert.equal(changes.items[0].layer, 'Cust');
  assert.equal(changes.items[0].status, 'modified');
  const audit = await run('audit', ...flags);
  assert.equal(audit.upgrade, undefined);
  await assert.rejects(run('replay', ...flags), /Replay needs Core and Cust/);
});
