import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { constants, inflateRawSync } from 'node:zlib';

const extensionId = 'ifs.ifsclouddevelopmentkit';
const targetPattern = /^\d{2}R[12]-(?:GA|EA|SU[1-9]\d*)$/i;

function namedTarget(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (targetPattern.test(name)) return name.toUpperCase();
  const decimal = /^(\d{2})[._R]([12])(?:[._]\d+)?$/i.exec(name);
  return decimal ? `${decimal[1]}R${decimal[2]}-GA` : undefined;
}

function releaseName(release) {
  if (namedTarget(release.label) || typeof release.core !== 'string') return release.label;
  const directory = path.basename(release.core);
  return /^(checkout|workspace|core)$/i.test(directory) ? path.basename(path.dirname(release.core)) : directory;
}

export function studioTarget(release) {
  const name = releaseName(release);
  const inferred = namedTarget(name);
  const explicit = release.studio?.expectedTarget;
  if (explicit === undefined) return inferred;
  if (typeof explicit !== 'string' || !targetPattern.test(explicit)) return;
  const candidate = explicit.toUpperCase();
  if (!inferred || inferred === candidate) return candidate;
  const serviceUpdate = /^\d{2}[._][12][._]([1-9]\d*)$/.exec(name.trim())?.[1];
  if (serviceUpdate && candidate === inferred.replace(/-GA$/, `-SU${serviceUpdate}`)) return candidate;
}

function localPath(location) {
  return typeof location === 'string' && path.isAbsolute(location) && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(location));
}

async function regularFile(location) {
  if (!localPath(location)) return;
  try {
    const real = await fs.realpath(location);
    if (!localPath(real)) return;
    if ((await fs.stat(real)).isFile()) return real;
  } catch { /* The installed path is optional. */ }
}

async function smallFile(location, maximum, { prefix = false } = {}) {
  const file = await regularFile(location);
  if (!file) return;
  try {
    const handle = await fs.open(file, 'r');
    try {
      const bytes = Buffer.alloc(maximum + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return bytes.toString('utf8', 0, offset).replace(/^\uFEFF/, '');
        offset += bytesRead;
      }
      if (prefix) return bytes.toString('utf8', 0, maximum).replace(/^\uFEFF/, '');
    } finally { await handle.close(); }
  } catch { /* A missing or damaged optional file does not disable the workbench. */ }
}

async function smallJson(location, maximum) {
  try { return JSON.parse(await smallFile(location, maximum)); }
  catch { return undefined; }
}

async function subfolders(directory, pattern) {
  if (!localPath(directory)) return [];
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries.filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && pattern.test(entry.name))
      .map(entry => entry.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(name => path.join(directory, name));
  } catch { return []; }
}

function locations({ env, home, platform }) {
  const appData = platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') :
    platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : env.XDG_CONFIG_HOME || path.join(home, '.config');
  const editors = ['Code', 'Code - Insiders', 'Cursor', 'VSCodium'];
  const extensionRoots = ['.vscode', '.vscode-insiders', '.cursor', '.vscode-oss'].map(editor => path.join(home, editor, 'extensions'));
  const storageRoots = editors.map(editor => path.join(appData, editor, 'User', 'globalStorage', extensionId));
  return { extensionRoots, storageRoots };
}

async function launcherDigest(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 64 || stat.size > 16 * 1024 * 1024) return;
    const bytes = await handle.readFile();
    const header = bytes.readUInt32LE(60);
    if (bytes.readUInt16LE(0) !== 0x5a4d || header > bytes.length - 4 || bytes.readUInt32LE(header) !== 0x00004550) return;
    return createHash('sha256').update(bytes).digest('hex');
  } finally { await handle.close(); }
}

async function desktopLauncher(folder, paths) {
  const install = await fs.realpath(folder);
  for (const file of paths.filter(Boolean)) {
    // Reject a launcher whose resolved bin directory escapes the installed product.
    if (path.relative(install, file).toLowerCase() !== path.join('bin', path.basename(file)).toLowerCase() ||
      !/^developer_studio(?:64)?\.exe$/i.test(path.basename(file))) continue;
    const digest = await launcherDigest(file).catch(() => undefined);
    if (digest) return { file, digest };
  }
}

/** Checks that the installed launcher still matches the executable detected by the workbench. */
export async function verifyStudioDesktopLauncher(launcher) {
  if (!launcher || !localPath(launcher.file) || !/^[a-f\d]{64}$/.test(launcher.digest)) return false;
  const { file, digest } = launcher;
  try {
    return await fs.realpath(file) === file && await launcherDigest(file) === digest;
  } catch { return false; }
}

