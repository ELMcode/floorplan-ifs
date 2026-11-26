import { createHash } from 'node:crypto';
import { readSource } from './index.mjs';
import { decode } from './parse.mjs';
import { projectionContract } from './projection-contract.mjs';
import { invalidWorkbook, readApiDiffWorkbook } from './api-diff-workbook.mjs';
export { API_DIFF_MAX_BYTES } from './api-diff-workbook.mjs';

const required = ['API Name', 'Previous Path', 'Previous HTTP Method', 'Category of the Change'];
const methods = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']);
const maxExamples = 8, maxEvidence = 16, maxApis = 256;

function release(value, defaultRelease = '') {
  let text = String(value ?? '').trim().toUpperCase();
  const numeric = /^(\d{2})\.([12])(?:\.(\d{1,3}))?$/.exec(text);
  if (numeric) text = numeric[1] + 'R' + numeric[2] + ' SU' + (numeric[3] ?? 0);
  if (defaultRelease && /^(?:GA|SU|SERVICE UPDATE)/.test(text)) text = defaultRelease + ' ' + text;
  const match = /^(\d\d)R([12])(?:\s*(?:GA|(?:SU|SERVICE\s+UPDATE)\s*(\d{1,3})))?$/.exec(text);
  if (!match) throw invalidWorkbook('Use a release in YYR1 or YYR2 format, optionally followed by GA or SU and its number.');
  const base = match[1] + 'R' + match[2], su = Number(match[3] ?? 0);
  return { base, label: base + ' ' + (su ? 'SU' + su : 'GA'), order: (Number(match[1]) * 2 + Number(match[2])) * 1000 + su };
}

function range(from, to) {
  const before = from ? release(from) : null, after = to ? release(to) : null;
  if (before && after && before.order >= after.order) throw invalidWorkbook('The target release must follow the starting release.');
  return { before, after };
}

const location = (file, kind, name, line) => ({ id:file.id, path:file.path, component:file.component, layer:file.layer, kind, name, line });

