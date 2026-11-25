#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { loadReleases } from './lib/config.mjs';
import { createWorkbench } from './lib/server.mjs';

const help = 'Floorplan for IFS Cloud\n\n' +
  '  node ifs/workbench.mjs --core DIRECTORY [--cust DIRECTORY] [--label RELEASE]\n' +
  '  node ifs/workbench.mjs --config FILE [--port PORT]\n\n' +
  'The config lists one or two releases in chronological order. The service listens on 127.0.0.1 only.\n' +
  'Optional: --setup prompts for release paths for this session.\n' +
  'Optional: --previous-core DIRECTORY [--previous-cust DIRECTORY] analyzes an older Core.\n' +
  'Optional: --open opens the local workbench in your browser.\n' +
  'Optional: --cache-dir DIRECTORY reuses parsed artifacts across sessions.\n' +
  'Optional: --local-ai-port PORT [--local-ai-model ALIAS] enables Ask using a local llama-server.\n';

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, core: { type: 'string' }, cust: { type: 'string' },
    label: { type: 'string' }, 'previous-core': { type: 'string' }, 'previous-cust': { type: 'string' },
    'previous-label': { type: 'string' }, open: { type: 'boolean' }, setup: { type: 'boolean' }, port: { type: 'string' },
    'cache-dir': { type: 'string' }, 'local-ai-port': { type: 'string' },
    'local-ai-model': { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { console.log(help); return; }
  if (!values.core && !values.config && !values.setup) throw new Error('Provide --core, --config or --setup. Use --help for examples.');
  if (values.setup && (values.core || values.cust || values.config || values['previous-core'])) throw new Error('Use --setup separately from the other source options.');
  if (values.config && (values.core || values.cust || values.label || values['previous-core'] || values['previous-cust'] || values['previous-label'])) {
    throw new Error('Use --config or individual release flags.');
  }
  if ((values['previous-cust'] || values['previous-label']) && !values['previous-core']) throw new Error('Provide --previous-core first.');
  const port = Number(values.port ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Enter a port from 0 to 65535.');
  const localAiPort = Number(values['local-ai-port'] ?? 0);
  if (values['local-ai-port'] !== undefined && (!Number.isInteger(localAiPort) || localAiPort < 1 || localAiPort > 65535 || localAiPort === port)) {
    throw new Error('Enter a valid inference port different from the workbench port.');
  }
  if (values['local-ai-model'] !== undefined && !localAiPort) throw new Error('--local-ai-model requires --local-ai-port.');
  const releases = values.setup ? await promptReleases() : values.config ? await loadReleases(values.config) :
    [{ label: values.label ?? 'Current', core: values.core, cust: values.cust }];
  if (values['previous-core']) releases.unshift({ label: values['previous-label'] ?? 'Previous',
    core: values['previous-core'], cust: values['previous-cust'] ?? values.cust });
  const app = createWorkbench(releases, {
    cacheDir: values['cache-dir'],
    ...(localAiPort ? { localAi: { port: localAiPort, model: values['local-ai-model'] ?? 'ifs-local' } } : {}),
    onProgress(value) {
      if (value.phase === 'error') console.error('IFS indexing failed (' + value.code + '). Check the configured paths and restart or reindex.');
      else if (value.phase !== 'parse' || value.indexed % 8192 === 0) {
        console.log(value.label + ' · ' + value.phase + (value.total === undefined ? '' : ' · ' + value.indexed + '/' + value.total));
      }
    },
  });
  app.server.on('error', error => {
    console.error('Cannot start the local workbench (' + error.code + ').');
    process.exitCode = 1;
  });
  app.server.listen(port, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + app.server.address().port + '/';
    console.log('Floorplan for IFS Cloud · ' + url);
    console.log('Press Ctrl+C to stop.');
    if (values.open) {
      const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      const child = spawn(command, [url], { stdio: 'ignore', detached: true, windowsHide: true });
      child.on('error', () => console.error('Open ' + url + ' in your browser.'));
      child.unref();
    }
    app.refresh();
  });
}

async function promptReleases() {
  if (!process.stdin.isTTY) throw new Error('Interactive setup requires a terminal. Supply --config for unattended runs.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const read = async label => (await prompt.question(label)).trim().replace(/^"(.*)"$/, '$1');
  try {
    const core = await read('Target Core directory (required): ');
    if (!core) throw new Error('A target Core directory is required.');
    const cust = await read('Target Cust directory (optional): ');
    const label = await read('Target release label (optional): ');
    const beforeCore = await read('Previous Core directory (optional): ');
    const releases = [{ label: label || 'Target', core, cust: cust || undefined }];
    if (beforeCore) {
      const beforeCust = await read('Previous Cust directory (blank to reuse target Cust): ');
      const beforeLabel = await read('Previous release label (optional): ');
      releases.unshift({ label: beforeLabel || 'Previous', core: beforeCore, cust: beforeCust || cust || undefined });
    }
    return releases;
  } finally { prompt.close(); }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