/** Identifies a local Studio installation. The project wizard confirms each supported target. */
export async function discoverStudioDesktop({ env = process.env, home = os.homedir(), platform = process.platform,
  includeLauncher = false } = {}) {
  if (platform !== 'win32') return null;
  const programs = [...new Set([env.ProgramFiles || env.PROGRAMFILES, env['ProgramFiles(x86)']].filter(Boolean))];
  const studios = (await Promise.all(programs.map(folder => subfolders(path.join(folder, 'IFS'), /^DeveloperStudio\d+$/i))))
    .flat().sort((a, b) => path.basename(b).localeCompare(path.basename(a), undefined, { numeric: true }));
  for (const folder of studios) {
    const launchers = await Promise.all(['developer_studio64.exe', 'developer_studio.exe'].map(file => regularFile(path.join(folder, 'bin', file))));
    if (!launchers.some(Boolean)) continue;
    const edition = Number(path.basename(folder).match(/\d+$/)[0]);
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const log = await smallFile(path.join(appData, 'DeveloperStudio', String(edition), 'var', 'log', 'messages.log'), 8192, { prefix: true });
    const version = /^\s*Product Version\s*=\s*IFS Developer Studio (\d+)\s*\(Build\s+(\d+(?:\.\d+){1,3})(?=[ )])/mi.exec(log ?? '');
    const build = Number(version?.[1]) === edition ? version[2] : undefined;
    const launcher = includeLauncher ? await desktopLauncher(folder, launchers).catch(() => undefined) : undefined;
    return { name: 'IFS Developer Studio', edition, ...(build && { build }), targetVerification: 'confirm-in-ide',
      ...(launcher && { launcher }) };
  }
  return null;
}

async function findVerifier(roots) {
  const installations = (await Promise.all(roots.map(root => subfolders(root, /^ifs\.ifsclouddevelopmentkit-\d+(?:\.\d+)+(?:-[a-z0-9-]+)?$/i)))).flat();
  for (const folder of installations) {
    const resources = path.join(folder, 'resources');
    const [jar, trust] = await Promise.all([regularFile(path.join(resources, 'jar-signature-verifier.jar')),
      smallJson(path.join(resources, 'trusted-fingerprint.json'), 8192)]);
    if (!jar || trust?.algorithm !== 'SHA-256' || !Array.isArray(trust.fingerprints)) continue;
    const fingerprints = trust.fingerprints.filter(value => typeof value === 'string').map(value => value.replaceAll(':', '').toUpperCase())
      .filter(value => /^[A-F0-9]{64}$/.test(value));
    if (fingerprints.length) return { jar, algorithm: trust.algorithm, fingerprints: [...new Set(fingerprints)] };
  }
}

