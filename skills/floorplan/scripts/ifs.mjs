#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createWorkbench } from './lib/ifs/server.mjs';

const help = 'Floorplan for IFS Cloud\n\n' +
  '  node skills/floorplan/scripts/ifs.mjs --core DIRECTORY [--cust DIRECTORY] [--label RELEASE]\n' +
  '  node skills/floorplan/scripts/ifs.mjs --config FILE [--port PORT]\n\n' +
  'The config lists one or two releases in chronological order. The service listens on 127.0.0.1 only.\n' +
  'Optional: --local-ai-port PORT [--local-ai-model ALIAS] enables Ask using a local llama-server.\n';

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, core: { type: 'string' }, cust: { type: 'string' },
    label: { type: 'string' }, port: { type: 'string' }, 'local-ai-port': { type: 'string' },
    'local-ai-model': { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { console.log(help); return; }
  if (!values.core && !values.config) throw new Error('Provide --core or --config. Use --help for examples.');
  if (values.config && (values.core || values.cust || values.label)) throw new Error('Use --config or individual release flags.');
  const port = Number(values.port ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Enter a port from 0 to 65535.');
  const localAiPort = Number(values['local-ai-port'] ?? 0);
  if (values['local-ai-port'] !== undefined && (!Number.isInteger(localAiPort) || localAiPort < 1 || localAiPort > 65535 || localAiPort === port)) {
    throw new Error('Enter a valid inference port different from the workbench port.');
  }
  if (values['local-ai-model'] !== undefined && !localAiPort) throw new Error('--local-ai-model requires --local-ai-port.');
  let releases = [{ label: values.label ?? 'Current', core: values.core, cust: values.cust }];
  if (values.config) {
    const configPath = path.resolve(values.config);
    const data = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
    if (!Array.isArray(data.releases)) throw new Error('The configuration needs a releases array.');
    const setRoot = value => typeof value === 'string' && value.trim() ? path.resolve(path.dirname(configPath), value) : undefined;
    releases = data.releases.map(entry => ({ label: entry?.label, core: setRoot(entry?.core), cust: setRoot(entry?.cust) }));
  }
  const app = createWorkbench(releases, {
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
    console.log('Floorplan for IFS Cloud · http://127.0.0.1:' + app.server.address().port + '/');
    console.log('Press Ctrl+C to stop.');
    app.refresh();
  });
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
