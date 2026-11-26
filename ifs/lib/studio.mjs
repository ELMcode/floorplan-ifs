import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { generatorBuild } from './studio-engine.mjs';
import { studioPathParts } from './studio-sources.mjs';

const maxDocuments = 512;
const maxDocumentBytes = 2 * 1024 * 1024;
const maxWorkspaceBytes = 20 * 1024 * 1024;
const maxFrameBytes = 16 * 1024 * 1024;
const maxHeaderBytes = 4096;
const maxDiagnostics = 500;
const signatureFileLimit = 16000000;
const languages = new Set(`abnf analysisdatasource analysismodel annotations4 antlrtoken app bo client clnsource
  dbchange dbdictionary ddlsource dmlsource entity enumeration fragment genericmodel javatemplateexpression
  jsonschema lobbydatasource lobbyelement mkd offline offlineexpression outbound parquetdatasource plsql plsql4
  plsvc plsvt pltst pltst4 projection projectiontest scheduling sequence sequence4 sqldml sqldml4 sqldmltest
  sqlfunctions4 storage storage4 template utility views views4 xetrigger`.split(/\s+/));
const messages = {
  STUDIO_INPUT: 'The Developer Studio input or scratch location is invalid.',
  STUDIO_RUNTIME: 'The configured Developer Studio Java runtime or language server could not start.',
  STUDIO_SIGNATURE: 'The IFS engine signature did not match the installed vendor trust configuration.',
  STUDIO_BUILD_CHANGED: 'The selected IFS engine file changed. Refresh local engines and check the selected build.',
  STUDIO_TARGET: 'The Developer Studio language server did not report the required release.',
  STUDIO_PROTOCOL: 'The Developer Studio language server returned an invalid or oversized response.',
  STUDIO_TIMEOUT: 'The Developer Studio language server did not publish diagnostics before the time limit.',
  STUDIO_VALIDATION: 'The Developer Studio language server could not finish validating the file.',
  STUDIO_ABORTED: 'Developer Studio validation was cancelled.',
  STUDIO_CLEANUP: 'The isolated Developer Studio session could not be cleaned up.',
};

class StudioError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'StudioError';
    this.code = code;
  }
}

function checkAbort(signal) {
  if (signal?.aborted) throw new StudioError('STUDIO_ABORTED');
}

function sourceSet(documents, entry) {
  const entryParts = studioPathParts(entry);
  const languageId = entryParts && path.posix.extname(entry).slice(1).toLowerCase();
  if (!languages.has(languageId) || !Array.isArray(documents) || !documents.length || documents.length > maxDocuments) {
    throw new StudioError('STUDIO_INPUT');
  }
  const paths = new Set();
  const files = [];
  let total = 0;
  for (const document of documents) {
    const parts = studioPathParts(document?.path);
    if (!parts || typeof document.text !== 'string') throw new StudioError('STUDIO_INPUT');
    const key = document.path.toLowerCase();
    if (paths.has(key)) throw new StudioError('STUDIO_INPUT');
    const size = Buffer.byteLength(document.text);
    total += size;
    if (size > maxDocumentBytes || total > maxWorkspaceBytes) throw new StudioError('STUDIO_INPUT');
    paths.add(key);
    files.push({ path: document.path, parts, text: document.text });
  }
  const selected = files.find((file) => file.path === entry);
  if (!selected || files.some(({ parts }) => parts.slice(0, -1).some((_part, index) =>
    paths.has(parts.slice(0, index + 1).join('/').toLowerCase())))) throw new StudioError('STUDIO_INPUT');
  return { files, selected, languageId };
}

function contains(folder, location) {
  const relative = path.relative(folder, location);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function localAbsolute(location) {
  return typeof location === 'string' && path.isAbsolute(location) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(location));
}

async function runtimeFile(location, accept) {
  try {
    if (!localAbsolute(location) || !accept(path.basename(location))) throw Error();
    const real = await fs.realpath(location);
    if (!localAbsolute(real) || !(await fs.stat(real)).isFile() || !accept(path.basename(real))) throw Error();
    return real;
  } catch { throw new StudioError('STUDIO_RUNTIME'); }
}

