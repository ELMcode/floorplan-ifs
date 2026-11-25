import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function reviewKey(index, file, issue) {
  const identity = [index.roots[file.layer], file.layer, file.path];
  if (issue) identity.push(issue.code, issue.kind, issue.name, issue.line, issue.severity ?? '');
  return fingerprint(identity);
}

export async function reviewStore(directory) {
  const filename = directory ? path.join(directory, 'ifs-review.json') : undefined;
  let records = new Map();
  if (filename) {
    try {
      const info = await fs.lstat(filename);
      if (info.isFile() && info.size <= 1024 * 1024) {
        const entries = JSON.parse(await fs.readFile(filename, 'utf8'));
        if (Array.isArray(entries)) for (const [key, value] of entries) {
          if (/^[a-f0-9]{64}$/.test(key) && typeof value === 'string' && value.length <= 2000) records.set(key, value);
        }
      }
    } catch { /* A missing or invalid optional review file starts an empty review. */ }
  }
  let pending = Promise.resolve();
  return {
    persistent: Boolean(filename),
    get size() { return records.size; },
    get(key) { return records.get(key); },
    set(key, note) {
      const mutation = pending.then(async () => {
        const next = new Map(records);
        if (note === null) next.delete(key);
        else next.set(key, note);
        if (next.size > 1200) throw new Error('The local review has too many entries.');
        const json = JSON.stringify([...next]);
        if (Buffer.byteLength(json) > 1024 * 1024) throw new Error('The local review exceeds its storage limit.');
        if (filename) {
          const temp = filename + '.' + randomUUID() + '.tmp';
          try {
            await fs.writeFile(temp, json, { flag: 'wx', mode: 0o600 });
            await fs.rename(temp, filename);
          } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
        }
        records = next;
      });
      pending = mutation.catch(() => {});
      return mutation;
    },
  };
}
