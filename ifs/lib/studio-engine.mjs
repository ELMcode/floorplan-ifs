import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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

/** Finds an installed release-specific engine and a public status that excludes local paths. */
export async function discoverStudioEngine(release, { env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const expectedTarget = studioTarget(release);
  if (!expectedTarget) return { status: { status: 'unknown-target' } };
  const explicit = release.studio;
  const { extensionRoots, storageRoots } = locations({ env, home, platform });
  const candidates = explicit?.jar ? [explicit.jar] : storageRoots.map(root => path.join(root, expectedTarget, 'ifs-dev-buildtasks.jar'));
  const [jarFiles, catalogs] = await Promise.all([
    Promise.all(candidates.map(regularFile)), Promise.all(storageRoots.map(root => smallJson(path.join(root, 'versions-cache.json'), 256 * 1024))),
  ]);
  const availableTargets = catalogs.filter(catalog => Array.isArray(catalog?.versions)).map(catalog => catalog.versions);
  const catalog = availableTargets.length ? (availableTargets.some(versions => versions.some(version => version?.version === expectedTarget)) ?
    'listed' : 'not-listed') : 'unknown';
  const source = explicit?.jar ? 'configured' : 'development-kit';
  const status = value => ({ status: value, target: expectedTarget, source, catalog });
  const jar = jarFiles.find(Boolean);
  if (!jar) return { status: status('missing-engine') };
  const [java, verifier] = await Promise.all([findJava({ env, platform }, explicit?.java), findVerifier(extensionRoots)]);
  if (!java) return { status: status('missing-java') };
  if (!verifier) return { status: status('missing-verifier') };
  return { status: status('ready'), engine: { expectedTarget, java, jar, verifier } };
}
