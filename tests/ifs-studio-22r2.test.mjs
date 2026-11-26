import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';
import { discoverStudioEngine } from '../ifs/lib/studio-engine.mjs';
import { studioReviewSnapshot } from '../ifs/lib/studio-review.mjs';

test('opens the selected 22R2 Core or Cust project from Core metadata and preserves its companion model', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ifs-22r2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function write(relative, text) {
    const file = path.join(dir, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  await write('Core/fndbas/source/version.txt', '22.2.0\n');
  for (const layer of ['Core', 'Cust']) {
    const name = layer === 'Core' ? 'Audit' : 'Audit-Cust';
    await write(layer + '/syntest/source/syntest/database/' + name + '.plsql',
      'layer ' + layer + ';\nPROCEDURE Inspect IS\nBEGIN\n   NULL;\nEND Inspect;\n');
    await write(layer + '/syntest/model/syntest/' + name + '.entity',
      '<ENTITY><NAME>Audit</NAME><COMPONENT>SYNTEST</COMPONENT></ENTITY>');
    await write(layer + '/syntest/deploy.ini', '[Component]\nName=syntest\n');
  }
  // Avoid machine-wide Kit discovery and substitute only the native desktop boundary.
  const app = createWorkbench([{ label: '25R1', core: path.join(dir, 'Core'), cust: path.join(dir, 'Cust') }], {
    discoverStudio: release => discoverStudioEngine(release, { env: {}, home: dir, platform: 'linux',
      engineDirectory: path.join(dir, 'empty-cache') }),
    discoverDesktopStudio: () => ({ launcher: {}, name: 'Studio fixture', edition: 18 }),
    openStudioReview({ context, openProject }) {
      assert.equal(openProject, true);
      const snapshot = studioReviewSnapshot({ ...context, staged: true });
      return Object.fromEntries(snapshot.entries.map(entry => [entry.path, entry.bytes.toString()]));
    },
  });
  await app.refresh();
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const state = await fetch(origin + '/api/state').then(r => r.json());
  assert.equal(state.releases[0].studioReviewTarget, '22R2-GA');
  for (const layer of ['Core', 'Cust']) {
    const name = layer === 'Core' ? 'Audit' : 'Audit-Cust';
    const { items } = await fetch(origin + '/api/search?q=' + name + '.plsql&layer=' + layer).then(r => r.json());
    assert.equal(items.length, 1);
    const query = new URLSearchParams({ release: '0', id: items[0].id, generation: state.generation, offlineProject: '1' });
    const response = await fetch(origin + '/api/studio/open?' + query, {
      method: 'POST', headers: { 'x-ifs-token': state.token },
    });
    assert.equal(response.status, 200);
    const files = await response.json();
    const manifest = JSON.parse(files['floorplan-snapshot.json']);
    assert.equal(manifest.target, '22R2-GA');
    assert.equal(manifest.layer, layer);
    assert.equal(manifest.entry, 'workspace/syntest/source/syntest/database/' + name + '.plsql');
    assert.ok(files[manifest.entry].startsWith('layer ' + layer + ';'));
    assert.ok(files['workspace/syntest/model/syntest/' + name + '.entity']);
    assert.ok(files['workspace/syntest/deploy.ini']);
    assert.match(files['nbproject/project.properties'], /^applications.version=22R2-GA$/m);
    const type = layer === 'Core' ? 'basic' : 'custom';
    assert.ok(files['nbproject/project.xml'].includes('<type>ifs.dev.nb.project.' + type + '</type>'));
    if (layer === 'Cust') assert.ok(files['core/syntest/model/syntest/Audit.entity']);
  }
});
