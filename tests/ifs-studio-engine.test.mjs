import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadReleases } from '../ifs/lib/config.mjs';
import { discoverStudioDesktop, discoverStudioEngine, selectStudioEngine, studioTarget } from '../ifs/lib/studio-engine.mjs';

async function installation(t, version = '17.0.8') {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-studio-installation-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const appData = path.join(home, 'AppData');
  const programFiles = path.join(home, 'Programs');
  const options = { home, env: { APPDATA: appData, ProgramFiles: programFiles }, platform: 'win32' };
  const storage = path.join(appData, 'Code', 'User', 'globalStorage', 'ifs.ifsclouddevelopmentkit');
  const resources = path.join(home, '.vscode', 'extensions', 'ifs.ifsclouddevelopmentkit-0.0.11', 'resources');
  const jdk = path.join(programFiles, 'IFS', 'DeveloperStudio18', 'extra', 'jdk-' + version, 'bin');
  const java = path.join(jdk, 'java.exe');
  const jar = path.join(storage, '25R2-GA', 'ifs-dev-buildtasks.jar');
  const verifier = path.join(resources, 'jar-signature-verifier.jar');
  const fingerprint = 'b'.repeat(64);
  const files = [[java, 'fake Java'], [path.join(jdk, '..', 'release'), `JAVA_VERSION="${version}"\n`],
    [jar, 'fake vendor engine'], [verifier, 'fake verifier'],
    [path.join(resources, 'trusted-fingerprint.json'), JSON.stringify({ algorithm: 'SHA-256', fingerprints: [fingerprint] })],
    [path.join(storage, 'versions-cache.json'), JSON.stringify({ manifestVersion: 1, versions: [
      { version: '25R2-GA', url: 'https://example.invalid/secret' }, { version: '26R1-EA' },
    ] })],
  ];
  for (const [file, text] of files) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }
  return { java, jar, verifier, options, storage, fingerprint };
}

test('infers only unambiguous IFS release targets and honors explicit support updates', () => {
  assert.equal(studioTarget({ label: '25.2.6' }), '25R2-GA');
  assert.equal(studioTarget({ label: '23R2' }), '23R2-GA');
  assert.equal(studioTarget({ label: '25R2-SU7' }), '25R2-SU7');
  assert.equal(studioTarget({ label: 'Target', core: path.join('core', '23_2_7', 'checkout') }), '23R2-GA');
  assert.equal(studioTarget({ label: 'Revision 23.2.7' }), undefined);
  assert.equal(studioTarget({ label: 'Named release', studio: { expectedTarget: '26R1-EA' } }), '26R1-EA');
});

test('finds the exact managed engine, installed Java and IFS verifier without exposing paths in status', async (t) => {
  const runtime = await installation(t);
  const found = await discoverStudioEngine({ label: '25.2.6' }, runtime.options);
  assert.deepEqual(found.status, { status: 'ready', target: '25R2-GA', source: 'development-kit', catalog: 'listed' });
  assert.equal(found.engine.java, await fs.realpath(runtime.java));
  assert.equal(found.engine.jar, await fs.realpath(runtime.jar));
  assert.deepEqual(found.engine.verifier, { jar: await fs.realpath(runtime.verifier), algorithm: 'SHA-256', fingerprints: [runtime.fingerprint.toUpperCase()] });
  assert.doesNotMatch(JSON.stringify(found.status), /secret|AppData|Programs/);
});

test('uses Java 11 for engine discovery and excludes earlier runtimes', async (t) => {
  const supported = await installation(t, '11.0.32');
  const unsupported = await installation(t, '1.8.0_511');
  const release = { label: '25.2.6' };
  const modern = await discoverStudioEngine(release, supported.options);
  assert.equal(modern.engine?.java, await fs.realpath(supported.java));
  assert.equal((await discoverStudioEngine(release, unsupported.options)).status.status, 'missing-java');
});

test('a numeric IFS release defaults to GA and only accepts its own explicit service update', async (t) => {
  const { options } = await installation(t);
  const file = path.join(options.home, 'releases.json');
  const write = target => fs.writeFile(file, JSON.stringify({ releases: [{ label: '25.2.7', core: 'checkout',
    studio: target && { target },
  }] }));
  await write(undefined);
  assert.equal(studioTarget((await loadReleases(file))[0]), '25R2-GA');
  await write('25R2-SU7');
  assert.equal((await loadReleases(file))[0].studio.expectedTarget, '25R2-SU7');
  for (const target of ['25R2-SU6', '23R2-SU7', '25R2-EA']) {
    await write(target);
    await assert.rejects(loadReleases(file), /target matching the release/);
  }
});

