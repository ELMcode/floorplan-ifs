#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { releasesFromOptions } from './lib/config.mjs';
import { createWorkbench } from './lib/server.mjs';
import { promptReleases } from './lib/setup.mjs';
import { createWorkspaceSetup } from './lib/workspace-setup.mjs';

const help = 'Floorplan for IFS Cloud\n\n' +
  '  node ifs/workbench.mjs --core DIRECTORY [--cust DIRECTORY] [--label RELEASE]\n' +
  '  node ifs/workbench.mjs --cust DIRECTORY [--label RELEASE]\n' +
  '  node ifs/workbench.mjs --config FILE [--port PORT]\n\n' +
  'The config lists one or two releases in chronological order. The service listens on 127.0.0.1 only.\n' +
  'Optional: --setup --open opens the guided workspace picker. --setup alone prompts in the terminal.\n' +
  'Optional: --setup-ui serves the guided picker without launching a browser.\n' +
  'Optional: --previous-core DIRECTORY [--previous-cust DIRECTORY] analyzes an older Core.\n' +
  'Optional: --open opens the local workbench in your browser.\n' +
  'Optional: --cache-dir DIRECTORY reuses parsed artifacts across sessions.\n' +
  'Optional: --local-ai-only restricts provider selection to the loopback inference service.\n' +
  'Optional: --local-ai-port PORT [--local-ai-model ALIAS] enables Ask using a local llama-server.\n';

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, core: { type: 'string' }, cust: { type: 'string' },
    label: { type: 'string' }, 'previous-core': { type: 'string' }, 'previous-cust': { type: 'string' },
    'previous-label': { type: 'string' }, open: { type: 'boolean' }, setup: { type: 'boolean' }, 'setup-ui': { type: 'boolean' }, port: { type: 'string' },
    'cache-dir': { type: 'string' }, 'local-ai-port': { type: 'string' },
    'local-ai-model': { type: 'string' }, 'local-ai-only': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { console.log(help); return; }
  if (values['setup-ui']) values.setup = true;
  if (!values.core && !values.cust && !values.config && !values.setup) throw new Error('Provide --core, --cust, --config or --setup. Use --help for examples.');
  if (values.setup && ['core', 'cust', 'config', 'label', 'previous-core', 'previous-cust', 'previous-label']
    .some(option => values[option] !== undefined)) throw new Error('Use --setup separately from the other source options.');
  const port = Number(values.port ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Enter a port from 0 to 65535.');
  const localAiPort = Number(values['local-ai-port'] ?? 0);
  if (values['local-ai-port'] !== undefined && (!Number.isInteger(localAiPort) || localAiPort < 1 || localAiPort > 65535 || localAiPort === port)) {
    throw new Error('Enter a valid inference port different from the workbench port.');
  }
  if (values['local-ai-model'] !== undefined && !localAiPort) throw new Error('--local-ai-model requires --local-ai-port.');
  const guided = values.setup && (values.open || values['setup-ui']);
  const options = {
    cacheDir: values['cache-dir'], aiLocalOnly: values['local-ai-only'] === true,
    ...(localAiPort ? { localAi: { port: localAiPort, model: values['local-ai-model'] ?? 'ifs-local' } } : {}),
    onProgress(value) {
      if (value.phase === 'error') console.error('IFS indexing failed (' + value.code + '). Check the configured paths and restart or reindex.');
      else if (value.phase !== 'parse' || value.indexed % 8192 === 0) {
        console.log(value.label + ' · ' + value.phase + (value.total === undefined ? '' : ' · ' + value.indexed + '/' + value.total));
      }
    },
  };
  const app = guided ? createWorkspaceSetup(options) :
    createWorkbench(values.setup ? await interactiveSetup() : await releasesFromOptions(values), options);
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
    if (!guided) app.refresh();
  });
}

async function interactiveSetup() {
  if (!process.stdin.isTTY) throw new Error('Interactive setup requires a terminal. Supply --config for unattended runs.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return await promptReleases(prompt); }
  finally { prompt.close(); }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
