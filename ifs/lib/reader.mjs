import fs from 'node:fs/promises';
import path from 'node:path';
import { contains, stamp } from './cache.mjs';
import { parseArtifact } from './parse.mjs';

const MAX_SOURCE_BYTES = 16 * 1024 * 1024;

export async function readArtifact(root, record) {
  const file = path.join(root, record.path);
  const resolved = await fs.realpath(file);
  if (!contains(root, resolved)) throw Object.assign(new Error('Outside the source root'), { code: 'OUTSIDE_ROOT' });
  const handle = await fs.open(resolved, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw Object.assign(new Error('Not a regular file'), { code: 'NOT_A_FILE' });
    if (stats.size > MAX_SOURCE_BYTES) throw Object.assign(new Error('File exceeds size limit'), { code: 'SIZE_LIMIT' });
    const bytes = Buffer.allocUnsafe(stats.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset !== stats.size || after.size !== stats.size || after.mtimeMs !== stats.mtimeMs || after.ctimeMs !== stats.ctimeMs) {
      throw Object.assign(new Error('File changed during indexing'), { code: 'SOURCE_CHANGED' });
    }
    return { bytes, stat: after };
  } finally { await handle.close(); }
}

export async function parseRecord(root, record) {
  let read;
  try { read = await readArtifact(root, record); }
  catch (error) { return { code: error.code ?? 'READ_ERROR' }; }
  const artifact = parseArtifact(record.path, record.kind, record.layer, read.bytes);
  artifact.stamp = stamp(read.stat);
  return { artifact };
}
