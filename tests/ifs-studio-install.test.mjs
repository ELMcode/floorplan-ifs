import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installStudioBuild } from '../ifs/lib/studio-install.mjs';
import { generatorBuild } from '../ifs/lib/studio-engine.mjs';
import { readStudioOutput } from '../ifs/lib/studio-output.mjs';

const target = '25R2-GA', build = '25.2.0.100';
const offer = { target, build, download: 'https://ifsdevtools.blob.core.windows.net/ifs-dev-tools/IFSCodeGenerator/25R2-GA/ifs-dev-buildtasks.jar' };
const discovery = { inventory: { evidence: { targets: [target] }, offers: [offer], java: 'fixture', verifier: {} } };

function manifestFixture(version) {
  const entry = Buffer.from('META-INF/MANIFEST.MF');
  const body = Buffer.from('Manifest-Version: 1.0\r\nCodegen-Version: ' + version + '\r\n\r\n');
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50); header.writeUInt16LE(entry.length, 26);
  return Buffer.concat([header, entry, body]);
}

test('acquisition enforces the saved vendor URL, build, signature and target before publishing an entire cache entry', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-install-test-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const core = path.join(temp, 'core'), directory = path.join(temp, 'tools');
  await fs.mkdir(core);
  const input = { discovery, offer, roots: [core], signal: AbortSignal.timeout(30000) };
  let downloads = 0, checks = 0;
  const options = { directory, fetchDownload: async (url, settings) => {
    assert.equal(url, offer.download); assert.equal(settings.redirect, 'error'); assert.equal(settings.credentials, 'omit');
    assert.equal(settings.body, undefined); downloads++;
    return new Response(manifestFixture(build));
  }, probe: async (engine, settings) => {
    assert.equal(settings.identityOnly, true); assert.equal(engine.documents, undefined);
    assert.equal(engine.expectedTarget, target); assert.equal(await generatorBuild(engine.jar), build); checks++;
    return { target, verified: true };
  } };
  await assert.rejects(installStudioBuild({ ...input, offer: { ...offer, download: 'https://example.invalid' } }, options),
    { code: 'STUDIO_INSTALL_UNAVAILABLE' });
  await assert.rejects(installStudioBuild(input, { ...options, directory: path.join(core, 'tools') }), { code: 'CACHE_OVERLAP' });
  assert.equal(downloads, 0);
  await assert.rejects(installStudioBuild(input, { ...options, fetchDownload: async () => new Response(manifestFixture('wrong')) }),
    { code: 'STUDIO_INSTALL_BUILD' });
  for (const result of [{ target, verified: false }, { target: '23R2-GA', verified: true }]) {
    await assert.rejects(installStudioBuild(input, { ...options, probe: async () => result }));
    assert.deepEqual(await fs.readdir(directory), []);
  }
  await installStudioBuild(input, options);
  const [registered] = await fs.readdir(directory);
  assert.match(registered, /^build-[a-f\d]{32}$/);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, registered, 'metadata.json'))), { target, buildVersion: build });
  const before = downloads;
  await installStudioBuild(input, options);
  assert.equal(downloads, before);
  assert.equal(checks, 2);
});

test('shows transfer progress and keeps incomplete or rejected downloads out of the cache', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-transfer-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const updates = [];
  const input = { discovery, offer, roots: [], signal: AbortSignal.timeout(30000), onProgress: update => updates.push(update) };
  const bytes = manifestFixture(build);
  let verified = 0;
  const install = response => installStudioBuild(input, { directory, fetchDownload: async () => response,
    probe: async () => { verified++; return { verified: true, target }; } });
  await assert.rejects(install(new Response(null, { status: 404 })), { code: 'STUDIO_DOWNLOAD_HTTP', status: 404 });
  await assert.rejects(install(new Response(bytes, { headers: { 'content-length': String(bytes.length + 1) } })), { code: 'STUDIO_DOWNLOAD' });
  assert.deepEqual(await fs.readdir(directory), []);
  assert.equal(verified, 0);
  updates.length = 0;
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(bytes.subarray(0, 16)); controller.enqueue(bytes.subarray(16)); controller.close();
  } });
  await install(new Response(stream, { headers: { 'content-length': String(bytes.length) } }));
  assert.deepEqual(updates, [
    { phase: 'download', received: 0, total: bytes.length }, { phase: 'download', received: 16, total: bytes.length },
    { phase: 'download', received: bytes.length, total: bytes.length }, { phase: 'verify' },
  ]);
  assert.equal(verified, 1);
});

test('reads completed native English Studio output and links only the selected file', () => {
  const file = 'Example-Cust.plsql';
  const report = 'Validating ' + file + '\r\n' + file + ' has 1 error(s), 0 warning(s) and 0 info(s)\r\n' +
    ' ¤ [Priority 2] CompareWithNull\r\n\t {Line 5} Comparing with NULL is always false.\r\n' +
    'Validating Example-Cust.entity\r\nStatic Code Analysis Completed\r\n===========\r\n';
  const parsed = readStudioOutput(report, file);
  assert.deepEqual(parsed.counts, { errors: 1, warnings: 0, info: 0 });
  assert.deepEqual(parsed.diagnostics, [{ priority: 2, name: 'CompareWithNull', line: 5, message: 'Comparing with NULL is always false.' }]);
  assert.deepEqual(readStudioOutput(report, 'Example-Cust.entity'), { diagnostics: [] });
  assert.throws(() => readStudioOutput(report, 'Other.plsql'), /exactly one/);
  assert.throws(() => readStudioOutput('Validating ' + file + '\n' + report, file), /exactly one/);
  assert.throws(() => readStudioOutput(report.split('Static Code Analysis Completed')[0], file), /completed analysis/);
  assert.throws(() => readStudioOutput(report + report, file), /one completed/);
});
