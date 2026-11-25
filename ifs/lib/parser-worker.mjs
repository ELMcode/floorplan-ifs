import { parentPort, workerData } from 'node:worker_threads';
import { parseRecord } from './reader.mjs';

parentPort.on('message', async (records) => {
  try {
    const parsed = [];
    for (let i = 0; i < records.length; i += 12) {
      parsed.push(...await Promise.all(records.slice(i, i + 12).map(record => parseRecord(workerData[record.layer], record))));
    }
    parentPort.postMessage({ parsed });
  } catch {
    parentPort.postMessage({ fatal: true });
  }
});