test('distinguishes an unlisted target, an installable target and a missing verifier without substitution', async (t) => {
  const runtime = await installation(t);
  const older = await discoverStudioEngine({ label: '23.2.7' }, runtime.options);
  const available = await discoverStudioEngine({ label: '26R1-EA' }, runtime.options);
  assert.deepEqual(older.status, { status: 'missing-engine', target: '23R2-GA', source: 'development-kit', catalog: 'not-listed' });
  assert.deepEqual(available.status, { status: 'missing-engine', target: '26R1-EA', source: 'development-kit', catalog: 'listed' });
  assert.equal(older.engine, undefined);
  assert.equal(available.engine, undefined);
  await fs.rm(runtime.verifier);
  const unverified = await discoverStudioEngine({ label: '25.2.6' }, runtime.options);
  assert.equal(unverified.status.status, 'missing-verifier');
  assert.equal(unverified.engine, undefined);
});

test('chooses the Core update over a stale label, offers two builds for that target and blocks unrelated builds', async t => {
  const runtime = await installation(t);
  const core = path.join(runtime.options.home, 'checkout');
  const metadata = path.join(core, 'fndbas', 'source', 'version.txt');
  await fs.mkdir(path.dirname(metadata), { recursive: true });
  await fs.writeFile(metadata, '25.2.7\r\n');
  const target = '25R2-SU7';
  const folder = path.join(runtime.storage, target);
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'ifs-dev-buildtasks.jar'), 'new synthetic build');
  await fs.writeFile(path.join(folder, 'metadata.json'), JSON.stringify({ buildVersion: '25.2.7.201' }));
  const archive = path.join(runtime.options.home, 'previous.jar');
  await fs.writeFile(archive, 'old synthetic build');
  const config = path.join(runtime.options.home, 'config.json');
  await fs.writeFile(config, JSON.stringify({ releases: [{ label: '23.2.7', core,
    studio: { builds: [{ target, build: '25.2.7.100', jar: archive }] } }] }));
  const [release] = await loadReleases(config);
  const automatic = await discoverStudioEngine(release, runtime.options);
  assert.equal(automatic.status.target, target);
  assert.equal(automatic.status.build, '25.2.7.201');
  assert.deepEqual(automatic.selectionInfo.targets, [target, '25R2-GA']);
  assert.equal(automatic.selectionInfo.basis, 'Core fndbas/source/version.txt');
  assert.equal(automatic.selectionInfo.value, '25.2.7');
  const previous = automatic.selectionInfo.installed.find(copy => copy.build === '25.2.7.100');
  const manual = selectStudioEngine(automatic, previous.id);
  assert.equal(manual.engine.jar, await fs.realpath(archive));
  assert.equal(manual.status.build, '25.2.7.100');
  assert.doesNotMatch(JSON.stringify(manual.selectionInfo), /previous.jar|AppData|Programs|secret|example.invalid/);
  await fs.rm(archive);
  const refreshed = await discoverStudioEngine(release, runtime.options);
  assert.equal(selectStudioEngine(refreshed, previous.id).status.status, 'selection-missing');
  assert.equal(selectStudioEngine(refreshed, previous.id).engine, undefined);
  const legacy = await discoverStudioEngine({ label: '23.2.7' }, runtime.options);
  assert.equal(selectStudioEngine(legacy, automatic.selectionInfo.selected.id).engine, undefined);
  assert.equal(selectStudioEngine(refreshed, 'auto').status.build, '25.2.7.201');
});

test('discovers a target added to the exact cache path during a later local refresh', async (t) => {
  const runtime = await installation(t);
  const release = { label: '26R1-EA' };
  assert.equal((await discoverStudioEngine(release, runtime.options)).status.status, 'missing-engine');
  const newJar = path.join(runtime.storage, '26R1-EA', 'ifs-dev-buildtasks.jar');
  await fs.mkdir(path.dirname(newJar));
  await fs.writeFile(newJar, 'tool');
  const latest = await discoverStudioEngine(release, runtime.options);
  assert.equal(latest.status.status, 'ready');
  assert.equal(latest.engine.jar, await fs.realpath(newJar));
});

test('reports the installed Studio edition and build without inferring available project targets', async (t) => {
  const { options } = await installation(t);
  assert.equal(await discoverStudioDesktop(options), null);
  const studio = path.join(options.env.ProgramFiles, 'IFS', 'DeveloperStudio18', 'bin');
  const profile = path.join(options.env.APPDATA, 'DeveloperStudio', '18', 'var', 'log');
  await Promise.all([fs.mkdir(studio, { recursive: true }), fs.mkdir(profile, { recursive: true })]);
  await Promise.all([fs.writeFile(path.join(studio, 'developer_studio64.exe'), 'fake Studio'),
    fs.writeFile(path.join(profile, 'messages.log'), '  Product Version = IFS Developer Studio 18 (Build 26.2.1308 2026-10-02)\n' + 'private-source\n'.repeat(1000))]);
  const result = await discoverStudioDesktop(options);
  assert.deepEqual(result, { name: 'IFS Developer Studio', edition: 18, build: '26.2.1308', targetVerification: 'confirm-in-ide' });
  assert.doesNotMatch(JSON.stringify(result), /private-source|Programs/);
});