async function scratchParent(root, protectedRoots) {
  try {
    if (!localAbsolute(root)) throw Error();
    const parent = await fs.realpath(root);
    const exclusions = await Promise.all(protectedRoots.map((location) => fs.realpath(location)));
    if (!localAbsolute(parent) || !(await fs.stat(parent)).isDirectory() || exclusions.some((location) => contains(location, parent))) throw Error();
    return parent;
  } catch { throw new StudioError('STUDIO_INPUT'); }
}

function scrub(value, replacements, limit) {
  let clean = typeof value === 'string' ? value : '';
  for (const [from, to] of replacements) clean = clean.replaceAll(from, to);
  return clean.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit);
}

function coordinate(value) {
  return Number.isInteger(value) && value >= 0 && value <= 10000000;
}

function formatDiagnostics(diagnostics, entry, replacements) {
  const findings = [];
  for (const item of diagnostics.slice(0, maxDiagnostics)) {
    const { start, end } = item?.range ?? {};
    if (!coordinate(start?.line) || !coordinate(start?.character) || !coordinate(end?.line) || !coordinate(end?.character) ||
      start.line > end.line || (start.line === end.line && start.character > end.character)) continue;
    const message = scrub(item.message, replacements, 1200);
    if (!message) continue;
    const severity = Number.isInteger(item.severity) ? ['unknown', 'error', 'warning', 'info', 'hint'][item.severity] ?? 'unknown' : 'unknown';
    const source = scrub(item.source, replacements, 80);
    const code = Number.isSafeInteger(item.code) ? item.code : scrub(item.code, replacements, 80);
    findings.push({ path: entry, line: start.line + 1, column: start.character + 1, severity,
      range: { start: { line: start.line, character: start.character }, end: { line: end.line, character: end.character } },
      message, ...(source && { source }), ...((code || code === 0) && { code }) });
  }
  return { diagnostics: findings, truncated: findings.length < diagnostics.length };
}

function childEnvironment(java, temporary) {
  return {
    ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
    ...(process.env.WINDIR && { WINDIR: process.env.WINDIR }),
    PATH: path.dirname(java), TEMP: temporary, TMP: temporary, TMPDIR: temporary,
  };
}

