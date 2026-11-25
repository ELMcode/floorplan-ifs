import { createHash } from 'node:crypto';
import { readSource } from './index.mjs';
import { decode } from './parse.mjs';
import { studioTarget } from './studio-engine.mjs';

const isCustCdb = file => file.layer === 'Cust' && file.kind === 'cdb';
const unit = file => file.component + ':' + file.name.toUpperCase();

function group(files) {
  const units = new Map();
  for (const file of files) {
    const name = unit(file);
    if (!units.has(name)) units.set(name, []);
    units.get(name).push(file);
  }
  return units;
}

function targetName(release) {
  const target = studioTarget(release)?.slice(0, 4);
  if (!target) return undefined;
  const year = Number(target.slice(0, 2));
  return year > 25 || target === '25R2' ? target : undefined;
}

function firstSubstantiveLine(source) {
  const trivia = /\s+|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/y;
  // SQL*Plus presentation commands may contain comment delimiters as display text.
  const presentation = /(?:REM(?:ARK)?|PROMPT|SET[ \t]+(?:ECHO|FEEDBACK|HEADING|LINESIZE|PAGESIZE|SERVEROUTPUT|TERMOUT|TIMING|TRIMSPOOL|VERIFY))(?=[ \t\r\n]|$)[^\r\n]*|\/[ \t]*(?=--|\r|\n|$)/iy;
  let at = 0;
  while (at < source.length) {
    trivia.lastIndex = presentation.lastIndex = at;
    if (trivia.test(source)) at = trivia.lastIndex;
    else if (presentation.test(source)) at = presentation.lastIndex;
    else return 1 + (source.slice(0, at).match(/\n/g)?.length ?? 0);
  }
  return null;
}

async function inspectBaseline(baseline, file) {
  let bytes;
  try {
    bytes = await readSource(baseline, file.id);
  } catch (error) {
    return { inspection: error.code === 'SOURCE_CHANGED' ? 'source-changed' : 'unreadable', line: file.line };
  }
  if (!bytes) return { inspection: 'unreadable', line: file.line };
  if (createHash('sha256').update(bytes).digest('base64url') !== file.hash) return { inspection: 'source-changed', line: file.line };
  const line = firstSubstantiveLine(decode(bytes));
  return line === null ? { inspection: 'empty' } : { inspection: 'substantive', line };
}

function deliveredState(file, previous, byPath, byUnit, available) {
  if (!available) return { status: 'unavailable' };
  const exact = byPath.get(file.path);
  if (exact) return { file: exact, status: exact.hash === file.hash ? 'retained' : 'modified' };
  const matches = byUnit.get(unit(file)) ?? [];
  if (!matches.length) return { status: 'removed' };
  if (matches.length !== 1 || previous.get(unit(file)).length !== 1) return { status: 'ambiguous' };
  return { file: matches[0], status: matches[0].hash === file.hash ? 'moved' : 'modified' };
}

export async function inspectDeliveryContinuity(baseline, delivered, release) {
  const target = targetName(release);
  if (!target) return null;
  const oldFiles = baseline.files.filter(isCustCdb);
  const newFiles = delivered.files.filter(isCustCdb);
  const previous = group(oldFiles);
  const byUnit = group(newFiles);
  const byPath = new Map(newFiles.map(file => [file.path, file]));
  const counts = {};
  const rows = [];
  let substantive = 0, empty = 0, incomplete = 0;
  for (const file of oldFiles) {
    const { inspection, line } = await inspectBaseline(baseline, file);
    if (inspection === 'empty') { empty++; continue; }
    if (inspection === 'substantive') substantive++;
    else incomplete++;
    const { file: actual, status } = deliveredState(file, previous, byPath, byUnit, Boolean(delivered.roots?.Cust));
    counts[status] = (counts[status] ?? 0) + 1;
    rows.push({ name: file.name, component: file.component, path: file.path, kind: file.kind, line,
      inspection, status, oldCust: file.id, oldCustLine: line, newCust: actual?.id ?? null,
      newCustLine: inspection === 'substantive' && actual?.hash === file.hash ? line : null,
      newPath: actual?.path ?? null });
  }
  return { target, scanned: oldFiles.length, substantive, empty, incomplete, counts, rows };
}
