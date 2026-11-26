import { getAsset } from 'node:sea';
import { setParserWorkerEntry } from './ifs/lib/parallel.mjs';

if (process.argv.length === 3 && process.argv[2] === '--licenses') {
  for (const name of ['LICENSE', 'runtime/LICENSE']) {
    process.stdout.write(name + '\n' + getAsset(name, 'utf8') + '\n');
  }
} else {
  const workerSource = getAsset('worker-entry.mjs', 'utf8');
  setParserWorkerEntry(new URL('data:text/javascript,' + encodeURIComponent(workerSource)));
  await import('./ifs/query.mjs');
}
