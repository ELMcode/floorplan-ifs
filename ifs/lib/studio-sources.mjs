const extensions = new Set(['client', 'projection', 'fragment', 'entity', 'enumeration', 'plsql', 'plsvc', 'views', 'storage']);
const contextLinks = new Set(['layers', 'include', 'projection', 'entity', 'enumeration', 'implementation', 'implements-model', 'overrides']);
export const studioSupports = file => extensions.has(file.kind);

export async function studioSources(index, entry, load) {
  const ids = new Set([entry]);
  const queue = [entry];
  const byUri = new Map();
  const names = new Set();
  const includedComponents = new Set();
  let bytes = 0;
  let limited = false;
  const maxBytes = 3 * 1024 * 1024;
  const maxFileBytes = 2 * 1024 * 1024;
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
    const key = name.toLowerCase();
    if (names.has(key)) { limited = true; continue; }
    names.add(key);
    byUri.set(name, { id, path: name, text });
    bytes += size;
    for (const edge of index.out[id]) {
      if (!contextLinks.has(edge.kind) || ids.has(edge.target) || !studioSupports(index.files[edge.target])) continue;
      if (queue.length === 32) { limited = true; break; }
      ids.add(edge.target);
      queue.push(edge.target);
    }
    if (!includedComponents.has(file.component)) {
      includedComponents.add(file.component);
      const files = index.components.get(file.component) ?? [];
      const deployments = files.filter(candidate => index.files[candidate].kind === 'component');
      const deployment = deployments.find(candidate => index.files[candidate].layer === file.layer) ?? deployments[0];
      if (deployment !== undefined && !ids.has(deployment) && queue.length < 32) {
        ids.add(deployment);
        queue.push(deployment);
      }
    }
  }
  const documents = [...byUri.values()].map(({ path, text }) => ({ path, text }));
  return { documents, entry: documents[0].path, byUri, limited };
}
