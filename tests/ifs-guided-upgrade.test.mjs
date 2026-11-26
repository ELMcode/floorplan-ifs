import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkspaceSetup, workspaceInputs } from '../ifs/lib/workspace-setup.mjs';
import { withBaselineCust, upgradeStage } from '../ifs/lib/upgrade-inputs.mjs';

async function waitUntil(check) {
  const deadline = Date.now() + 10000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, 'workspace operation timed out');
    await delay(25);
  }
}

async function sources(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ifs-guided-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fields = {};
  for (const key of ['beforeCore', 'currentCust', 'targetCore', 'deliveredCust']) {
    fields[key] = path.join(dir, key);
    await mkdir(path.join(fields[key], 'purch'), { recursive: true });
  }
  for (const [key, type, layer] of [['beforeCore', 'NUMBER', 'Core'], ['targetCore', 'VARCHAR2', 'Core'],
    ['currentCust', 'NUMBER', 'Cust'], ['deliveredCust', 'VARCHAR2', 'Cust']]) {
    const name = 'Line' + (layer === 'Cust' ? '-Cust' : '') + '.plsql';
    await writeFile(path.join(fields[key], 'purch', name), ['layer ' + layer + ';', layer === 'Cust' ? '@Override' : '',
      'PROCEDURE Review (value_ IN ' + type + ') IS', 'BEGIN', ' NULL;', 'END Review;'].join('\n'));
  }
  return fields;
}

test('three roots predict a signature break before delivery; a separate adapted Cust can confirm it', async t => {
  const paths = await sources(t);
  for (const mode of ['prepare', 'verify']) {
    const { server } = createWorkspaceSetup({ discoverStudio: async () => ({}), discoverDesktopStudio: async () => null }, null);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const addr = 'http://127.0.0.1:' + server.address().port;
    const { token, canBrowse } = await fetch(addr + '/api/setup').then(r => r.json());
    assert.equal(canBrowse, false);
    const body = JSON.stringify({ ...paths, mode, deliveredCust: mode === 'prepare' ? undefined : paths.deliveredCust });
    const post = headers => fetch(addr + '/api/setup', { method: 'POST', headers, body });
    assert.equal((await post({})).status, 403);
    assert.equal((await post({ 'x-ifs-token': token, origin: 'https://external.invalid' })).status, 403);
    const accepted = await post({ 'x-ifs-token': token });
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json()).url, mode === 'prepare' ? '/?view=changes' : '/?view=replay');
    const state = async () => (await fetch(addr + '/api/state')).json();
    await waitUntil(async () => (await state()).comparison);
    const indexed = await state();
    const changes = await fetch(addr + '/api/changes?view=risks').then(r => r.json());
    const response = await fetch(addr + '/api/replay', { method: 'POST', headers: { 'x-ifs-token': indexed.token } });
    if (mode === 'prepare') {
      assert.equal(indexed.upgradeStage, 'preparation');
      assert.equal(indexed.replay, null);
      assert.equal(response.status, 409);
      assert.ok(changes.items.some(row => row.code === 'OVERRIDE_SIGNATURE_CHANGED'));
      const attach = (cust, generation = indexed.generation) => fetch(addr + '/api/delivered-cust?generation=' + generation,
        { method: 'POST', headers: { 'x-ifs-token': indexed.token }, body: JSON.stringify({ cust }) });
      assert.equal((await attach(paths.deliveredCust, 0)).status, 409);
      assert.equal((await attach(paths.currentCust)).status, 400);
      assert.equal((await attach(paths.deliveredCust)).status, 202);
      await waitUntil(async () => (await state()).comparison);
      const delivered = await state();
      assert.equal(delivered.upgradeStage, 'delivery');
      assert.notEqual(delivered.generation, indexed.generation);
      const result = await fetch(addr + '/api/changes?view=risks&generation=' + indexed.generation);
      assert.equal(result.status, 409);
    } else {
      assert.equal(indexed.upgradeStage, 'delivery');
      assert.equal(response.status, 202);
      await waitUntil(async () => (await state()).replay.ready);
      const replay = await fetch(addr + '/api/replay').then(r => r.json());
      assert.ok(replay.items.some(row => row.code === 'OVERRIDE_SIGNATURE_CHANGED' && row.status === 'addressed'));
    }
  }
});

test('setup validates task-specific roots; omitted target Cust or aliased Cust folders are preparation', async t => {
  const fields = await sources(t);
  await assert.rejects(workspaceInputs({ ...fields, mode: 'verify', deliveredCust: fields.currentCust }), /distinct delivered/);
  await assert.rejects(workspaceInputs({ ...fields, mode: 'prepare', targetCore: fields.beforeCore }), /distinct Core/);
  await assert.rejects(workspaceInputs({ ...fields, mode: 'prepare', currentCust: 'relative' }), /absolute/);
  assert.equal((await workspaceInputs({ mode: 'explore', currentCust: fields.currentCust }))[0].core, undefined);
  const input = [{ core: fields.beforeCore, cust: fields.currentCust }, { core: fields.targetCore }];
  const prepared = withBaselineCust(input);
  assert.equal(input[1].cust, undefined);
  assert.equal(upgradeStage(prepared), 'preparation');
  const aliases = [{ core: 'A', cust: 'B' }, { core: 'C', cust: 'D' }];
  assert.equal(upgradeStage(aliases, [{ roots: { Cust: fields.currentCust } }, { roots: { Cust: fields.currentCust } }]), 'preparation');
});

test('a cache overlapping the selected sources leaves the picker usable', async t => {
  const fields = await sources(t);
  const cacheDir = path.join(fields.currentCust, 'cache');
  const { server } = createWorkspaceSetup({ cacheDir }, null);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { token } = await fetch(origin + '/api/setup').then(r => r.json());
  const response = await fetch(origin + '/api/setup', { method: 'POST', headers: { 'x-ifs-token': token },
    body: JSON.stringify({ mode: 'prepare', ...fields }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /cache must be outside/);
  assert.equal((await fetch(origin + '/api/setup')).status, 200);
});
