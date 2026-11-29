import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { studioDiagnostics } from '../ifs/lib/studio.mjs';

const fakeServer = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const mode = process.argv[2];
let buffer = Buffer.alloc(0);
let root;
function send(message) {
  const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  const header = Buffer.from('Content-Length: ' + payload.length + '\r\n\r\n');
  process.stdout.write(header.subarray(0, 4));
  process.stdout.write(Buffer.concat([header.subarray(4), payload]));
}
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const split = buffer.indexOf('\r\n\r\n');
    if (split === -1) return;
    const length = Number(/Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, split))[1]);
    if (buffer.length < split + 4 + length) return;
    const request = JSON.parse(buffer.subarray(split + 4, split + 4 + length));
    buffer = buffer.subarray(split + 4 + length);
    const { id, method, params } = request;
    if (method === 'initialize') {
      root = fileURLToPath(params.rootUri);
      if (root !== process.cwd()) process.exit(19);
      send({ id, result: { capabilities: { textDocumentSync: 1 } } });
    } else if (method === 'getVersion') send({ id, result: '1.0' });
    else if (method === 'getTargetVersion') send({ id, result: mode === 'mismatch' ? '26R1-EA' : '25R2-GA' });
    else if (method === 'textDocument/didOpen') {
      if (mode === 'mismatch') process.exit(28);
      const { uri, text, languageId } = params.textDocument;
      if (fs.readFileSync(fileURLToPath(uri), 'utf8') !== text || languageId !== 'projection') process.exit(17);
      if (!fs.existsSync(path.join(root, 'syntest/deploy.ini'))) process.exit(18);
      if (mode === 'overflow') process.stdout.write('Content-Length: 999999999\r\n\r\n');
      else if (mode === 'native-error') process.stderr.write('\nWARNING: Notification threw an exception: private fixture\n');
      else if (mode !== 'silent') send({ method: 'textDocument/publishDiagnostics', params: {
        uri, diagnostics: [{ severity: 2, source: 'ifs', code: 'D1', range: {
          start: { line: 2, character: 3 }, end: { line: 2, character: 5 },
        }, message: 'Synthetic warning é for ' + uri }],
      } });
    } else if (method === 'shutdown') send({ id, result: null });
    else if (method === 'exit') process.exit(0);
    else if (!['initialized', 'textDocument/didClose'].includes(method)) process.exit(14);
  }
});`;

async function setup(t, mode = 'success') {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-studio-test-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tempRoot = path.join(root, 'scratch');
  const java = path.join(root, process.platform === 'win32' ? 'java.exe' : 'java');
  const jar = path.join(root, 'ifs-dev-buildtasks.jar');
  const stub = path.join(root, 'server.cjs');
  await Promise.all([fs.mkdir(tempRoot), fs.writeFile(java, ''), fs.writeFile(jar, ''), fs.writeFile(stub, fakeServer)]);
  const entry = 'syntest/model/syntest/Synthetic.projection';
  const args = { java, jar, entry, expectedTarget: '25R2-GA', documents: [
    { path: entry, text: 'projection Synthetic;\ncomponent SYNTEST;\nlayer Core;\n' },
    { path: 'syntest/deploy.ini', text: '[Connections]\n' },
  ] };
  const launches = [];
  const options = { tempRoot, timeoutMs: 4000, spawn(executable, values, settings) {
    launches.push({ executable, values, settings });
    return spawn(process.execPath, [stub, mode], settings);
  } };
  return { args, options, launches };
}

test('reads bounded vendor diagnostics over LSP and removes the isolated workspace', async (t) => {
  const { args, options, launches } = await setup(t);
  const data = await studioDiagnostics(args, options);
  assert.equal(data.target, '25R2-GA');
  assert.equal(data.version, '1.0');
  assert.equal(data.truncated, false);
  assert.deepEqual(data.diagnostics, [{ path: args.entry, severity: 'warning', line: 3, column: 4,
    source: 'ifs', code: 'D1', range: { start: { line: 2, character: 3 }, end: { line: 2, character: 5 } },
    message: 'Synthetic warning é for syntest/model/syntest/Synthetic.projection',
  }]);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].values.slice(-3), ['-jar', await fs.realpath(args.jar), '-lsp']);
  assert.equal(launches[0].settings.shell, false);
  assert.equal('ORACLE_HOME' in launches[0].settings.env, false);
  assert.deepEqual(await fs.readdir(options.tempRoot), []);
});

test('refuses path traversal, path aliases and an isolated root inside protected roots', async (t) => {
  const { args, options, launches } = await setup(t);
  for (const bad of ['../../outside.projection', 'C:/outside.projection', '/outside.projection', 'a/CON.projection']) {
    await assert.rejects(studioDiagnostics({ ...args, entry: bad }, options), { code: 'STUDIO_INPUT' });
  }
  const repeated = { path: args.entry.toUpperCase(), text: '' };
  await assert.rejects(studioDiagnostics({ ...args, documents: [...args.documents, repeated] }, options), { code: 'STUDIO_INPUT' });
  await assert.rejects(studioDiagnostics(args, { ...options, protectedRoots: [path.dirname(options.tempRoot)] }), { code: 'STUDIO_INPUT' });
  assert.equal(launches.length, 0);
  assert.deepEqual(await fs.readdir(options.tempRoot), []);
});

test('rejects a release mismatch before sending a document to the vendor process', async (t) => {
  const { args, options } = await setup(t, 'mismatch');
  await assert.rejects(studioDiagnostics(args, options), { code: 'STUDIO_TARGET' });
  assert.deepEqual(await fs.readdir(options.tempRoot), []);
});

test('classifies missing, unbounded and failed diagnostics without exposing vendor logs', async (t) => {
  for (const [mode, code] of [['overflow', 'STUDIO_PROTOCOL'], ['silent', 'STUDIO_TIMEOUT'], ['native-error', 'STUDIO_VALIDATION']]) {
    const { args, options } = await setup(t, mode);
    await assert.rejects(studioDiagnostics(args, { ...options, timeoutMs: mode === 'silent' ? 400 : 4000 }), (error) => {
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /private fixture|syntest/i);
      return true;
    });
    assert.deepEqual(await fs.readdir(options.tempRoot), []);
  }
});

test('cancels a diagnostic session and cleans scratch when its caller aborts', async (t) => {
  const { args, options } = await setup(t, 'silent');
  const controller = new AbortController();
  const pending = studioDiagnostics({ ...args, signal: controller.signal }, options);
  setTimeout(() => controller.abort(), 150);
  await assert.rejects(pending, { code: 'STUDIO_ABORTED' });
  assert.deepEqual(await fs.readdir(options.tempRoot), []);
});

test('checks the installed IFS signer before staging source or starting the language server', async (t) => {
  const { args, options, launches } = await setup(t);
  const verifierPath = path.join(path.dirname(args.jar), 'jar-signature-verifier.jar');
  await fs.writeFile(verifierPath, 'verification helper');
  const fingerprint = 'A'.repeat(64);
  const verifier = { jar: verifierPath, algorithm: 'SHA-256', fingerprints: [fingerprint] };
  let verified = 0;
  const verifyExec = (executable, values, settings, callback) => {
    assert.equal(path.basename(executable), path.basename(args.java));
    assert.deepEqual(values.slice(-2), [args.jar, 'SHA-256']);
    assert.equal(launches.length, 0);
    fs.access(path.join(settings.cwd, '..', 'workspace')).then(() => callback(Error('Sources were staged early')), error => {
      assert.equal(error.code, 'ENOENT');
      verified++;
      callback(null, JSON.stringify({ ok: true, signedEntryCount: 1, algorithm: 'SHA-256', fingerprints: [fingerprint] }));
    });
  };
  const result = await studioDiagnostics({ ...args, verifier }, { ...options, verifyExec });
  assert.equal(result.verified, true);
  assert.equal(verified, 1);
  assert.equal(launches.length, 1);
  await assert.rejects(studioDiagnostics({ ...args, verifier, fileIdentity: 'a previous build' }, { ...options, verifyExec }),
    { code: 'STUDIO_BUILD_CHANGED' });
  assert.equal(verified, 1);
  assert.equal(launches.length, 1);
});

test('rejects an engine that does not match the installed vendor signer fingerprint', async (t) => {
  const { args, options, launches } = await setup(t);
  const verifierPath = path.join(path.dirname(args.jar), 'jar-signature-verifier.jar');
  await fs.writeFile(verifierPath, 'verification helper');
  const verifier = { jar: verifierPath, algorithm: 'SHA-256', fingerprints: ['A'.repeat(64)] };
  const verifyExec = (_executable, _values, _settings, callback) => callback(null,
    JSON.stringify({ ok: true, signedEntryCount: 1, algorithm: 'SHA-256', fingerprints: ['B'.repeat(64)] }));
  await assert.rejects(studioDiagnostics({ ...args, verifier }, { ...options, verifyExec }), { code: 'STUDIO_SIGNATURE' });
  assert.equal(launches.length, 0);
  assert.deepEqual(await fs.readdir(options.tempRoot), []);
});
