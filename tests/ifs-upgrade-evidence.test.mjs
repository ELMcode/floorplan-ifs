import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWorkbench } from '../ifs/lib/server.mjs';
import { findReportedSources } from '../ifs/lib/evidence-source.mjs';
import { apiDiffFixture } from './fixtures/ifs-api-workbook.mjs';

test('source lookup keeps ambiguous paths and rejects conflicting directory evidence', () => {
  const files = ['abc/source/abc/Demo.rdf', 'abc/tests/Demo.rdf', 'xyz/tests/Demo.rdf'].map((path, id) => ({
    id, path, component: path.split('/')[0], layer: 'Cust', lines: 12
  }));
  const find = (name, component) => findReportedSources({ files }, name, component).map(file => file.id);
  assert.deepEqual(find('Demo.rdf', 'ABC'), [0, 1]);
  assert.deepEqual(find('source\\abc\\DEMO.rdf', ''), [0]);
  assert.deepEqual(find('other/Demo.rdf', ''), []);
  assert.deepEqual(find('../Demo.rdf', ''), []);
});

test('upgrade evidence uses the current local index and serves all browser modules offline', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ifs-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'demo'));
  await writeFile(path.join(dir, 'demo', 'Example-Cust.plsql'), 'layer Cust;\nPROCEDURE Check_ IS\nBEGIN\n NULL;\nEND;\n');
  const app = createWorkbench([{ label: 'Test release', cust: dir }], {
    discoverStudio: async () => ({}), discoverDesktopStudio: async () => null
  });
  await app.refresh();
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const state = await (await fetch(base + '/api/state')).json();
  const active = 'release=0&generation=' + state.generation;
  const get = async route => fetch(base + route);
  const post = (query, token, mime, body) => fetch(base + '/api/api-diff-report?' + query, {
    method: 'POST', headers: { 'x-ifs-token': token, 'content-type': mime }, body
  });
  for (const name of ['upgrade-evidence', 'upgrade-import', 'ifs-tools', 'config-reports']) {
    const res = await get('/' + name + '.mjs');
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.equal(res.status, 200);
  }
  const data = await (await get('/api/report-source?' + active + '&path=Example-Cust.plsql')).json();
  assert.equal(data.total, 1);
  assert.equal(data.items[0].path, 'demo/Example-Cust.plsql');
  assert.equal(data.items[0].riskCount, 0);
  const bytes = apiDiffFixture(), mime = 'application/octet-stream';
  assert.equal((await post(active, 'expired', mime, bytes)).status, 403);
  assert.equal((await post('release=0&generation=999', state.token, mime, bytes)).status, 409);
  assert.equal((await post(active, state.token, 'text/plain', bytes)).status, 415);
  assert.equal((await post(active, state.token, mime, Buffer.from('unknown'))).status, 400);
  const res = await post(active, state.token, mime, bytes);
  assert.equal(res.status, 200);
  assert.ok((await res.json()).summary.includedRows > 0);
});
