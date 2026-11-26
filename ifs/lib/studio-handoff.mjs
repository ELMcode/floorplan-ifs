import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cacheDirectory } from './cache.mjs';
import { verifyStudioDesktopLauncher } from './studio-engine.mjs';
import { studioReviewSnapshot } from './studio-review.mjs';

const guideText = [
  'Floorplan for IFS Cloud | Developer Studio review',
  '',
  'Return to Floorplan for the path of your staged review folder.',
  'The review folder contains a README with the exact requested IFS target and source location.',
  '',
  'In your offline Studio session choose File > Open Project and select the staged directory.',
  'Its project metadata already identifies the release and layer. Keep the project disconnected from Oracle.',
  '',
].join('\r\n');

export function studioReviewDirectory() {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local') : os.tmpdir();
  return path.join(base, 'floorplan-ifs-studio');
}

function handoffError(code) {
  return Object.assign(new Error('The local Developer Studio review could not be prepared.'), { code });
}

async function stage(snapshot, root) {
  const folder = await fs.mkdtemp(path.join(root, 'review-' + snapshot.target + '-'));
  try {
    for (const entry of snapshot.entries) {
      const filename = path.join(folder, ...entry.path.split('/'));
      await fs.mkdir(path.dirname(filename), { mode: 0o700, recursive: true });
      let bytes = entry.bytes;
      if (entry.path === 'nbproject/project.properties' && snapshot.entries.some(item => item.path.startsWith('core/'))) {
        const core = path.join(folder, 'core').split(path.sep).join('/').replaceAll('\\', '\\\\').replaceAll('\r', '\\r').replaceAll('\n', '\\n');
        bytes = Buffer.concat([bytes, Buffer.from('project.ccs.corefiles=' + core + '\n')]);
      }
      await fs.writeFile(filename, bytes, { flag: 'wx', mode: 0o600 });
    }
    return folder;
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

function guideEnvironment(source, temporary) {
  const common = new Set(['systemroot', 'systemdrive', 'windir', 'userprofile', 'username', 'userdomain', 'programfiles',
    'programw6432', 'programfiles(x86)', 'localappdata', 'appdata', 'homedrive', 'homepath', 'comspec', 'path', 'pathext']);
  const result = Object.fromEntries(Object.entries(source).filter(([key]) => common.has(key.toLowerCase())));
  return { ...result, TEMP: temporary, TMP: temporary };
}

async function localReviewRoot(directory, roots, execProcess) {
  const target = path.resolve(directory);
  const local = value => process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(value);
  if (!local(target)) throw handoffError('STUDIO_REVIEW_LOCATION');
  const root = await fs.realpath(target).catch(async error => {
    if (error.code !== 'ENOENT') throw error;
    const parent = await fs.realpath(path.dirname(target));
    return path.join(parent, path.basename(target));
  });
  if (!local(root)) throw handoffError('STUDIO_REVIEW_LOCATION');
  if (process.platform === 'win32') {
    // Windows can mount a network share as a drive letter, so an absolute drive path is insufficient.
    const drive = path.parse(root).root;
    const powerShell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const fixed = await new Promise((resolve, reject) => {
      execProcess(powerShell, ['-NoProfile', '-NonInteractive', '-Command', '[IO.DriveInfo]::new($env:FLOORPLAN_REVIEW_DRIVE).DriveType'],
        { windowsHide: true, timeout: 15000, maxBuffer: 4096, env: { ...process.env, FLOORPLAN_REVIEW_DRIVE: drive } },
        (error, output) => {
          if (error?.killed && error.code === null) reject(handoffError('STUDIO_REVIEW_DRIVE_TIMEOUT'));
          else resolve(!error && output.trim() === 'Fixed');
        });
    });
    if (!fixed) throw handoffError('STUDIO_REVIEW_LOCATION');
  }
  return cacheDirectory(root, roots);
}

/** Opens a generic guide, or a staged project on an explicitly configured offline desktop. */
export function createStudioHandoff({ spawnProcess = spawn, execProcess = execFile, env = process.env } = {}) {
  let guide;

  async function launch(launcher, root, release, projectFiles) {
    if (!await verifyStudioDesktopLauncher(launcher)) return 'not-opened';
    const folder = await fs.mkdtemp(path.join(root, 'guide-'));
    const remove = () => fs.rm(folder, { force: true, recursive: true }).catch(() => {});
    try {
      const document = path.join(folder, 'Floorplan Studio Review.txt');
      if (!projectFiles) await fs.writeFile(document, guideText, { flag: 'wx', mode: 0o600 });
      const child = spawnProcess(launcher.file, [
        '--nosplash', '--userdir', path.join(folder, 'settings'), '--cachedir', path.join(folder, 'cache'),
        '-J-Dplugin.manager.check.updates=false', '-J-Dplugin.manager.check.new.plugins=false',
        '-J-Dplugin.manager.check.interval=NEVER', '-J-Djava.net.useSystemProxies=false',
        '--open', ...(projectFiles ?? [document]),
      ], { cwd: folder, env: guideEnvironment(env, folder), detached: true, shell: false, stdio: 'ignore', windowsHide: false });
      const clear = () => {
        release();
        remove();
      };
      child.once('exit', clear);
      const started = await new Promise(resolve => {
        child.once('spawn', () => resolve(true));
        child.once('error', () => { clear(); resolve(false); });
      });
      if (!started) return 'not-opened';
      child.unref();
      return projectFiles ? 'project-opened' : 'opened';
    } catch {
      await remove();
      return 'not-opened';
    }
  }

  async function openGuide(launcher, root) {
    if (guide) {
      const status = await guide.ready;
      return status === 'opened' ? 'already-open' : status;
    }
    const session = {};
    const release = () => { if (guide === session) guide = undefined; };
    guide = session;
    session.ready = launch(launcher, root, release).catch(() => 'not-opened');
    const status = await session.ready;
    if (status === 'not-opened') release();
    return status;
  }

  return async function handoff({ context, launcher, directory, roots, isCurrent, openProject = false }) {
    const snapshot = studioReviewSnapshot({ ...context, staged: true });
    const root = await localReviewRoot(directory, roots, execProcess);
    const folder = await stage(snapshot, root);
    if (!isCurrent()) {
      await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
      throw handoffError('STUDIO_REVIEW_STALE');
    }
    const launchStatus = openProject ? await launch(launcher, root, () => {}, [folder, path.join(folder, ...snapshot.entry.split('/'))])
      .catch(() => 'not-opened') : await openGuide(launcher, root);
    const { target, entry, files, limited, requiresCoreFiles } = snapshot;
    return { target, folder, entry, files, limited, requiresCoreFiles, launchStatus };
  };
}
