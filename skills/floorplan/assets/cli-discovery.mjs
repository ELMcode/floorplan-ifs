import fs from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
const entries = { claude: ['@anthropic-ai', 'claude-code', 'cli.js'], codex: ['@openai', 'codex', 'bin', 'codex.js'] };

function isFile(file, executable = false) {
  try {
    if (executable && !windows) fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

function resolveCli(candidate, name) {
  if (!isFile(candidate)) return null;
  if (/\.m?js$/i.test(candidate)) return { cmd: process.execPath, args: [candidate], path: candidate };
  if (windows && !/\.exe$/i.test(candidate)) {
    // Run npm installations directly. A .cmd/.ps1 shim requires an intervening shell.
    const npm = path.join(path.dirname(candidate), 'node_modules', ...entries[name]);
    const native = [path.join(path.dirname(candidate), name + '.exe'),
      path.join(path.dirname(candidate), 'node_modules', ...entries[name].slice(0, 2), 'bin', name + '.exe')].find(p => isFile(p));
    if (native) return { cmd: native, args: [], path: native };
    return isFile(npm) ? { cmd: process.execPath, args: [npm], path: candidate } : null;
  }
  return isFile(candidate, true) ? { cmd: candidate, args: [], path: candidate } : null;
}

function installations(name) {
  const home = process.env.HOME || process.env.USERPROFILE;
  if (name === 'claude') {
    const result = [];
    if (home) result.push(path.join(home, '.local', 'bin', windows ? 'claude.exe' : 'claude'));
    if (windows && process.env.APPDATA) result.push(path.join(process.env.APPDATA, 'npm', 'claude.cmd'));
    return result;
  }
  if (process.platform === 'darwin') return ['/Applications/Codex.app/Contents/Resources/codex'];
  if (!windows || !process.env.LOCALAPPDATA) return [];
  const base = path.join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  try {
    return fs.readdirSync(base).map(dir => path.join(base, dir, 'codex.exe')).filter(p => isFile(p))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  } catch { return []; }
}

export function findCli(name, override = process.env['FLOORPLAN_' + name.toUpperCase()]) {
  if (!Object.hasOwn(entries, name)) return null;
  if (override) return resolveCli(path.resolve(override), name);
  // An empty/relative PATH entry could resolve to a program in the project being inspected.
  const dirs = (process.env.PATH || '').split(path.delimiter).map(dir => dir.replace(/^"|"$/g, '')).filter(dir => path.isAbsolute(dir));
  const suffixes = windows ? ['.exe', '.cmd', '.ps1', ''] : [''];
  for (const candidate of [...dirs.flatMap(dir => suffixes.map(ext => path.join(dir, name + ext))), ...installations(name)]) {
    const cli = resolveCli(candidate, name);
    if (cli) return cli;
  }
  return null;
}
