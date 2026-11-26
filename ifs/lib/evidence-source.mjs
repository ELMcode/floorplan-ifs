// Reports may originate on a different machine. Resolve only against indexed artifacts.
export function findReportedSources(index, reportedPath, component = '') {
  if (typeof reportedPath !== 'string' || reportedPath.length > 2048 || component.length > 128) return [];
  const parts = reportedPath.toLowerCase().replaceAll('\\', '/').split('/').filter(Boolean);
  if (!parts.length || parts.includes('..')) return [];
  const name = parts.at(-1);
  const matches = [];
  for (const file of index.files) {
    if (component && file.component.toLowerCase() !== component.toLowerCase()) continue;
    const local = file.path.toLowerCase();
    if (local.slice(local.lastIndexOf('/') + 1) !== name) continue;
    const path = local.split('/');
    const size = Math.min(path.length, parts.length);
    let same = 1;
    while (same < size && path.at(-1 - same) === parts.at(-1 - same)) same++;
    if (same !== size) continue;
    matches.push({ id: file.id, path: file.path, layer: file.layer, component: file.component, lines: file.lines });
  }
  return matches;
}
