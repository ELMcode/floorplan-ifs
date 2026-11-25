#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { compareReleases } from './lib/queries.mjs';
import { inspectPatchAnchors } from './lib/patch-impact.mjs';
import { loadReleases } from './lib/config.mjs';
import { indexRelease, prepareCache } from './lib/index.mjs';
import { buildDependencyGraph } from './lib/graph-export.mjs';
import { dependencyFinding, dependencyFindings, graphSummary, inspectDependencyNode, loadDependencyGraph,
  searchDependencyGraph, validateDependencyGraph, writeDependencyGraph } from './lib/graph-exchange.mjs';
import { createGraphViewer } from './lib/graph-viewer.mjs';

const usage = `Floorplan · IFS Dependency Map graph exchange

node ifs/graph.mjs import FILE
node ifs/graph.mjs view FILE [--open] [--port PORT]
node ifs/graph.mjs find FILE [QUERY] [--section files|units|objects|relations|components]
node ifs/graph.mjs node FILE REF [--direction incoming|outgoing]
node ifs/graph.mjs findings FILE [FINDING_ID] [--severity error|warning|info] [--cust] [--upgrade]
node ifs/graph.mjs export --config FILE --out FILE [--release INDEX] [--cache-dir DIRECTORY]
node ifs/graph.mjs export --core DIRECTORY [--cust DIRECTORY] [--previous-core DIRECTORY] --out FILE
node ifs/graph.mjs export --cust DIRECTORY --out FILE

Graph searches support --limit and --offset. Use the references from find or the finding IDs from findings.`;

const names = ['config', 'core', 'cust', 'previous-core', 'previous-cust', 'label', 'previous-label', 'cache-dir',
  'out', 'release', 'section', 'layer', 'component', 'kind', 'rule', 'severity', 'direction', 'limit', 'offset', 'port'];
const options = Object.fromEntries(names.map(name => [name, { type: 'string' }]));
for (const name of ['open', 'help', 'upgrade']) options[name] = { type: 'boolean' };

async function exportGraph(values) {
  if (!values.out || (!values.config && !values.core && !values.cust)) throw new Error('Choose a configured release, a Core or Cust root, and an output path.');
  if (values.config && ['core', 'cust', 'previous-core', 'previous-cust', 'label', 'previous-label'].some(option => values[option])) {
    throw new Error('Use the release configuration or the individual root flags.');
  }
  if (!values['previous-core'] && (values['previous-cust'] || values['previous-label'])) throw new Error('Choose the previous Core directory.');
  const releases = values.config ? await loadReleases(values.config) : [
    ...(values['previous-core'] ? [{ label: values['previous-label'] ?? 'Previous', core: values['previous-core'],
      cust: values['previous-cust'] }] : []),
    { label: values.label ?? 'Current', core: values.core, cust: values.cust },
  ];
  const current = values.release === undefined ? releases.length - 1 : Number(values.release);
  if (!Number.isInteger(current) || !releases[current]) throw new Error('Choose a valid zero-based release index.');
  const roots = await Promise.all(releases.flatMap(release => [release.core, release.cust].filter(Boolean)).map(root => realpath(root)));
  const cacheDir = values['cache-dir'] ? await prepareCache(values['cache-dir'], releases) : undefined;
  const selected = await indexRelease({ ...releases[current], cacheDir });
  const previous = current ? await indexRelease({ ...releases[current - 1], cacheDir }) : undefined;
  const comparison = previous ? compareReleases(previous, selected) : undefined;
  if (comparison) comparison.risks.push(...await inspectPatchAnchors(previous, selected));
  const graph = validateDependencyGraph(await buildDependencyGraph(selected, { previous, comparison }));
  await writeDependencyGraph(graph, values.out, roots);
  return graphSummary(graph);
}

function launchViewer(graph, values) {
  const port = Number(values.port ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Choose a port from 0 to 65535.');
  const viewer = createGraphViewer(graph);
  viewer.server.on('error', error => {
    console.error('Cannot start the graph viewer (' + error.code + ').');
    process.exitCode = 1;
  });
  viewer.server.listen(port, '127.0.0.1', () => {
    const url = viewer.url();
    console.log('Dependency Map · ' + url);
    console.log('Press Ctrl+C to stop.');
    if (!values.open) return;
    const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(command, [url], { shell: false, stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => console.error('Open the printed loopback URL in your browser.'));
    child.unref();
  });
}

async function main() {
  // --cust takes a directory for export and acts as a finding filter elsewhere.
  if (process.argv[2] !== 'export') options.cust = { type: 'boolean' };
  const { values, positionals } = parseArgs({ allowPositionals: true, options });
  const [mode, input, ...terms] = positionals;
  if (values.help) { console.log(usage); return; }
  if (mode === 'export' && input === undefined) return exportGraph(values);
  if (!input || !['import', 'view', 'find', 'node', 'findings'].includes(mode)) throw new Error(usage);
  const graph = await loadDependencyGraph(input);
  if (mode === 'import') return graphSummary(graph);
  if (mode === 'view') return launchViewer(graph, values);
  if (mode === 'find') return searchDependencyGraph(graph, terms.join(' '), values);
  if (mode === 'node') {
    const result = inspectDependencyNode(graph, terms[0], values);
    if (!result) throw new Error('Choose a graph reference from the find command.');
    return result;
  }
  if (!terms.length) return dependencyFindings(graph, values);
  const finding = dependencyFinding(graph, terms[0]);
  if (!finding) throw new Error('Choose a finding ID from the findings command.');
  return finding;
}

main().then(result => { if (result !== undefined) console.log(JSON.stringify(result, null, 2)); }).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
