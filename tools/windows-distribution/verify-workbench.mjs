import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [install, artifact, work, cache] = process.argv.slice(2);
const fixture = path.join(work, 'installed-test-core');
await mkdir(fixture);
await writeFile(path.join(fixture, 'Posting.plsql'), 'layer Core;\nPROCEDURE Apply IS\nBEGIN\n RETURN;\nEND Apply;');
const child = spawn(path.join(install, 'runtime/node.exe'),
  [path.join(install, 'ifs/workbench.mjs'), '--setup-ui', '--cache-dir', cache],
  { cwd: work, env: { ...process.env, PATH: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let output = '';
child.stdout.on('data', chunk => { output += chunk; });
child.stderr.on('data', chunk => { output += chunk; });
try {
  for (let i = 0; !output.includes('http://127.0.0.1:') && child.exitCode === null && i < 150; i++) await delay(100);
  const base = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(base, output);
  const setup = await fetch(base + 'api/setup').then(response => response.json());
  assert.equal((await fetch(base + 'api/setup', { method: 'POST', headers: { 'x-ifs-token': setup.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'explore', targetCore: fixture, targetLabel: 'Public fixture' }) })).status, 201);
  let state;
  for (let i = 0; i < 150; i++) {
    state = await fetch(base + 'api/state').then(response => response.json());
    if (state.releases?.[0]?.stats?.files === 1) break;
    await delay(100);
  }
  assert.equal(state.releases[0].stats.files, 1);
  assert.equal((await fetch(base + 'floorplan/design.css')).status, 200);
  const graph = await fetch(base + 'map?release=0&generation=' + state.generation);
  assert.equal(graph.status, 200);
  assert.match(await graph.text(), /window\.FLOORPLAN/);
  const status = spawnSync(artifact, ['status', '--port', new URL(base).port], { encoding: 'utf8', env: { ...process.env, PATH: '' } });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).releases[0].stats.files, 1);
  console.log('Installed browser setup, indexing, graph assets and standalone loopback query passed.');
} finally {
  if (child.exitCode === null && child.kill()) await once(child, 'exit');
}