async function verifyJar({ java, jar, verifier, fileIdentity, profile, signal }, { verifyExec, timeoutMs }) {
  try {
    const helper = await runtimeFile(verifier.jar, (name) => name === 'jar-signature-verifier.jar');
    const trusted = new Set(verifier.fingerprints);
    if (verifier.algorithm !== 'SHA-256' || !trusted.size || [...trusted].some(value => !/^[A-F0-9]{64}$/.test(value))) throw Error();
    const identity = (stat) => [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
    const before = identity(await fs.stat(jar, { bigint: true }));
    if (fileIdentity && before !== fileIdentity) throw new StudioError('STUDIO_BUILD_CHANGED');
    const args = [`-Duser.home=${profile}`, `-Djava.io.tmpdir=${profile}`, `-Djdk.jar.maxSignatureFileSize=${signatureFileLimit}`,
      '-XX:-UsePerfData', '-cp', helper, 'com.ifs.devtools.verifier.JarSignatureVerifier', jar, verifier.algorithm];
    const stdout = await new Promise((resolve, reject) => {
      verifyExec(java, args, { cwd: profile, env: childEnvironment(java, profile), signal,
        encoding: 'utf8', timeout: Math.min(timeoutMs, 15000), maxBuffer: 16384, windowsHide: true,
      }, (error, output) => error ? reject(error) : resolve(output));
    });
    const result = JSON.parse(stdout);
    const reported = Array.isArray(result.fingerprints) ? result.fingerprints : [result.fingerprint];
    const fingerprints = reported.map(value => typeof value === 'string' ? value.replaceAll(':', '').toUpperCase() : '');
    if (result.ok !== true || result.algorithm !== verifier.algorithm || !Number.isSafeInteger(result.signedEntryCount) ||
        result.signedEntryCount <= 0 || !fingerprints.length || !fingerprints.every(value => trusted.has(value)) ||
        identity(await fs.stat(jar, { bigint: true })) !== before) throw Error();
  } catch (error) {
    checkAbort(signal);
    if (error instanceof StudioError && error.code === 'STUDIO_BUILD_CHANGED') throw error;
    throw new StudioError('STUDIO_SIGNATURE');
  }
}

function exchange({ java, jar, profile, workspace, selected, languageId, expectedTarget, signal }, { spawnProcess, timeoutMs }) {
  const file = selected && path.join(workspace, ...selected.parts);
  const uri = file && pathToFileURL(file).href;
  const rootUri = pathToFileURL(workspace).href;
  const isolated = path.dirname(workspace);
  const replacements = selected && [[uri, selected.path], [file, selected.path], [rootUri, '<workspace>'], [workspace, '<workspace>'],
    [pathToFileURL(isolated).href, '<scratch>'], [isolated, '<scratch>']];
  let child;
  try {
    child = spawnProcess(java, [`-Duser.home=${profile}`, `-Djava.io.tmpdir=${profile}`,
      `-Djdk.jar.maxSignatureFileSize=${signatureFileLimit}`, '-XX:-UsePerfData', '-jar', jar, '-lsp'], {
      cwd: workspace, env: childEnvironment(java, profile), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch { throw new StudioError('STUDIO_RUNTIME'); }

  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let previousErrorText = '';
    let state = 'initialize';
    let target;
    let version;
    let result;
    let failure;
    let shutdownTimer;
    const timer = setTimeout(() => fail('STUDIO_TIMEOUT'), timeoutMs);
    const abort = () => fail('STUDIO_ABORTED');
    function stop() {
      child.stdin.destroy();
      child.kill('SIGKILL');
    }
    function fail(code) {
      if (failure) return;
      failure = new StudioError(code);
      stop();
    }
    function send(payload) {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...payload }));
      if (body.length > maxFrameBytes) { fail('STUDIO_INPUT'); return; }
      child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
    }
    function shutdown() {
      state = 'shutdown';
      clearTimeout(timer);
      shutdownTimer = setTimeout(stop, 1500);
      if (selected) send({ method: 'textDocument/didClose', params: { textDocument: { uri } } });
      send({ id: 4, method: 'shutdown', params: null });
    }
    function openIfReady() {
      if (target === undefined || version === undefined) return;
      if (!selected) { result = { target, version }; shutdown(); return; }
      state = 'document';
      send({ method: 'textDocument/didOpen', params: { textDocument: {
        uri, languageId, version: 1, text: selected.text,
      } } });
    }
    function receive(packet) {
      if (!packet || packet.jsonrpc !== '2.0' || typeof packet !== 'object') { fail('STUDIO_PROTOCOL'); return; }
      if (state === 'initialize' && packet.id === 1) {
        if (!packet.result?.capabilities) { fail('STUDIO_PROTOCOL'); return; }
        state = 'version';
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'getTargetVersion', params: [] });
        send({ id: 3, method: 'getVersion', params: [] });
      } else if (state === 'version' && packet.id === 2) {
        if (typeof packet.result !== 'string' || packet.result.toUpperCase() !== expectedTarget) { fail('STUDIO_TARGET'); return; }
        target = expectedTarget;
        openIfReady();
      } else if (state === 'version' && packet.id === 3) {
        version = typeof packet.result === 'string' && /^[\w .+-]{1,64}$/.test(packet.result) ? packet.result : null;
        openIfReady();
      } else if (state === 'document' && packet.method === 'textDocument/publishDiagnostics' && packet.params?.uri === uri) {
        if (!Array.isArray(packet.params.diagnostics)) { fail('STUDIO_PROTOCOL'); return; }
        result = { target, version, ...formatDiagnostics(packet.params.diagnostics, selected.path, replacements) };
        shutdown();
      } else if (state === 'shutdown' && packet.id === 4) {
        send({ method: 'exit' });
        child.stdin.end();
      } else if (packet.method && Object.hasOwn(packet, 'id')) {
        send({ id: packet.id, error: { code: -32601, message: 'Unsupported request' } });
      }
    }
    child.stdout.on('data', (chunk) => {
      if (failure) return;
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const endHeader = buffer.indexOf('\r\n\r\n');
        if (endHeader < 0) {
          if (buffer.length > maxHeaderBytes) fail('STUDIO_PROTOCOL');
          return;
        }
        const headers = buffer.subarray(0, endHeader).toString('ascii');
        const lengths = [...headers.matchAll(/^Content-Length:\s*(\d+)\s*$/gim)];
        const length = Number(lengths[0]?.[1]);
        if (endHeader > maxHeaderBytes || lengths.length !== 1 || !length || length > maxFrameBytes) { fail('STUDIO_PROTOCOL'); return; }
        const end = endHeader + 4 + length;
        if (buffer.length < end) return;
        let packet;
        try { packet = JSON.parse(buffer.toString('utf8', endHeader + 4, end)); }
        catch { fail('STUDIO_PROTOCOL'); return; }
        buffer = buffer.subarray(end);
        receive(packet);
        if (failure || !buffer.length) return;
      }
    });
    child.stderr.on('data', (chunk) => {
      if (state !== 'document' || failure) return;
      // The vendor can include the input document in stderr. Keep only a transient suffix for its failure marker.
      const text = previousErrorText + chunk.toString('utf8');
      if (/(?:^|\r?\n)WARNING: Notification threw an exception:/.test(text)) fail('STUDIO_VALIDATION');
      previousErrorText = text.slice(-80);
    });
    child.stdin.on('error', () => { if (!result) fail('STUDIO_RUNTIME'); });
    child.on('error', () => fail('STUDIO_RUNTIME'));
    child.once('close', () => {
      clearTimeout(timer);
      clearTimeout(shutdownTimer);
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (result) resolve(result);
      else reject(new StudioError(state === 'document' ? 'STUDIO_VALIDATION' : 'STUDIO_RUNTIME'));
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    else send({ id: 1, method: 'initialize', params: { processId: process.pid, rootPath: workspace, rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'validation' }], capabilities: { textDocument: { publishDiagnostics: {} } },
    } });
  });
}

