import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findCli } from '../../skills/floorplan/assets/cli-discovery.mjs';

const names = { codex: 'Codex CLI', claude: 'Claude Code CLI' };
const MAX_BYTES = 256 * 1024;

export function discoverAskClis() {
  const codex = !!findCli('codex');
  return { codex, claude: !!findCli('claude'), ...(codex && codexHasGlobalInstructions() ? { codexGlobalInstructions: true } : {}) };
}

function codexHome() {
  return path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
}

export function codexHasGlobalInstructions() {
  return ['AGENTS.override.md', 'AGENTS.md'].some(name => {
    try { return statSync(path.join(codexHome(), name)).isFile(); }
    catch (error) { return !['ENOENT', 'ENOTDIR'].includes(error.code); }
  });
}

// --strict-config and --disable reject CLI versions that do not understand these restrictions.
// A read-only sandbox alone permits reading files outside the working directory.
const codexConfig = [
  'model_provider="openai"', 'default_permissions="floorplan"', 'permissions.floorplan.filesystem={":root"="deny"}',
  'permissions.floorplan.network.enabled=false', 'approval_policy="never"', 'shell_environment_policy.inherit="none"',
  'mcp_servers={}', 'web_search="disabled"', 'project_doc_max_bytes=0', 'include_environment_context=false',
  'include_apps_instructions=false', 'include_permissions_instructions=false', 'include_collaboration_mode_instructions=false',
  'skills.include_instructions=false', 'skills.bundled.enabled=false', 'tools.experimental_request_user_input.enabled=false',
  'tools.update_plan.enabled=false', 'analytics.enabled=false', 'history.persistence="none"',
];
const disabledFeatures = [
  'shell_tool', 'shell_snapshot', 'view_image', 'hooks', 'plugins', 'plugin_discovery_prefetch', 'remote_plugin',
  'apps', 'enable_mcp_apps', 'image_generation', 'memories', 'multi_agent', 'goals', 'browser_use', 'computer_use',
  'in_app_browser', 'browser_use_external', 'browser_use_full_cdp_access', 'skill_search', 'skill_mcp_dependency_install',
  'tool_suggest', 'sleep_tool', 'code_mode',
];
function argumentsFor(kind, model, catalog) {
  const selected = model ? ['--model', model] : [];
  if (kind === 'claude') return ['--print', '--safe-mode', '--tools', '', '--disallowedTools', 'mcp__*',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--settings', '{"disableAllHooks":true}',
    '--permission-mode', 'dontAsk', '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json',
    '--system-prompt', 'Answer using only the evidence in the question.', ...selected];
  return ['exec', '--ignore-user-config', '--ignore-rules', '--strict-config', '--ephemeral', '--skip-git-repo-check', '--json',
    ...codexConfig.flatMap(setting => ['-c', setting]), '-c', 'model_catalog_json=' + JSON.stringify(catalog),
    '--enable', 'skip_host_skill_discovery',
    ...disabledFeatures.flatMap(feature => ['--disable', feature]), ...selected, '-'];
}

function childEnvironment(kind) {
  // Inherit enough OS settings to locate native login storage. Leave credentials, project paths,
  // SDK launch settings, API endpoint overrides and Node preload variables out of the child.
  const allowed = new Set(['HOME', 'USERPROFILE', 'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'APPDATA', 'LOCALAPPDATA',
    'LANG', 'LC_ALL', 'TEMP', 'TMP', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
    kind === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toUpperCase())));
  if (kind === 'claude') env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return env;
}

function failure(name, diagnostic) {
  const detail = /unknown (option|argument|feature|field)|unexpected argument|unrecognized|invalid type|configuration.*invalid/i.test(diagnostic)
    ? 'Update the CLI to a version that supports isolated requests.'
    : /401|403|unauthori[sz]ed|sign[ -]?in|log[ -]?in|not authenticated|authentication/i.test(diagnostic)
      ? 'Sign in to the CLI and try again.'
      : /quota|usage limit|rate limit|\b429\b/i.test(diagnostic)
        ? 'The account reached a usage limit. Try again later.'
        : 'Check the CLI sign-in, selected model, network connection and support for isolated requests.';
  return new Error(name + ' could not answer. ' + detail);
}

function parseAnswer(kind, stdout) {
  let answer;
  if (kind === 'claude') {
    let result;
    try { result = JSON.parse(stdout); } catch {}
    if (result?.type === 'result' && result.subtype === 'success' && result.is_error !== true) answer = result.result;
  } else {
    let events;
    try { events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)); } catch {}
    if (events?.at(-1)?.type === 'turn.completed') {
      for (const event of events) {
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
      }
    }
  }
  if (typeof answer !== 'string' || !answer.trim()) throw failure(names[kind], stdout);
  return answer.trim();
}

