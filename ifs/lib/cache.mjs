import { randomUUID, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

// Bump this when the parser changes the meaning or shape of cached records.
const CACHE_FORMAT = 'floorplan-ifs-artifacts-1';

export function contains(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function canonicalParent(directory) {
  try { return await fs.realpath(directory); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(directory);
    if (parent === directory) throw error;
    return path.join(await canonicalParent(parent), path.basename(directory));
  }
}

export async function cacheDirectory(directory, roots) {
  const [destination, sources] = await Promise.all([
    canonicalParent(path.resolve(directory)),
    Promise.all(roots.map(root => canonicalParent(path.resolve(root)))),
  ]);
  const rejectInside = candidate => {
    if (sources.some(root => contains(root, candidate) || contains(candidate, root))) {
      throw Object.assign(new Error('The index cache must be outside the IFS input trees.'), { code: 'CACHE_OVERLAP' });
    }
  };
  rejectInside(destination);
  await fs.mkdir(destination, { recursive: true, mode: 0o700 });
  const resolved = await fs.realpath(destination);
  rejectInside(resolved);
  return resolved;
}

const key = f => f.layer + ':' + f.path;
const matches = (a, stat) => a.size === stat.size && a.mtimeMs === stat.mtimeMs && a.ctimeMs === stat.ctimeMs;
export function stamp(stat) {
  const { size, mtimeMs, ctimeMs } = stat;
  return { size, mtimeMs, ctimeMs };
}

export async function loadCache(directory, roots, fingerprint) {
  const name = createHash('sha256').update(JSON.stringify([CACHE_FORMAT, fingerprint, roots])).digest('hex');
  const filename = path.join(directory, name + '.jsonl.gz');
  const cached = new Map();
  try {
    const stats = await fs.lstat(filename);
    if (!stats.isFile() || stats.isSymbolicLink()) return entry();
    const source = createReadStream(filename), decoded = createGunzip();
    const reading = pipeline(source, decoded).catch(error => {
      decoded.destroy(error);
      return error;
    });
    try {
      const lines = createInterface({ input: decoded, crlfDelay: Infinity });
      for await (const line of lines) {
        const f = JSON.parse(line);
        if (typeof f.path !== 'string' || typeof f.hash !== 'string' || !f.stamp ||
            !Array.isArray(f.members) || !Array.isArray(f.refs)) throw new Error('Invalid cache record.');
        cached.set(key(f), f);
      }
      if (await reading) cached.clear();
    } finally {
      source.destroy();
      decoded.destroy();
    }
  } catch { cached.clear(); }
  return entry();

  function entry() {
    return {
      count: cached.size,
      async take(root, record) {
        const id = key(record);
        const file = cached.get(id);
        if (!file) return null;
        cached.delete(id);
        const stat = await fs.lstat(path.join(root, record.path)).catch(() => null);
        return stat?.isFile() && file.kind === record.kind && matches(file.stamp, stat) ? file : null;
      },
      async write(files) {
        const temp = filename + '.' + randomUUID() + '.tmp';
        function* rows() {
          let block = '';
          for (const file of files) {
            block += JSON.stringify(file) + '\n';
            if (block.length >= 256 * 1024) { yield block; block = ''; }
          }
          if (block) yield block;
        }
        try {
          await pipeline(Readable.from(rows()), createGzip({ level: 1 }), createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
          await fs.rename(temp, filename);
        } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
      }
    };
  }
}