/** Ask the configured IFS language server to validate a single source file in an isolated local snapshot. */
export async function studioDiagnostics({ java, jar, verifier, fileIdentity, expectedBuild, documents, entry, expectedTarget, signal }, {
  tempRoot = os.tmpdir(), protectedRoots = [], timeoutMs = 25000, spawn: spawnProcess = spawn, verifyExec = execFile, identityOnly = false,
} = {}) {
  checkAbort(signal);
  const { files, selected, languageId } = identityOnly ? { files: [] } : sourceSet(documents, entry);
  if (identityOnly && !verifier) throw new StudioError('STUDIO_SIGNATURE');
  if (typeof expectedTarget !== 'string' || !/^[A-Z0-9.-]{1,32}$/i.test(expectedTarget) ||
    !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new StudioError('STUDIO_INPUT');
  const [javaFile, jarFile, parent] = await Promise.all([
    runtimeFile(java, (name) => /^java(?:\.exe)?$/i.test(name)), runtimeFile(jar, (name) => /\.jar$/i.test(name)),
    scratchParent(tempRoot, protectedRoots),
  ]);
  checkAbort(signal);
  let isolated;
  try {
    isolated = await fs.mkdtemp(path.join(parent, 'floorplan-ifs-studio-'));
    const profile = path.join(isolated, 'profile');
    const workspace = path.join(isolated, 'workspace');
    await fs.mkdir(profile, { mode: 0o700 });
    if (verifier) await verifyJar({ java: javaFile, jar: jarFile, verifier, fileIdentity, profile, signal }, { verifyExec, timeoutMs });
    if (expectedBuild && await generatorBuild(jarFile) !== expectedBuild) throw new StudioError('STUDIO_BUILD_CHANGED');
    if (identityOnly) await fs.mkdir(workspace, { mode: 0o700 });
    for (const file of files) {
      checkAbort(signal);
      const destination = path.join(workspace, ...file.parts);
      await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await fs.writeFile(destination, file.text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    }
    checkAbort(signal);
    const result = await exchange({ java: javaFile, jar: jarFile, profile, workspace, selected, languageId,
      expectedTarget: expectedTarget.toUpperCase(), signal }, { spawnProcess, timeoutMs });
    return { ...result, ...(verifier && { verified: true }) };
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError('STUDIO_INPUT');
  } finally {
    if (isolated) {
      try { await fs.rm(isolated, { recursive: true, force: true, maxRetries: 3 }); }
      catch { throw new StudioError('STUDIO_CLEANUP'); }
    }
  }
}