function run(cli, kind, args, input, cwd, signal, env, limit = MAX_BYTES) {
  return new Promise((resolve, reject) => {
    const child = spawn(cli.cmd, [...cli.args, ...args], {
      cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [], stderr = [];
    let bytes = 0, diagnosticBytes = 0, stopped;
    function stop(reason) {
      if (stopped) return;
      stopped = new Error(reason);
      if (!child.pid) return;
      if (process.platform === 'win32') {
        // A packaged npm CLI can be a Node wrapper around a native process.
        const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        const killer = spawn(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
        killer.on('exit', code => { if (code !== 0) child.kill(); });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
    }
    const cancel = () => stop('The provider request timed out or was canceled.');
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    child.stdin.on('error', () => {}); // An older CLI may reject flags before consuming stdin.
    child.on('error', () => { stopped ||= failure(names[kind], ''); });
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > limit) stop('The CLI response exceeds the size limit.');
      else stdout.push(chunk);
    });
    child.stderr.on('data', chunk => {
      if (diagnosticBytes < 8192) stderr.push(chunk.subarray(0, 8192 - diagnosticBytes));
      diagnosticBytes += chunk.length;
    });
    child.on('close', code => {
      signal.removeEventListener('abort', cancel);
      if (stopped) return reject(stopped);
      const output = Buffer.concat(stdout).toString('utf8');
      if (code !== 0) return reject(failure(names[kind], Buffer.concat(stderr).toString('utf8') + output));
      resolve(output);
    });
    child.stdin.end(input);
  });
}

// A Codex model can independently activate code mode and agents even when their feature switches
// are disabled. Preserve the installed catalog's available models and ranking in a text-only catalog.
async function writeCodexCatalog(cli, dir, cwd, env, signal) {
  const home = path.join(dir, 'catalog-home');
  await mkdir(home);
  const catalogEnv = { ...env, CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home, XDG_DATA_HOME: home };
  const data = await run(cli, 'codex', ['debug', 'models', '--bundled'], '', cwd, signal, catalogEnv, 32 * 1024 * 1024);
  let models;
  try { models = JSON.parse(data).models; } catch {}
  if (!Array.isArray(models) || !models.length || models.some(model => !model || typeof model.slug !== 'string')) {
    throw failure(names.codex, 'unrecognized model catalog');
  }
  const fields = ['slug', 'display_name', 'description', 'default_reasoning_level', 'supported_reasoning_levels',
    'visibility', 'supported_in_api', 'priority', 'truncation_policy', 'context_window', 'max_context_window',
    'default_reasoning_summary', 'supports_reasoning_summaries', 'support_verbosity', 'default_verbosity', 'use_responses_lite'];
  const safeModels = models.map(model => ({
    ...Object.fromEntries(fields.filter(key => Object.hasOwn(model, key)).map(key => [key, model[key]])),
    shell_type: 'disabled', base_instructions: 'Answer using only the evidence in the question.',
    experimental_supported_tools: [], input_modalities: ['text'], node_repl_disabled: true,
  }));
  const catalog = path.join(dir, 'models.json');
  await writeFile(catalog, JSON.stringify({ models: safeModels }), { mode: 0o600 });
  return catalog;
}

export async function askCli(provider, messages, signal = AbortSignal.timeout(90000)) {
  const { kind, model } = provider;
  if (!Object.hasOwn(names, kind)) throw new Error('Choose a supported CLI.');
  if (model && (typeof model !== 'string' || !/^[a-z0-9][a-z0-9._:/-]{0,255}$/i.test(model))) {
    throw new Error('Enter a valid CLI model ID.');
  }
  if (signal.aborted) throw new Error('The provider request timed out or was canceled.');
  const cli = findCli(kind);
  if (!cli) throw new Error(names[kind] + ' was not found. Install it and sign in.');
  if (kind === 'codex' && codexHasGlobalInstructions() && provider.allowGlobalInstructions !== true) {
    throw new Error('Codex loads global account instructions. Review and allow them in AI provider settings before sending.');
  }
  const input = messages.map(({ role, content }) => role + ':\n' + content).join('\n\n');
  if (Buffer.byteLength(input) > MAX_BYTES) throw new Error('The question and its evidence exceed the CLI request size limit.');
  let dir;
  try {
    const base = await realpath(os.tmpdir());
    for (let ancestor = base; ; ancestor = path.dirname(ancestor)) {
      if (existsSync(path.join(ancestor, '.git'))) throw new Error();
      if (ancestor === path.dirname(ancestor)) break;
    }
    dir = await mkdtemp(path.join(base, 'floorplan-ask-'));
  } catch { throw new Error('The CLI needs a writable temporary directory outside Git repositories.'); }
  try {
    const cwd = path.join(dir, 'workspace');
    await mkdir(cwd);
    const env = childEnvironment(kind);
    let catalog;
    if (kind === 'codex') {
      env.CODEX_HOME = codexHome();
      catalog = await writeCodexCatalog(cli, dir, cwd, env, signal);
    }
    const output = await run(cli, kind, argumentsFor(kind, model, catalog), input, cwd, signal, env);
    return parseAnswer(kind, output);
  } catch (error) {
    if (error.code) throw new Error('The CLI could not prepare or run its isolated session.');
    throw error;
  }
  finally {
    try { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
    catch { throw new Error('The temporary CLI workspace could not be removed.'); }
  }
}
