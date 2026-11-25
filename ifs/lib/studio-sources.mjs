const extensions = new Set(['client', 'projection', 'fragment', 'entity', 'enumeration', 'plsql', 'plsvc', 'views', 'storage']);
const contextLinks = new Set(['layers', 'include', 'projection', 'entity', 'enumeration', 'implementation', 'implements-model', 'overrides']);
export const studioSupports = file => extensions.has(file.kind);
export const studioContextLimits = Object.freeze({ files: 32, bytes: 3 * 1024 * 1024, fileBytes: 2 * 1024 * 1024 });

export function studioPathParts(value) {
  if (typeof value !== 'string' || value.length > 420) return null;
  const parts = value.split('/');
  if (!parts.every(part => /^[A-Za-z0-9_.-]{1,160}$/.test(part) && !part.endsWith('.') &&
    !/^(AUX|CON|NUL|PRN|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(part))) return null;
  return parts;
}

export async function studioSources(index, entry, load, { separateLayers = false } = {}) {
  const ids = new Set([entry]);
  const queue = [entry];
  const byUri = new Map();
  const names = new Set();
  const includedComponents = new Set();
  let bytes = 0;
  let limited = false;
  const { bytes: maxBytes, fileBytes: maxFileBytes, files: maxFiles } = studioContextLimits;
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    const file = index.files[id];
    if (file.bytes > maxFileBytes || bytes + file.bytes > maxBytes) {
      if (id === entry) return null;
      limited = true;
      continue;
    }
    const text = await load(index, id);
    if (text === null) return null;
    const size = Buffer.byteLength(text);
    if (size > maxFileBytes || size + bytes > maxBytes) {
      if (id === entry) return null;
      limited = true;
      continue;
    }
    const name = file.path;
    const location = separateLayers ? `${file.layer}/${name}` : name;
    const key = location.toLowerCase();
    if (names.has(key)) { limited = true; continue; }
    names.add(key);
    byUri.set(location, { id, path: name, text, ...(separateLayers && { layer: file.layer }) });
    bytes += size;
    for (const edge of index.out[id]) {
      if (!contextLinks.has(edge.kind) || ids.has(edge.target) || !studioSupports(index.files[edge.target])) continue;
      if (queue.length === maxFiles) { limited = true; break; }
      ids.add(edge.target);
      queue.push(edge.target);
    }
    const component = separateLayers ? `${file.layer}/${file.component}` : file.component;
    if (!includedComponents.has(component)) {
      includedComponents.add(component);
      const files = index.components.get(file.component) ?? [];
      const deployments = files.filter(candidate => index.files[candidate].kind === 'component');
      const deployment = deployments.find(candidate => index.files[candidate].layer === file.layer) ?? deployments[0];
      if (deployment !== undefined && !ids.has(deployment) && queue.length < maxFiles) {
        ids.add(deployment);
        queue.push(deployment);
      } else if (deployment !== undefined && !ids.has(deployment)) limited = true;
    }
  }
  const documents = [...byUri.values()].map(({ path, text, layer }) => ({ path, text, ...(separateLayers && { layer }) }));
  return { documents, entry: documents[0].path, ...(separateLayers && { entryLayer: documents[0].layer }), byUri, limited };
}
