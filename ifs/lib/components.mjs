import { componentSummary } from './queries.mjs';

function componentDescription(source) {
  let componentName = false;
  for (const line of (source ?? '').split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (section) componentName = section[1].trim().toLowerCase() === 'componentname';
    else if (componentName) {
      const description = /^\s*description\s*=\s*(.+?)\s*$/i.exec(line);
      if (description) return description[1].slice(0, 500);
    }
  }
  return '';
}

export async function componentDirectory(index, load) {
  const referenced = new Set();
  for (const file of index.files) if (file.layer === 'Cust') {
    for (const edge of index.out[file.id]) {
      if (edge.kind !== 'component' && !edge.inferred) referenced.add(index.files[edge.target].component);
    }
  }
  const entries = componentSummary(index);
  for (const item of entries) {
    item.group = !item.core ? 'cust' : item.cust ? 'customized' : referenced.has(item.name) ? 'linked' : 'core';
    const descriptors = index.components.get(item.name).map(id => index.files[id]).filter(file => file.kind === 'component');
    // A partial Cust descriptor may leave the display name to Core.
    for (const layer of ['Cust', 'Core']) {
      const candidates = descriptors.filter(file => file.layer === layer);
      if (candidates.length !== 1) continue;
      item.description = componentDescription(await load(index, candidates[0].id));
      if (item.description) break;
    }
  }
  return entries;
}
