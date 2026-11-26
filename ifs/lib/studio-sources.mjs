const extensions = new Set(['client', 'projection', 'fragment', 'entity', 'enumeration', 'plsql', 'plsvc', 'views', 'storage']);
const contextLinks = new Set(['layers', 'include', 'projection', 'entity', 'enumeration', 'implementation', 'implements-model', 'overrides']);
const implementationModels = new Map([
  ['plsql', new Set(['entity', 'utility', 'enumeration'])],
  ['plsvc', new Set(['projection', 'fragment'])],
  ['views', new Set(['entity', 'utility'])],
  ['storage', new Set(['entity', 'utility'])],
]);
export const studioSupports = file => extensions.has(file.kind);
export const studioReviewSupports = file => studioSupports(file) || file.kind === 'utility';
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
  let missingCompanion = false;
  let missingLayerCompanion = false;
  let missingDeployment = false;
  const { bytes: maxBytes, fileBytes: maxFileBytes, files: maxFiles } = studioContextLimits;
  function enqueue(id) {
    if (ids.has(id)) return;
    if (queue.length >= maxFiles) { limited = true; return; }
    ids.add(id);
    queue.push(id);
  }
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
    const related = index.components.get(file.component) ?? [];
    const models = separateLayers && implementationModels.get(file.kind);
    if (models) {
      const logicalName = file.name?.toUpperCase();
      const matches = related.filter(candidate => {
        const model = index.files[candidate];
        return logicalName && models.has(model.kind) && model.name?.toUpperCase() === logicalName;
      });
      const layerMatches = matches.filter(candidate => index.files[candidate].layer === file.layer);
      const companions = layerMatches.length || file.layer === 'Core' ? layerMatches :
        matches.filter(candidate => index.files[candidate].layer === 'Core');
      if (companions.length === 1) enqueue(companions[0]);
      else missingCompanion = true;
      if (file.layer === 'Cust' && !layerMatches.length && companions.length) missingLayerCompanion = true;
      if (!related.some(candidate => {
        const context = index.files[candidate];
        return context.kind === 'component' && (context.layer === file.layer || context.layer === 'Core');
      })) missingDeployment = true;
    }
    const component = separateLayers ? `${file.layer}/${file.component}` : file.component;
    if (separateLayers && !includedComponents.has(component)) {
      includedComponents.add(component);
      const deployment = related.find(candidate => {
        const context = index.files[candidate];
        return context.kind === 'component' && context.layer === file.layer;
      }) ?? related.find(candidate => index.files[candidate].kind === 'component' && index.files[candidate].layer === 'Core');
      if (deployment !== undefined) enqueue(deployment);
    }
    for (const edge of index.out[id]) {
      const supports = separateLayers ? studioReviewSupports : studioSupports;
      if (contextLinks.has(edge.kind) && supports(index.files[edge.target])) enqueue(edge.target);
    }
    if (!separateLayers && !includedComponents.has(component)) {
      includedComponents.add(component);
      const deployments = related.filter(candidate => index.files[candidate].kind === 'component');
      const deployment = deployments.find(candidate => index.files[candidate].layer === file.layer) ?? deployments[0];
      if (deployment !== undefined) enqueue(deployment);
    }
  }
  const documents = [...byUri.values()].map(({ path, text, layer }) => ({ path, text, ...(separateLayers && { layer }) }));
  return { documents, entry: documents[0].path,
    ...(separateLayers && { entryLayer: documents[0].layer, missingCompanion, missingLayerCompanion, missingDeployment }),
    byUri, limited: limited || missingCompanion || missingLayerCompanion || missingDeployment };
}