async function sourceModels(index) {
  const models = new Map();
  let unreadableFiles = 0;
  for (const file of index.files) {
    if (file.layer !== 'Cust' || !['projection', 'client'].includes(file.kind)) continue;
    let source;
    try {
      const bytes = await readSource(index, file.id);
      if (createHash('sha256').update(bytes).digest('base64url') !== file.hash) { unreadableFiles++; continue; }
      source = decode(bytes);
    } catch { unreadableFiles++; continue; }
    let projection, line;
    const endpoints = [];
    if (file.kind === 'projection') {
      const contract = projectionContract(file, source);
      if (!contract) continue;
      projection = contract.name;
      line = file.line;
      for (const set of contract.sets) endpoints.push([set.name, location(file, 'entityset', set.name, set.line)]);
    } else {
      // Explicit declarations survive unresolved and ambiguous Core edges as diagnostics.
      const declared = [...index.out[file.id], ...index.issues[file.id]].find(ref => ref.kind === 'projection' && !ref.inferred);
      if (!declared) continue;
      projection = declared.name;
      line = declared.line;
      const lines = source.split(/\r?\n/);
      for (const member of file.members) {
        if (member.kind !== 'page' || member.depth !== 0) continue;
        const definition = lines.slice(member.line - 1, member.line + 3).join('\n');
        const binding = /^\s*page\s+([A-Za-z]\w*)\s+using\s+([A-Za-z]\w*)\s*[;{]/i.exec(definition);
        if (binding?.[1] === member.name) endpoints.push([binding[2], location(file, 'page', member.name, member.line)]);
      }
    }
    const key = projection.toUpperCase();
    if (!models.has(key)) models.set(key, { sources:[], endpoints:new Map() });
    const model = models.get(key);
    model.sources.push(location(file, file.kind, projection, line));
    for (const [name, entry] of endpoints) {
      if (!model.endpoints.has(name)) model.endpoints.set(name, []);
      model.endpoints.get(name).push(entry);
    }
  }
  return {models, unreadableFiles};
}

// A matched root set or page binding identifies a source location worth
// inspecting. Neither that association nor a projection name proves an HTTP call.
export async function analyzeApiDiffReport(bytes, index, { from, to } = {}) {
  const { before, after } = range(from, to);
  const { models, unreadableFiles } = await sourceModels(index);
  const sections = [], matches = new Map(), headers = new Set(), sheets = new Set();
  const summary = {totalRows:0, includedRows:0, excludedRows:0, partialRows:0, projectionRows:0, endpointRows:0, matchedApis:0, unreadableFiles};
  let limited = false;
  await readApiDiffWorkbook(bytes, sheet => {
    sheets.add(sheet);
    let section, columns;
    return (row, cells) => {
      // The official titles precede each header, including sections with no changes.
      const title = cells.size <= 2 && [...cells.values()].find(value => /^API (?:breaking )?changes between /i.test(value));
      if (title) {
        const bounds = /^API (?:breaking )?changes between (.+?)\s+and\s+(.+)$/i.exec(title);
        if (!bounds) throw invalidWorkbook('An API changes section has unreadable release bounds.');
        const start = release(bounds[1]), end = release(bounds[2], start.base);
        if (start.order >= end.order) throw invalidWorkbook('An API changes section has reversed release bounds.');
        if (sections.length >= 1024) throw invalidWorkbook('The workbook has too many API changes sections.');
        const included = (!before || before.order < end.order) && (!after || start.order < after.order);
        const partial = Boolean(included && ((before && before.order > start.order) || (after && after.order < end.order)));
        section = {sheet, from:start.label, to:end.label, included, partial, rows:0};
        sections.push(section);
        columns = null;
        return;
      }
      if ([...cells.values()].includes('API Name') && [...cells.values()].includes('Previous Path')) {
        columns = new Map([...cells].map(([col, value]) => [value, col]));
        if (!section || !required.every(label => columns.has(label))) throw invalidWorkbook('An API changes header is missing its release section or required columns.');
        headers.add(section);
        return;
      }
      if (!columns) return;
      const get = label => cells.get(columns.get(label)) ?? '';
      const api = get('API Name'), path = get('Previous Path'), method = get('Previous HTTP Method').toUpperCase();
      if (!api || !path || !methods.has(method)) return;
      section.rows++;
      summary.totalRows++;
      if (!section.included) { summary.excludedRows++; return; }
      summary.includedRows++;
      if (section.partial) summary.partialRows++;
      const key = api.toUpperCase(), model = models.get(key);
      if (!model) return;
      summary.projectionRows++;
      const root = /^\/([A-Za-z]\w*)(?=[(/]|$)/.exec(path)?.[1];
      const evidence = model.endpoints.get(root) ?? [];
      if (evidence.length) summary.endpointRows++;
      let match = matches.get(key);
      if (!match) {
        match = {api, rows:0, partialRows:0, endpointRows:0, sources:model.sources.slice(0, maxEvidence), examples:[]};
        matches.set(key, match);
        if (model.sources.length > maxEvidence) limited = true;
      }
      match.rows++;
      if (section.partial) match.partialRows++;
      if (evidence.length) match.endpointRows++;
      // Reserve room for stronger source evidence if it occurs late in a large sheet.
      const position = match.examples.length < maxExamples ? match.examples.length :
        evidence.length ? match.examples.findIndex(example => !example.evidence.length) : -1;
      if (match.rows > maxExamples || evidence.length > maxEvidence) limited = true;
      if (position >= 0) {
        const details = get('Details'), category = get('Category of the Change');
        const clip = (value, size) => value.length > size ? value.slice(0, size - 1) + '…' : value;
        match.examples[position] = {sheet, row, from:section.from, to:section.to, partial:section.partial, method,
          path:clip(path, 2048), category:clip(category, 160), details:clip(details, 768), evidence:evidence.slice(0, maxEvidence)};
        if (details.length > 768 || path.length > 2048 || category.length > 160) limited = true;
      }
    };
  });
  if (new Set(sections.map(section => section.sheet)).size !== sheets.size || headers.size !== sections.length) {
    throw invalidWorkbook('Each API changes sheet needs a recognized release section and column header.');
  }
  summary.matchedApis = matches.size;
  const sorted = [...matches.values()].sort((a, b) => b.endpointRows - a.endpointRows || b.rows - a.rows || a.api.localeCompare(b.api, 'en'));
  const shown = [];
  let bytesLeft = 4 * 1024 * 1024;
  for (const match of sorted.slice(0, maxApis)) {
    bytesLeft -= Buffer.byteLength(JSON.stringify(match));
    if (bytesLeft < 0) break;
    shown.push(match);
  }
  return { sections, summary, matches:shown, limited:limited || shown.length < sorted.length };
}
