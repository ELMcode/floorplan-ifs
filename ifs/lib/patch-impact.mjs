import { createHash } from 'node:crypto';
import { readSource } from './index.mjs';
import { decode, keyForMember, semanticText } from './parse.mjs';

const start = /^\s*\$(TEXT)?SEARCH\b/i;
const finish = /^\s*\$(?:TEXT)?(?:REPLACE|APPEND|PREPEND|END)\b/i;

function patchAnchors(lines, member) {
  const anchors = [];
  let item;
  for (let i = member.line - 1; i < member.endLine && i < lines.length; i++) {
    const begin = start.exec(lines[i]);
    if (begin) item = { text: [], fragments: Boolean(begin[1]), line: i + 1 };
    else if (item && finish.test(lines[i])) {
      const pattern = semanticText(item.text.join('\n'));
      if (pattern) anchors.push({ ...item, pattern });
      item = undefined;
    } else if (item) item.text.push(lines[i]);
  }
  return anchors;
}

function numberOfMatches(code, text) {
  let count = 0, index = 0;
  while (count < 2 && (index = code.indexOf(text, index)) !== -1) {
    count++;
    index += text.length;
  }
  return count;
}

function identity(f) {
  return [f.layer, f.component, f.kind, f.name.toUpperCase()].join(':');
}

function uniqueFiles(index) {
  const entries = new Map();
  for (const file of index.files) {
    const key = identity(file);
    entries.set(key, entries.has(key) ? null : file);
  }
  return entries;
}

function inheritedMember(index, file, member) {
  if (!file || !member) return null;
  const edge = index.out[file.id].find(e => e.kind === 'overrides' && e.sourceMember === keyForMember(member));
  if (!edge) return null;
  const artifact = index.files[edge.target];
  const target = artifact.members.find(item => keyForMember(item) === edge.targetMember);
  return target?.endLine ? { artifact, member: target } : null;
}

export async function inspectPatchAnchors(before, after) {
  const previous = uniqueFiles(before);
  const sources = new Map();
  const lines = async (index, artifact) => {
    const key = index.label + ':' + artifact.id;
    if (!sources.has(key)) {
      const bytes = await readSource(index, artifact.id);
      if (!bytes || createHash('sha256').update(bytes).digest('base64url') !== artifact.hash) {
        throw Object.assign(new Error('The source index changed during patch analysis.'), { code: 'SOURCE_CHANGED' });
      }
      sources.set(key, decode(bytes).split(/\r?\n/));
    }
    return sources.get(key);
  };
  const findings = [];
  for (const current of after.files) {
    if (current.layer !== 'Cust' || !current.members.some(m => m.searchPatch)) continue;
    const old = previous.get(identity(current));
    if (!old) continue;
    for (const member of current.members.filter(m => m.searchPatch)) {
      const prior = old.members.filter(m => m.kind === member.kind && m.name.toUpperCase() === member.name.toUpperCase());
      const oldMember = prior.find(m => m.signature === member.signature) ?? (prior.length === 1 ? prior[0] : null);
      const base = inheritedMember(before, old, oldMember);
      const next = inheritedMember(after, current, member);
      if (!base || !next || base.member.fingerprint === next.member.fingerprint) continue;
      const input = await lines(after, current);
      const oldInput = await lines(before, base.artifact);
      const newInput = await lines(after, next.artifact);
      const oldBody = semanticText(oldInput.slice(base.member.line - 1, base.member.endLine).join('\n'));
      const newBody = semanticText(newInput.slice(next.member.line - 1, next.member.endLine).join('\n'));
      for (const anchor of patchAnchors(input, member)) {
        if (numberOfMatches(oldBody, anchor.pattern) !== 1) continue;
        const found = numberOfMatches(newBody, anchor.pattern);
        if (found === 1) continue;
        findings.push({ code: 'SEARCH_ANCHOR_LOST', reason: found ?
          'A search patch matched once in the baseline routine and matches more than once in the target.' :
          'A search patch matched the baseline routine and no longer has the same anchor in the target.',
          member: member.name, id: current.id, file: current.name, kind: current.kind,
          component: current.component, layer: current.layer, line: anchor.line, before: base.artifact.id,
          after: next.artifact.id, beforeLine: base.member.line, afterLine: next.member.line });
      }
    }
  }
  return findings;
}
