import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { releasesFromOptions } from './config.mjs';
import { upgradeStage, withBaselineCust } from './upgrade-inputs.mjs';
import { checkIndexedInputs, indexRelease, prepareCache, readSource } from './index.mjs';
import { indexedTrace } from './indexed-trace.mjs';
import { listReplay, migrationReplay } from './migration.mjs';
import { decode } from './parse.mjs';
import { inspectPatchAnchors } from './patch-impact.mjs';
import { compareReleases, describeArtifact, listChanges, listIssues, listUpgradeIssues, searchArtifacts } from './queries.mjs';
import { readArtifact } from './reader.mjs';
import { snapshotStore } from './snapshot.mjs';
import { inspectObject, objectImpact, searchSymbols } from './symbols.mjs';
import { projectTrace, traceRoutine } from './trace.mjs';

function selections(text) {
  if (!text) return {};
  const result = JSON.parse(text);
  if (!result || Array.isArray(result) || typeof result !== 'object') throw new Error('Trace selections must be a JSON object.');
  return result;
}

export async function traceSource(filename, { line, method, select } = {}) {
  const resolved = await fs.realpath(filename);
  const { bytes } = await readArtifact(path.dirname(resolved), { path: path.basename(resolved) });
  const trace = traceRoutine(decode(bytes), line === undefined ? undefined : Number(line), { methodName: method, maxSteps: 700 });
  if (!trace) throw new Error('No executable procedure or function matches the requested source location.');
  return { routine: trace.routine, rows: projectTrace(trace.steps, selections(select)), truncated: trace.truncated };
}

export async function createOfflineQuery(values, command) {
  const config = withBaselineCust(await releasesFromOptions(values));
  const directory = values['cache-dir'];
  if (command === 'init' && !directory) throw new Error('Use --cache-dir to choose an index directory outside the IFS inputs.');
  const rebuild = command === 'init' || command === 'audit' || !directory;
  const cacheDir = directory && await prepareCache(rebuild ? directory : await fs.realpath(directory), config);
  const store = cacheDir && await snapshotStore(cacheDir, config);
  let indexes;
  if (rebuild) {
    indexes = [];
    for (const release of config) indexes.push(await indexRelease({ ...release, cacheDir }));
    if (command === 'init' && !await store.save(indexes)) throw new Error('The graph exceeds the saved snapshot size limit.');
  } else {
    indexes = await store.read();
    if (!indexes) throw new Error('The saved index is unavailable or incompatible. Run init with the same release options.');
  }
  let comparison, replay;
  async function compare() {
    if (indexes.length !== 2) throw new Error('Changes need baseline and target releases.');
    if (!comparison) {
      comparison = compareReleases(...indexes);
      comparison.risks.push(...await inspectPatchAnchors(...indexes));
    }
    return comparison;
  }
  return async (route, options = {}) => {
    const release = Number(options.release ?? indexes.length - 1);
    const index = indexes[release];
    if (!index) throw new Error('Choose a release index from the status command.');
    switch (route) {
      case '/api/state': return { upgradeStage: upgradeStage(config, indexes), snapshot: directory ? (command === 'audit' ? 'built' : 'saved') : 'in-memory',
        releases: indexes.map(index => ({ label: index.label, stats: index.stats, layers: Object.keys(index.roots) })) };
      case '/api/snapshot-status': return checkIndexedInputs(index);
      case '/api/search': return searchArtifacts(index, options);
      case '/api/symbols': return searchSymbols(index, options);
      case '/api/issues': return listIssues(index, options);
      case '/api/artifact': return describeArtifact(index, Number(options.id), options);
      case '/api/object': return inspectObject(index, options.ref, options);
      case '/api/object-impact': return objectImpact(index, options.ref, options);
      case '/api/routine': {
        const id = Number(options.id);
        const file = index.files[id];
        const source = file && await readSource(index, id).catch(() => null);
        if (!source || createHash('sha256').update(source).digest('base64url') !== file.hash) {
          throw new Error('The indexed source changed. Run init again.');
        }
        return indexedTrace(index, id, decode(source), { line: options.line === undefined ? undefined : Number(options.line),
          method: options.method, selections: selections(options.select), execution: options.execution });
      }
      case '/api/changes': return listChanges(await compare(), options);
      case '/audit-upgrade': return indexes.length === 2 && release === 1 && config.every(entry => entry.core) ?
        listUpgradeIssues(...indexes, await compare(), options) : undefined;
      case '/api/replay': {
        if (upgradeStage(config, indexes) !== 'delivery') throw new Error('Replay needs Core and Cust for two releases and a distinct delivered Cust. Use changes to see pre-upgrade risks.');
        replay ??= await migrationReplay(config, ...indexes, { cacheDir });
        return listReplay(replay, options);
      }
      default: throw new Error('Unsupported offline query.');
    }
  };
}
