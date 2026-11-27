// Search only verified indexed artifacts. The selected component changes the order, not the search boundary.
export async function findRepositoryLiteral(index, value, { readSource, signal, local, scope }) {
  const needle = value.trim().toLowerCase();
  if (needle.length < 3 || needle.length > 120 || /[\r\n]/.test(needle)) throw new Error('Enter a single phrase of 3–120 characters.');
  const folderPrefix = scope.folder && scope.folder.toLowerCase() + '/';
  const preferred = file => file.id === scope.id || scope.files?.includes(file.id) ||
    (scope.component && file.component === scope.component) || (folderPrefix && file.path.toLowerCase().startsWith(folderPrefix));
  const files = [...index.files.filter(preferred), ...index.files.filter(file => !preferred(file))];
  const evidence = [], notes = [], matches = new Set();
  let inspectedSources = 0, skipped = 0, omittedLines = false;
  for (let i = 0; i < files.length && evidence.length < 16; i += 6) {
    signal.throwIfAborted();
    const batch = files.slice(i, i + 6);
    const results = await Promise.all(batch.map(async file => {
      if ((file.stamp?.size ?? file.bytes ?? 0) > 2 * 1024 * 1024) return null;
      const text = await readSource(index, file.id);
      if (text === null) return null;
      if (!text.toLowerCase().includes(needle)) return [];
      const rows = [], lines = text.split(/\r?\n/);
      for (let n = 0; n < lines.length; n++) {
        const pos = lines[n].toLowerCase().indexOf(needle);
        if (pos < 0) continue;
        if (rows.length === 2) { omittedLines = true; break; }
        rows.push({ artifact: file.id, line: n + 1, kind: 'literal', file: file.path.split('/').at(-1),
          component: file.component, layer: file.layer, path: file.path,
          text: local ? 'Source match: ' + lines[n].slice(Math.max(0, pos - 80), pos + needle.length + 120).trim() : 'Verified literal match in indexed source' });
      }
      return rows;
    }));
    signal.throwIfAborted();
    for (const rows of results) {
      inspectedSources++;
      if (!rows) { skipped++; continue; }
      if (rows.length) matches.add(rows[0].artifact);
      for (const row of rows) {
        if (evidence.length === 16) { omittedLines = true; break; }
        evidence.push({ ...row, ref: 'E' + (evidence.length + 1) });
      }
    }
  }
  if (matches.size) notes.push('Literal search returns up to two matching lines per file and sixteen locations in total.');
  if (inspectedSources < files.length) notes.push('Literal search stopped after ' + inspectedSources + ' of ' + files.length + ' indexed files.');
  if (skipped) notes.push(skipped + ' indexed files were unavailable or exceeded 2 MiB.');
  return { scope, evidence, coverage: { indexedFiles: files.length, matchedFiles: matches.size, inspectedSources,
    limited: Boolean(skipped || omittedLines || inspectedSources < files.length), notes } };
}
