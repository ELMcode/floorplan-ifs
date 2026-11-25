import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { loadReleases } from '../ifs/lib/config.mjs';
import { indexRelease, prepareCache } from '../ifs/lib/index.mjs';
import { compareReleases, describeArtifact, impact, searchArtifacts } from '../ifs/lib/queries.mjs';
import { migrationReplay } from '../ifs/lib/migration.mjs';

const { values } = parseArgs({ options: { config: { type: 'string' }, 'cache-dir': { type: 'string' },
  workers: { type: 'string' }, replay: { type: 'boolean' }, query: { type: 'string', default: 'InventoryPart' } } });
if (!values.config) throw new Error('Usage: node tools/ifs-benchmark.mjs --config FILE [--cache-dir DIR] [--query NAME] [--workers 1-4] [--replay]');
const workers = values.workers === undefined ? undefined : Number(values.workers);
if (workers !== undefined && (!Number.isInteger(workers) || workers < 1 || workers > 4)) throw new Error('Choose from one to four workers.');
const releases = await loadReleases(values.config);
const cacheDir = values['cache-dir'] ? await prepareCache(values['cache-dir'], releases) : undefined;
const rss = () => Math.round(process.memoryUsage().rss / 2 ** 20);
let peakSampledRssMiB = rss();
const indexes = [];

for (const release of releases) {
  const index = await indexRelease({ ...release, cacheDir, workers }, () => {
    peakSampledRssMiB = Math.max(peakSampledRssMiB, rss());
  });
  indexes.push(index);
  const { warnings, ...stats } = index.stats;
  console.log(JSON.stringify({ release: index.label, ...stats, rssMiB: rss(),
    core: index.files.filter(f => f.layer === 'Core').length, cust: index.files.filter(f => f.layer === 'Cust').length }));
}

if (indexes.length === 2) {
  const start = performance.now();
  const comparison = compareReleases(...indexes);
  console.log(JSON.stringify({ compareMs: Math.round(performance.now() - start),
    fileChanges: comparison.items.length, upgradeRisks: comparison.risks.length, rssMiB: rss() }));
  if (values.replay) {
    const replayStart = performance.now();
    const replay = await migrationReplay(releases, ...indexes, { cacheDir });
    if (replay) console.log(JSON.stringify({ replayMs: Math.round(performance.now() - replayStart),
      alerts: replay.rows.length, counts: replay.counts, edits: replay.editCounts, rssMiB: rss() }));
  }
}

const target = indexes.at(-1);
const times = [];
for (let i = 0; i < 30; i++) {
  const start = performance.now();
  const result = searchArtifacts(target, { q: values.query }).items[0];
  if (!result) throw new Error('No benchmark artifact matches --query.');
  describeArtifact(target, result.id);
  impact(target, result.id, { direction: 'both' });
  times.push(performance.now() - start);
}
times.sort((a, b) => a - b);
console.log(JSON.stringify({ searchInspectImpactP50ms: +times[14].toFixed(2), searchInspectImpactP95ms: +times[28].toFixed(2),
  peakSampledRssMiB: Math.max(peakSampledRssMiB, rss()) }));
