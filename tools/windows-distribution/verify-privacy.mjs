import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [stage, runtime, extracted, metadata, markerFile] = process.argv.slice(2);
const source = path.join(stage, 'source');
const scripts = path.join(source, 'tools/windows-distribution');
const markers = [os.homedir(), stage, process.env.USERPROFILE, ...(markerFile ?
  (await readFile(markerFile, 'utf8')).split(/\r?\n/) : [])].map(marker => marker?.trim()).filter(Boolean);
const needles = [...new Set(markers.flatMap(marker => [marker, marker.replaceAll('\\', '/'), marker.replaceAll('/', '\\')]))]
  .map(marker => marker.toLowerCase());
function scan(bytes, label) {
  const narrow = bytes.toString('latin1').toLowerCase();
  const wide = bytes.toString('utf16le').toLowerCase();
  const odd = bytes.subarray(1).toString('utf16le').toLowerCase();
  assert.ok(!needles.some(needle => narrow.includes(needle) || wide.includes(needle) || odd.includes(needle)),
    label + ' contains a local marker.');
}
async function tree(root, relative = '') {
  const found = [];
  for (const item of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const key = path.posix.join(relative, item.name);
    if (item.isDirectory()) found.push(...await tree(root, key));
    else if (item.isFile()) found.push(key);
    else throw new Error('Unexpected file type: ' + key);
  }
  return found;
}
const expected = new Map([['LICENSE', path.join(source, 'LICENSE')],
  ['runtime/LICENSE', path.join(runtime, 'LICENSE')], ['runtime/node.exe', path.join(runtime, 'node.exe')]]);
for (const directory of ['ifs', 'skills/floorplan/assets', 'skills/floorplan/scripts/lib']) {
  for (const key of await tree(source, directory)) expected.set(key, path.join(source, key));
}
assert.deepEqual((await tree(extracted)).sort(), [...expected.keys()].sort());
for (const [key, input] of expected) {
  assert.doesNotMatch(key, /(^|\/)(\.git\/|ifs-workspace\.local\.json|IFS-(43|78|122)-|legacy-122-|vendor-122-copies)|\.local\.(csv|json)$|\.jar$/i);
  const data = await readFile(path.join(extracted, key));
  assert.ok(data.equals(await readFile(input)), 'Unexpected installer payload: ' + key);
  if (key !== 'runtime/node.exe') scan(data, key);
}
const tables = await readFile(metadata);
scan(tables, 'Windows Installer tables');
const names = await readdir(path.join(stage, 'artifacts'));
const msi = names.find(name => name.endsWith('.msi'));
assert.equal(names.length, 2);
scan(await readFile(path.join(stage, 'artifacts', msi)), 'MSI file');
const cli = await readFile(path.join(stage, 'artifacts/floorplan-ifs-query.exe'));
scan(cli, 'Standalone executable');

// Node 26's x64 SEA resource stores a ten-byte header, then length-prefixed
// UTF-8 strings and raw bytes. Inspect the actual binary, including every VFS key.
const header = Buffer.from([0x20, 0xda, 0x43, 0x01, 0x29, 0, 0, 0, 0, 1, 15, 0, 0, 0, 0, 0, 0, 0]);
const anchor = Buffer.concat([header, Buffer.from('query-entry.mjs')]);
const start = cli.indexOf(anchor);
assert.ok(start >= 0 && cli.indexOf(anchor, start + 1) === -1, 'Unexpected SEA resource format or embedded entry path.');
let offset = start + 10;
function size() {
  const value = Number(cli.readBigUInt64LE(offset));
  offset += 8;
  assert.ok(Number.isSafeInteger(value) && value <= cli.length);
  return value;
}
function chunk() {
  const length = size();
  const end = offset + length;
  assert.ok(end <= cli.length);
  const result = cli.subarray(offset, end);
  offset = end;
  return result;
}
assert.equal(chunk().toString(), 'query-entry.mjs');
assert.ok(chunk().equals(await readFile(path.join(scripts, 'query-entry.mjs'))));
const resources = new Map([...expected].filter(([key]) => key === 'LICENSE' || key === 'runtime/LICENSE' ||
  key === 'ifs/query.mjs' || (key.startsWith('ifs/lib/') && key.endsWith('.mjs'))));
resources.set('worker-entry.mjs', path.join(scripts, 'worker-entry.mjs'));
const count = size();
assert.equal(count, resources.size);
for (let i = 0; i < count; i++) {
  const key = chunk().toString();
  assert.ok(resources.has(key), 'Unexpected SEA asset name.');
  assert.ok(chunk().equals(await readFile(resources.get(key))), 'Unexpected SEA asset: ' + key);
  resources.delete(key);
}
console.log(JSON.stringify({ installerFiles: expected.size, seaAssets: count, entry: 'query-entry.mjs',
  licensesMatched: true, markerCount: needles.length, metadataAndBinaryScan: 'passed' }));
