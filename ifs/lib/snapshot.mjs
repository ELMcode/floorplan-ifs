import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { deserialize, serialize } from 'node:v8';
import { gzip, gunzip } from 'node:zlib';
import { resolveReleaseRoots } from './index.mjs';

const pack = promisify(gzip);
const unpack = promisify(gunzip);
const implementation = ['index.mjs', 'parse.mjs', 'source-context.mjs', 'diagnostics.mjs', 'oracle-model.mjs', 'snapshot.mjs'];
const maxBytes = 768 * 1024 * 1024;

export async function snapshotStore(directory, config) {
  const version = createHash('sha256').update('IFS graph snapshot ' + process.versions.v8);
  for (const file of implementation) version.update(await fs.readFile(new URL(file, import.meta.url)));
  const digest = version.digest('hex');
  const key = async release => {
    const roots = await resolveReleaseRoots(release);
    const suffix = createHash('sha256').update(JSON.stringify([digest, roots])).digest('hex');
    return { filename: path.join(directory, suffix + '.index.gz'), roots };
  };
  const destinations = await Promise.all(config.map(key));

  return {
    async read() {
      const indexes = [];
      for (const [i, { filename, roots }] of destinations.entries()) {
        try {
          const info = await fs.lstat(filename);
          if (!info.isFile() || info.size > maxBytes) return null;
          const data = deserialize(await unpack(await fs.readFile(filename), { maxOutputLength: maxBytes }));
          if (JSON.stringify(data?.roots) !== JSON.stringify(roots) || !Array.isArray(data.files) || !Array.isArray(data.out) ||
              !Array.isArray(data.incoming) || !Array.isArray(data.issues) || !(data.components instanceof Map) ||
              data.out.length !== data.files.length || data.incoming.length !== data.files.length || !data.stats) return null;
          indexes.push({ ...data, label: config[i].label });
        } catch { return null; }
      }
      return indexes;
    },
    async save(indexes) {
      let completed = true;
      for (const [i, index] of indexes.entries()) {
        const { filename } = destinations[i];
        const tmp = filename + '.' + randomUUID() + '.tmp';
        try {
          const raw = serialize(index);
          if (raw.length > maxBytes) { completed = false; continue; }
          await fs.writeFile(tmp, await pack(raw, { level: 1 }), { flag: 'wx', mode: 0o600 });
          await fs.rename(tmp, filename);
        } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
      }
      return completed;
    }
  };
}
