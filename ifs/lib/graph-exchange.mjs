import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { contains } from './cache.mjs';

import { validateDependencyGraph } from './graph-model.mjs';

export * from './graph-model.mjs';

const maxBytes = 384 * 1024 * 1024;

export async function loadDependencyGraph(filename) {
  const input = await fs.open(filename, 'r');
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('Choose a regular graph JSON file of at most 384 MiB.');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    let size = 0;
    const stream = input.createReadStream({ autoClose: false });
    let parsed;
    try {
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > maxBytes) throw new Error('Dependency Map graph exceeds the 384 MiB import limit.');
        text += decoder.decode(chunk, { stream: true });
      }
      parsed = JSON.parse(text + decoder.decode());
    } catch (error) {
      if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') {
        throw new Error('Dependency Map input is not valid UTF-8 JSON.');
      }
      throw error;
    }
    return validateDependencyGraph(parsed);
  } finally { await input.close(); }
}

export function* graphChunks(graph) {
  yield '{';
  let keySeparator = '';
  for (const [key, value] of Object.entries(graph)) {
    yield keySeparator + '\n' + JSON.stringify(key) + ':';
    keySeparator = ',';
    if (!Array.isArray(value)) { yield JSON.stringify(value); continue; }
    yield '[';
    let separator = '';
    for (const row of value) {
      yield separator + '\n' + JSON.stringify(row);
      separator = ',';
    }
    yield ']';
  }
  yield '\n}\n';
}

export async function writeDependencyGraph(graph, filename, protectedRoots = []) {
  const requested = path.resolve(filename);
  const parent = await fs.realpath(path.dirname(requested));
  const destination = path.join(parent, path.basename(requested));
  if (protectedRoots.some(root => contains(root, destination))) throw new Error('Write the graph outside all indexed source trees.');
  const handle = await fs.open(destination, 'wx', 0o600);
  try {
    await pipeline(Readable.from(graphChunks(graph)), handle.createWriteStream());
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.unlink(destination).catch(() => {});
    throw error;
  }
}