async function findJava({ env, platform }, explicit) {
  if (explicit) return regularFile(explicit);
  const executable = platform === 'win32' ? 'java.exe' : 'java';
  const roots = [];
  if (platform === 'win32') {
    const programs = env.ProgramFiles || env.PROGRAMFILES;
    if (programs) {
      const studios = await subfolders(path.join(programs, 'IFS'), /^DeveloperStudio\d+$/i);
      for (const studio of studios) roots.push(...await subfolders(path.join(studio, 'extra'), /^jdk-[0-9.]+(?:[-_][a-z0-9]+)*$/i));
      roots.push(...await subfolders(path.join(programs, 'Java'), /^jdk-[0-9.]+(?:[-_][a-z0-9]+)*$/i));
    }
  }
  if (env.JAVA_HOME) roots.push(env.JAVA_HOME);
  if (platform === 'darwin') {
    const javaHomes = await subfolders('/Library/Java/JavaVirtualMachines', /\.jdk$/i);
    roots.push(...javaHomes.map(item => path.join(item, 'Contents', 'Home')));
  }
  const paths = (env.PATH || env.Path || '').split(path.delimiter).filter(directory => path.isAbsolute(directory));
  const candidates = [...roots.map(root => path.join(root, 'bin', executable)), ...paths.map(root => path.join(root, executable))];
  for (const candidate of new Set(candidates)) {
    const java = await regularFile(candidate);
    if (!java) continue;
    const descriptor = await smallFile(path.join(path.dirname(java), '..', 'release'), 16384);
    const major = Number(/^JAVA_VERSION="(\d+)/m.exec(descriptor ?? '')?.[1]);
    if (major >= 11) return java;
  }
}

const buildPattern = /^[a-z0-9][a-z0-9._+-]{0,79}$/i;
const editorNames = ['VS Code', 'VS Code Insiders', 'Cursor', 'VSCodium'];

async function coreRelease(core) {
  if (!localPath(core)) return;
  try {
    const root = await fs.realpath(core);
    const metadata = path.join(root, 'fndbas', 'source', 'version.txt');
    if (await fs.realpath(metadata) !== metadata) return;
    const value = (await smallFile(metadata, 256))?.trim();
    if (namedTarget(value)) return value;
  } catch { /* Component-only trees may omit Foundation metadata. */ }
}

function releaseEvidence(release, metadata) {
  const name = metadata ?? releaseName(release);
  const basis = metadata ? 'Core fndbas/source/version.txt' : namedTarget(release.label) ? 'Release label' :
    namedTarget(name) ? 'Core folder name' : 'Workspace configuration';
  const displayName = namedTarget(name) ? name : undefined;
  const explicit = release.studio?.expectedTarget;
  const base = studioTarget({ label: name, studio: { expectedTarget: explicit } });
  if (!base) return { basis, value: displayName, targets: [] };
  const update = !explicit && /^(\d{2})[._]([12])[._]([1-9]\d*)$/.exec(name ?? '');
  const targets = update ? [base.replace(/-GA$/, '-SU' + update[3]), base] : [base];
  return { basis, value: displayName ?? base, targets };
}

export function catalogDownload(target, url) {
  if (typeof target !== 'string' || !targetPattern.test(target)) return;
  const official = 'https://ifsdevtools.blob.core.windows.net/ifs-dev-tools/IFSCodeGenerator/' + target + '/ifs-dev-buildtasks.jar';
  return url === official ? official : undefined;
}

// IFS's signed Kit JARs start with META-INF/MANIFEST.MF. Read only its main attributes,
// before the per-entry signatures (several MiB). Reject unsupported layouts.
export async function generatorBuild(jar) {
  const handle = await fs.open(jar, 'r');
  try {
    const bytes = Buffer.alloc(32768);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead < 64 || bytes.readUInt32LE(0) !== 0x04034b50 || bytes.readUInt16LE(6) & 1) return;
    const endName = 30 + bytes.readUInt16LE(26);
    if (bytes.toString('utf8', 30, endName) !== 'META-INF/MANIFEST.MF') return;
    const payload = bytes.subarray(endName + bytes.readUInt16LE(28), bytesRead);
    const method = bytes.readUInt16LE(8);
    const prefix = method === 0 ? payload : method === 8 ? inflateRawSync(payload.subarray(0, 8192),
      { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: 512 * 1024 }) : undefined;
    const main = prefix?.toString('utf8').split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n /g, '');
    return /^Codegen-Version: ([a-z0-9][a-z0-9._+-]{0,79})\r?$/im.exec(main ?? '')?.[1];
  } finally { await handle.close(); }
}

