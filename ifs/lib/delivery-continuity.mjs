import { createHash } from 'node:crypto';
import { readSource } from './index.mjs';
import { dbName, decode } from './parse.mjs';
import { extractOracleModel } from './oracle-model.mjs';
import { studioTarget } from './studio-engine.mjs';
import { continuitySourceKinds, extractDeliveryOperations } from './delivery-operations.mjs';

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

async function inspectSource(index, file) {
  let bytes;
  try {
    bytes = await readSource(index, file.id);
  } catch (error) {
    return { inspection: error.code === 'SOURCE_CHANGED' ? 'source-changed' : 'unreadable', line: file.line };
  }
  if (!bytes) return { inspection: 'unreadable', line: file.line };
  if (createHash('sha256').update(bytes).digest('base64url') !== file.hash) return { inspection: 'source-changed', line: file.line };
  return { source: decode(bytes) };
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

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sourceLocation = (file, operation) => ({ id: file.id, path: file.path, layer: file.layer, kind: file.kind,
  line: operation.line, endLine: operation.endLine, form: operation.sourceForm, contextDependent: operation.contextDependent });
const samePath = (left, right) => left.layer === right.layer && left.path === right.path;
const columnKey = item => JSON.stringify([item.table, item.column]);
const keyShape = item => JSON.stringify([item.table, item.type, item.columns]);

function collect(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

function entitySchema(file, source, anchors) {
  const model = extractOracleModel(source, file);
  if (!model?.attributes?.length) return {};
  const table = model.relations.find(relation => relation.kind === 'table')?.name;
  if (!table || !anchors.has(table)) return {};
  const fields = model.attributes.filter(attribute => !attribute.derived);
  const columns = fields.map(attribute => ({ table, column: attribute.column,
    datatype: attribute.tableType ?? attribute.type, line: attribute.line, endLine: attribute.line, sourceForm: 'entity model' }));
  const key = fields.filter(attribute => attribute.primary);
  return { columns, keys: key.length ? [{ table, columns: key.map(attribute => attribute.column), type: 'primary-key',
    line: key[0].line, endLine: key.at(-1).line, sourceForm: 'entity model' }] : [] };
}

async function scanOccurrences(index, { wanted, shapes, wantedColumns, wantedKeys, anchors }, onProgress) {
  const result = { exact: new Map(), related: new Map(), columns: new Map(), keys: new Map(), inspected: 0, unreadable: 0, truncated: 0 };
  const files = index.files.filter(file => continuitySourceKinds.has(file.kind) || ((wantedColumns.size || wantedKeys.size) && file.kind === 'entity'));
  const needles = [...anchors].flatMap(anchor => [escape(anchor), ...(anchor.includes('"') ? [escape(anchor.replaceAll('"', '""'))] : [])]);
  const filter = new RegExp(needles.join('|'), 'i');
  function recordSchema(file, parsed) {
    for (const column of parsed.columns ?? []) if (wantedColumns.has(columnKey(column))) {
      collect(result.columns, columnKey(column), { ...sourceLocation(file, column), datatype: column.datatype });
    }
    for (const key of parsed.keys ?? []) if (wantedKeys.has(keyShape(key))) {
      collect(result.keys, keyShape(key), { ...sourceLocation(file, key), name: key.name });
    }
  }
  for (let offset = 0; offset < files.length; offset += 32) {
    await Promise.all(files.slice(offset, offset + 32).map(async file => {
      const evidence = await inspectSource(index, file);
      if (evidence.source === undefined) { result.unreadable++; return; }
      result.inspected++;
      if (!filter.test(evidence.source) && !(file.kind === 'entity' && anchors.has(dbName(file.name) + '_TAB'))) return;
      if (file.kind === 'entity') {
        recordSchema(file, entitySchema(file, evidence.source, anchors));
        return;
      }
      const parsed = extractDeliveryOperations(evidence.source, { kind: file.kind,
        accepts: operation => anchors.has(operation.anchor.toUpperCase()) });
      if (parsed.truncated) result.truncated++;
      for (const operation of parsed.operations) {
        if (wanted.has(operation.signature)) collect(result.exact, operation.signature, sourceLocation(file, operation));
        if (operation.shape && shapes.has(operation.shape)) collect(result.related, operation.shape,
          { ...sourceLocation(file, operation), signature: operation.signature });
      }
      recordSchema(file, parsed);
    }));
    if (!(offset % 1024)) onProgress(Math.min(offset + 32, files.length), files.length);
  }
  const ordered = (left, right) => left.id - right.id || left.line - right.line;
  for (const collection of [result.exact, result.related, result.columns, result.keys]) for (const values of collection.values()) values.sort(ordered);
  return result;
}

function typeMatch(expected, observed) {
  if (!observed?.family) return 'column-name';
  if (expected.signature === observed.signature) return 'same-declared-sql-type';
  if (expected.family !== observed.family || (expected.length && observed.length && expected.length !== observed.length)) {
    return 'different-captured-type';
  }
  return expected.length && observed.length ? 'same-type-family-and-length' : 'same-type-family';
}

function schemaWitnesses(key, baseline, delivered, compare, before, file, maximum) {
  const previousMatches = baseline.get(key) ?? [];
  return (delivered.get(key) ?? []).map(item => {
    const sameArtifact = previousMatches.filter(prior => samePath(prior, item));
    const previous = sameArtifact[0];
    const timing = previous ? 'present-at-same-path' : before.unreadable || before.truncated ? 'baseline-incomplete' : 'new-at-path';
    const earlierElsewhere = previousMatches.filter(prior => prior.id !== file.id && !samePath(prior, item));
    return { ...item, timing, comparison: compare(item), ...(previous ? { previous,
      previousComparison: sameArtifact.length === 1 ? compare(previous) : undefined } : {}),
      ...(earlierElsewhere.length ? { earlierElsewhere: earlierElsewhere.slice(0, maximum), earlierElsewhereCount: earlierElsewhere.length } : {}) };
  });
}

const newLocation = item => item.timing === 'new-at-path';
const prioritizedLocations = (items, maximum) => items.sort((left, right) => Number(newLocation(right)) - Number(newLocation(left))).slice(0, maximum);

function summarizeOperations(file, parsed, before, after, maximum) {
  let exact = 0, newLocations = 0, priorLocations = 0, candidateLocations = 0, schemaLocations = 0, newSchemaLocations = 0;
  let evidenceGroups = 0, locationLimit = false;
  const samples = [[], [], []];
  for (const operation of parsed.operations) {
    const baseline = before.exact.get(operation.signature) ?? [];
    const matches = (after.exact.get(operation.signature) ?? []).map(match => {
      const previous = baseline.find(candidate => samePath(candidate, match));
      const timing = previous ? 'present-at-same-path' : before.unreadable || before.truncated ? 'baseline-incomplete' : 'new-at-path';
      return { ...match, timing, ...(previous ? { previous } : {}) };
    });
    const candidates = (after.related.get(operation.shape) ?? []).filter(match => match.signature !== operation.signature);
    const column = operation.column;
    const key = operation.key;
    const schema = column ? schemaWitnesses(columnKey(column), before.columns, after.columns, item => typeMatch(column.datatype, item.datatype),
      before, file, maximum) : key ? schemaWitnesses(keyShape(key), before.keys, after.keys, item => item.name === key.name ? 'same-key-name-and-columns' :
      item.form === 'entity model' ? 'same-model-key-columns' : 'same-key-columns', before, file, maximum) : [];
    const newStatement = matches.some(newLocation);
    const newSchema = schema.some(newLocation);
    if (matches.length) exact++;
    if (newStatement) newLocations++;
    if (matches.some(match => match.timing === 'present-at-same-path')) priorLocations++;
    if (candidates.length) candidateLocations++;
    if (schema.length) schemaLocations++;
    if (newSchema) newSchemaLocations++;
    if (!(matches.length || candidates.length || schema.length)) continue;
    evidenceGroups++;
    const bucket = samples[newStatement ? 0 : newSchema ? 1 : 2];
    if (bucket.length >= maximum) continue;
    const baselineElsewhere = baseline.filter(item => item.id !== file.id && !matches.some(target => samePath(item, target)));
    locationLimit ||= matches.length > maximum || candidates.length > maximum || schema.length > maximum ||
      baselineElsewhere.length > maximum || schema.some(item => item.earlierElsewhereCount > maximum);
    bucket.push({
      kind: operation.kind, line: operation.line, endLine: operation.endLine, form: operation.sourceForm,
      contextDependent: operation.contextDependent, matches: prioritizedLocations(matches, maximum), matchCount: matches.length,
      baselineElsewhere: baselineElsewhere.slice(0, maximum),
      candidates: candidates.slice(0, maximum).map(({ signature, ...candidate }) => candidate), candidateCount: candidates.length,
      ...(schema.length ? { schema: prioritizedLocations(schema, maximum), schemaCount: schema.length } : {}),
    });
  }
  const total = parsed.operations.length;
  const evidence = samples.flat().slice(0, maximum);
  const classification = !total ? 'manual' : exact === total && !parsed.unresolved && !parsed.truncated ? 'all-captured' : exact ? 'some-captured' :
    schemaLocations ? 'schema-evidence' : candidateLocations ? 'related-sql' : after.unreadable || after.truncated ? 'target-incomplete' : 'no-match';
  return { classification, total, exact, newLocations, priorLocations, candidateLocations, schemaLocations, newSchemaLocations, unresolved: parsed.unresolved,
    setupCalls: parsed.setupCalls, truncated: parsed.truncated, evidence, evidenceLimited: evidenceGroups > maximum || locationLimit };
}

export async function inspectDeliveryContinuity(baseline, delivered, release, { baselineIds, maxEvidence = 8,
  onProgress = () => {} } = {}) {
  const target = targetName(release);
  if (!target) return null;
  const oldFiles = baseline.files.filter(file => isCustCdb(file) && (!baselineIds || baselineIds.has(file.id)));
  const newFiles = delivered.files.filter(isCustCdb);
  const previous = group(oldFiles);
  const byUnit = group(newFiles);
  const byPath = new Map(newFiles.map(file => [file.path, file]));
  const counts = {};
  const rows = [];
  const toCompare = [];
  let substantive = 0, empty = 0, incomplete = 0;
  for (const file of oldFiles) {
    const read = await inspectSource(baseline, file);
    const line = read.source === undefined ? read.line : firstSubstantiveLine(read.source);
    const inspection = read.inspection ?? (line === null ? 'empty' : 'substantive');
    if (inspection === 'empty') { empty++; continue; }
    if (inspection === 'substantive') substantive++;
    else incomplete++;
    const { file: actual, status } = deliveredState(file, previous, byPath, byUnit, Boolean(delivered.roots?.Cust));
    counts[status] = (counts[status] ?? 0) + 1;
    const row = { name: file.name, component: file.component, path: file.path, kind: file.kind, line,
      inspection, status, oldCust: file.id, oldCustLine: line, newCust: actual?.id ?? null,
      newCustLine: inspection === 'substantive' && actual?.hash === file.hash ? line : null,
      newPath: actual?.path ?? null };
    rows.push(row);
    if (inspection === 'substantive' && ['removed', 'modified', 'ambiguous'].includes(status)) {
      toCompare.push({ file, row, parsed: extractDeliveryOperations(read.source) });
    }
  }
  const operations = toCompare.flatMap(entry => entry.parsed.operations);
  let operationCoverage;
  if (operations.length) {
    const wanted = new Set(operations.map(operation => operation.signature));
    const shapes = new Set(operations.map(operation => operation.shape).filter(Boolean));
    const wantedColumns = new Set(operations.filter(operation => operation.column).map(operation => columnKey(operation.column)));
    const wantedKeys = new Set(operations.filter(operation => operation.key).map(operation => keyShape(operation.key)));
    const anchors = new Set(operations.flatMap(operation => [operation.anchor, operation.key?.name].filter(Boolean).map(anchor => anchor.toUpperCase())));
    const candidates = { wanted, shapes, wantedColumns, wantedKeys, anchors };
    const before = await scanOccurrences(baseline, candidates, (indexed, total) =>
      onProgress({ phase: 'continuity-baseline', indexed, total }));
    const after = await scanOccurrences(delivered, candidates, (indexed, total) =>
      onProgress({ phase: 'continuity-target', indexed, total }));
    const coverage = ({ inspected, unreadable, truncated }) => ({ inspected, unreadable, truncated });
    operationCoverage = { baseline: coverage(before), target: coverage(after) };
    for (const entry of toCompare) entry.row.operations = summarizeOperations(entry.file, entry.parsed, before, after, maxEvidence);
  } else {
    for (const { row, parsed } of toCompare) row.operations = { classification: 'manual', total: 0, exact: 0,
      unresolved: parsed.unresolved, setupCalls: parsed.setupCalls, truncated: parsed.truncated, evidence: [] };
  }
  const operationCounts = {};
  for (const row of rows) if (row.operations) {
    const { classification } = row.operations;
    operationCounts[classification] = (operationCounts[classification] ?? 0) + 1;
  }
  return { target, scanned: oldFiles.length, substantive, empty, incomplete, counts, operationCoverage, operationCounts, rows };
}
