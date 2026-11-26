import os from 'node:os';
import { Worker } from 'node:worker_threads';

let workerEntry = new URL('./parser-worker.mjs', import.meta.url);

export function setParserWorkerEntry(url) {
  workerEntry = url;
}

export function defaultWorkers() {
  return Math.min(4, Math.max(1, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 2)));
}

function request(worker, records) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.off('message', message);
      worker.off('error', failed);
      worker.off('exit', exited);
    };
    const failed = error => { cleanup(); reject(error); };
    const exited = () => failed(new Error('An IFS parser worker exited early.'));
    const message = reply => {
      cleanup();
      if (reply.fatal) reject(new Error('An IFS parser worker could not parse the requested source.'));
      else resolve(reply.parsed);
    };
    worker.once('message', message);
    worker.once('error', failed);
    worker.once('exit', exited);
    worker.postMessage(records);
  });
}

export async function parseInWorkers(roots, count, next, accept) {
  const workers = [];
  try {
    for (let i = 0; i < count; i++) {
      workers.push(new Worker(workerEntry, { workerData: roots }));
    }
    await Promise.all(workers.map(async worker => {
      for (let batch; (batch = await next());) {
        const parsed = await request(worker, batch.map(({ record }) => record));
        for (let i = 0; i < batch.length; i++) accept(batch[i], parsed[i]);
      }
    }));
  } finally { await Promise.allSettled(workers.map(worker => worker.terminate())); }
}