export function studioEngineDirectory({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const base = platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') :
    platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(base, 'floorplan-ifs', 'engines');
}

export async function studioReleaseEvidence(release) {
  return releaseEvidence(release, await coreRelease(release.core));
}

async function installedCopy(candidate) {
  const jar = await regularFile(candidate.jar);
  if (!jar) return;
  const reported = candidate.build ?? (await smallJson(path.join(path.dirname(jar), 'metadata.json'), 4096))?.buildVersion;
  const build = typeof reported === 'string' && buildPattern.test(reported) ? reported : undefined;
  const stat = await fs.stat(jar, { bigint: true }).catch(() => undefined);
  if (!stat) return;
  const fileIdentity = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
  const id = createHash('sha256').update([candidate.target, jar, fileIdentity, build].join('|')).digest('hex').slice(0, 24);
  return { ...candidate, jar, build, id, fileIdentity };
}

/** Selects only from an inventory prepared locally for this release. */
export function selectStudioEngine(discovery, selection = 'auto') {
  if (!discovery?.inventory) return discovery;
  const { inventory } = discovery;
  const { copies, java, verifier, offers, evidence, hasCatalog, preferred, fallback } = inventory;
  const copy = selection === 'auto' ? preferred : copies.find(item => item.id === selection && evidence.targets.includes(item.target));
  const target = copy?.target ?? fallback;
  const source = copy?.source ?? inventory.source;
  const catalog = hasCatalog ? offers.some(item => item.target === target) ? 'listed' : 'not-listed' : 'unknown';
  const value = !target ? 'unknown-target' : !copy ? selection === 'auto' ? 'missing-engine' : 'selection-missing' :
    !java ? 'missing-java' : !verifier ? 'missing-verifier' : 'ready';
  const status = { status: value, ...(target && { target, source, catalog }), ...(copy?.build && { build: copy.build }) };
  const publicCopy = ({ id, target, build, location }) => ({ id, target, build, location });
  const selectionInfo = { mode: selection, basis: evidence.basis, value: evidence.value, targets: evidence.targets,
    canInstall: Boolean(java && verifier),
    prerequisites: { java: Boolean(java), verifier: Boolean(verifier) },
    selected: copy && publicCopy(copy), automatic: preferred && publicCopy(preferred),
    installed: copies.map(publicCopy), offers };
  return { inventory, status, selectionInfo, ...(value === 'ready' && {
    engine: { expectedTarget: target, java, jar: copy.jar, fileIdentity: copy.fileIdentity, expectedBuild: copy.build, verifier } }) };
}

/** Reads installed Kit metadata and its saved catalogue. Discovery never starts a generator or downloads an engine. */
export async function discoverStudioEngine(release, { env = process.env, home = os.homedir(), platform = process.platform,
  engineDirectory = studioEngineDirectory({ env, home, platform }) } = {}) {
  const evidence = await studioReleaseEvidence(release);
  const { storageRoots, extensionRoots } = locations({ env, home, platform });
  const explicit = release.studio;
  const candidates = [];
  const offers = new Map();
  let hasCatalog = false;
  if (explicit?.jar && evidence.targets.length) candidates.push({ jar: explicit.jar, target: evidence.targets.at(-1),
    location: 'Workspace override', source: 'configured' });
  for (const build of explicit?.builds ?? []) candidates.push({ ...build, location: 'Workspace archive', source: 'configured' });
  for (const folder of await subfolders(engineDirectory, /^build-[a-f0-9]{32}$/)) {
    const metadata = await smallJson(path.join(folder, 'metadata.json'), 4096);
    if (typeof metadata?.target === 'string' && targetPattern.test(metadata.target) &&
        typeof metadata.buildVersion === 'string' && buildPattern.test(metadata.buildVersion)) {
      candidates.push({ target: metadata.target, build: metadata.buildVersion, location: 'Workbench cache',
        source: 'workbench-cache', jar: path.join(folder, 'ifs-dev-buildtasks.jar') });
    }
  }
  const stores = await Promise.all(storageRoots.map(async root => ({
    catalog: await smallJson(path.join(root, 'versions-cache.json'), 256 * 1024),
    folders: await subfolders(root, targetPattern) })));
  for (const [index, { catalog, folders }] of stores.entries()) {
    for (const folder of folders) candidates.push({ jar: path.join(folder, 'ifs-dev-buildtasks.jar'),
      target: path.basename(folder).toUpperCase(), location: editorNames[index], source: 'development-kit' });
    if (!Array.isArray(catalog?.versions)) continue;
    hasCatalog = true;
    for (const row of catalog.versions) {
      if (typeof row?.version !== 'string' || !targetPattern.test(row.version)) continue;
      const target = row.version.toUpperCase();
      const build = typeof row.buildVersion === 'string' && buildPattern.test(row.buildVersion) ? row.buildVersion : undefined;
      const key = target + '|' + (build ?? '');
      if (!offers.has(key)) offers.set(key, { target, build, download: catalogDownload(target, row.url) });
    }
  }
  const found = (await Promise.all(candidates.map(installedCopy))).filter(Boolean);
  const copies = found.filter((item, index) => found.findIndex(other => other.id === item.id) === index);
  const matches = copies.filter(copy => evidence.targets.includes(copy.target));
  const preferred = explicit?.jar ? matches.find(copy => copy.location === 'Workspace override') :
    matches.sort((a, b) => evidence.targets.indexOf(a.target) - evidence.targets.indexOf(b.target) ||
      (b.build ?? '').localeCompare(a.build ?? '', 'en', { numeric: true }) || a.location.localeCompare(b.location))[0];
  const catalogEntries = [...offers.values()];
  const installable = catalogEntries.some(offer => offer.download && offer.build && evidence.targets.includes(offer.target));
  const [java, verifier] = matches.length || installable ? await Promise.all([findJava({ env, platform }, explicit?.java), findVerifier(extensionRoots)]) : [];
  const fallback = evidence.targets.find(target => catalogEntries.some(offer => offer.target === target)) ?? evidence.targets.at(-1);
  return selectStudioEngine({ inventory: { copies, java, verifier, offers: catalogEntries, evidence, hasCatalog,
    preferred, fallback, source: explicit?.jar ? 'configured' : 'development-kit' } });
}
