// The index supplies declaration scope and line. Read the spelling of the bound
// type from the indexed source because member signatures normalize case.
export function projectionContract(file, source) {
  if (file.kind !== 'projection' || typeof source !== 'string') return;
  const lines = source.split(/\r?\n/);
  const heading = /^\s*projection\s+([A-Za-z]\w*)\s*;/i.exec(lines.slice(file.line - 1, file.line + 2).join('\n'));
  if (heading?.[1] !== file.name) return;
  const sets = [];
  for (const member of file.members) {
    if (member.kind !== 'entityset' || member.depth !== 0) continue;
    const declaration = lines.slice(member.line - 1, member.line + 3).join('\n');
    const binding = /^\s*entityset\s+([A-Za-z]\w*)\s+for\s+([A-Za-z]\w*)\s*[;{]/i.exec(declaration);
    sets.push({ name: member.name, line: member.line, ...(binding?.[1] === member.name && { type: binding[2] }) });
  }
  return { name: heading[1], sets };
}
