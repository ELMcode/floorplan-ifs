import { createHash } from 'node:crypto';
import { comparableDeliveryTokens } from './delivery-operations.mjs';
import { readSource } from './index.mjs';
import { decode } from './parse.mjs';

const spellings = new Set(['ins', 'sql', 'plsql', 'plsvc', 'views', 'storage']);
const xmlModels = new Set(['entity', 'utility', 'report']);
const coreContract = new Set(['DEPENDENCY_LOST', 'OVERRIDE_BASE_MISSING', 'OVERRIDE_SIGNATURE_CHANGED',
  'REFERENCED_SIGNATURE_CHANGED', 'REFERENCED_MEMBER_MISSING']);
const unitKey = file => [file.component, file.kind, file.name.toUpperCase()].join(':');

async function pinnedSource(index, file) {
  const bytes = await readSource(index, file.id).catch(() => null);
  if (!bytes || createHash('sha256').update(bytes).digest('base64url') !== file.hash) return null;
  return decode(bytes);
}

function sameSqlLayout(before, after) {
  const old = comparableDeliveryTokens(before);
  const next = comparableDeliveryTokens(after);
  if (!old || !next || old.length !== next.length) return false;
  return old.every((token, i) => token.type === next[i].type && token.text === next[i].text &&
    (!i || (token.line > old[i - 1].endLine) === (next[i].line > next[i - 1].endLine)));
}

function xmlComments(source) {
  // Retain whitespace and text throughout the model outside comments and COMMENT_TEXT.
  return source.replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<COMMENT_TEXT(?:\s[^<>]*)?>[^<>]*<\/COMMENT_TEXT>/g,
      text => text.startsWith('<![CDATA[') ? text : text.startsWith('<!--') ? '' : text.replace(/>[^<>]*</, '><'));
}

function firstDifference(left, right) {
  const a = left.split(/\r?\n/), b = right.split(/\r?\n/);
  const i = a.findIndex((line, index) => b[index] !== line);
  return i < 0 ? Math.min(a.length, b.length) + 1 : i + 1;
}

async function lexicalEvidence(before, after, edit, original) {
  if (edit.status === 'removed' && original.kind === 'storage') {
    const source = await pinnedSource(before, original);
    const tokens = source === null ? null : comparableDeliveryTokens(source);
    if (tokens?.length === 3 && tokens[0].text === 'LAYER' && tokens[1].text === 'CUST' && tokens[2].text === ';') {
      return { state: 'empty-layer-placeholder', sourceLine: tokens[0].line,
        evidence: 'The removed storage source contains only the Cust layer declaration.' };
    }
  }
  if (edit.status !== 'modified' || (!spellings.has(original.kind) && !xmlModels.has(original.kind))) return null;
  const delivered = after.files[edit.after];
  const [old, next] = await Promise.all([pinnedSource(before, original), pinnedSource(after, delivered)]);
  if (old === null || next === null) return null;
  const equivalent = spellings.has(original.kind) ? sameSqlLayout(old, next) : xmlComments(old) === xmlComments(next);
  if (!equivalent) return null;
  const line = firstDifference(old, next);
  return { state: 'comment-or-format-only', sourceLine: Math.max(1, Math.min(line, original.lines)),
    newSourceLine: Math.max(1, Math.min(line, delivered.lines)),
    evidence: 'The pinned comparison found only comments or formatting changes. Recorded literals and script commands are unchanged.' };
}

function uniqueCompanion(edges, getFile, predicate) {
  const files = new Map();
  for (const edge of edges ?? []) {
    const file = getFile(edge);
    if (file && predicate(file, edge)) files.set(file.id, { file, edge });
  }
  return files.size === 1 ? files.values().next().value : null;
}

function companionEvidence(before, original, edit, retired, forecasts, targetCore) {
  if (edit.status !== 'removed' || !['utility', 'plsvc'].includes(original.kind)) return null;
  const sameUnit = item => item.component === original.component && item.name.toUpperCase() === original.name.toUpperCase();
  const companion = original.kind === 'utility'
    ? uniqueCompanion(before.out[original.id], edge => before.files[edge.target],
      (file, edge) => edge.kind === 'implementation' && file.kind === 'plsql' && file.layer === 'Cust' && sameUnit(file))
    : serviceOwner(before, original, sameUnit, retired, targetCore);
  if (!companion || !retired.has(companion.file.id)) return null;
  const relevant = forecasts.get(companion.file.id);
  if (!relevant) return null;
  const forecast = relevant.find(row => original.kind === 'utility' ?
    ['OVERRIDE_BASE_MISSING', 'OVERRIDE_SIGNATURE_CHANGED'].includes(row.code) : row.code === 'DEPENDENCY_LOST');
  if (!forecast) return null;
  return { state: 'companion-forecast',
    companion: { id: companion.file.id, path: companion.file.path, kind: companion.file.kind,
      line: forecast.oldCustLine, code: forecast.code },
    evidence: original.kind === 'utility'
      ? 'The retired utility implements a Cust unit whose PL/SQL overlay has a forecast about its inherited Core declaration.'
      : 'The retired service implementation belongs to a Cust projection and client that lost their Core counterparts. The client has a separate dependency forecast.' };
}

function serviceOwner(index, original, sameUnit, retired, targetCore) {
  const formerLayerIsAbsent = file => {
    const peer = uniqueCompanion(index.out[file.id], edge => index.files[edge.target],
      (item, edge) => edge.kind === 'layers' && item.layer === 'Core' && item.kind === file.kind && sameUnit(item));
    return peer && !targetCore.has(unitKey(peer.file));
  };
  const model = uniqueCompanion(index.incoming[original.id], edge => index.files[edge.source],
    (file, edge) => edge.kind === 'action-implementation' && file.kind === 'projection' && file.layer === 'Cust' && sameUnit(file));
  if (!model || !retired.has(model.file.id) || !formerLayerIsAbsent(model.file)) return null;
  const client = uniqueCompanion(index.incoming[model.file.id], edge => index.files[edge.source],
    (file, edge) => edge.kind === 'projection' && file.kind === 'client' && file.layer === 'Cust' && sameUnit(file));
  return client && formerLayerIsAbsent(client.file) ? client : null;
}

/** Adds delivered-source and companion evidence without adding independent forecasts. */
export async function classifyReplayEdits(before, after, replay) {
  const retired = new Set(replay.edits.filter(item => item.status === 'removed').map(item => item.before));
  const targetCore = new Set(after.files.filter(file => file.layer === 'Core').map(unitKey));
  const forecasts = new Map();
  for (const row of replay.rows) {
    if (row.oldCust === null || !coreContract.has(row.code)) continue;
    const items = forecasts.get(row.oldCust) ?? [];
    items.push(row);
    forecasts.set(row.oldCust, items);
  }
  for (const edit of replay.edits) {
    if (edit.state !== 'no-observed-link' || edit.before === null) continue;
    const original = before.files[edit.before];
    const evidence = await lexicalEvidence(before, after, edit, original) ?? companionEvidence(before, original, edit, retired, forecasts, targetCore);
    if (evidence) Object.assign(edit, evidence);
  }
  replay.editCounts = replay.edits.reduce((acc, edit) => {
    acc[edit.state] = (acc[edit.state] ?? 0) + 1;
    return acc;
  }, {});
}
