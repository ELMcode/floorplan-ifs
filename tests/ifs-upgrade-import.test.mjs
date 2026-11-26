import assert from 'node:assert/strict';
import test from 'node:test';
import { parseUpgradeReport } from '../ifs/assets/upgrade-import.mjs';

const header = 'File Path,Line,Severity,Test,Remediation';
const readiness = text => parseUpgradeReport(text, 'readiness').rows;
const buildPlace = value => parseUpgradeReport(JSON.stringify(value), 'build-place').rows;
const file = 'example/source/example/database/Example-Cust.plsql';
const impact = { identifier: 'Check_Example', declaredtype: 'procedure', extid: '', criticality: 'High', info: 'Review the updated example.' };
const entry = { component: 'EXAMPLE', filename: 'Example-Cust.plsql', relativepath: file, impacts: [impact] };

test('Studio impact entries preserve each vendor finding, criticality and symbol without inventing locations', () => {
  const rows = buildPlace({ entries: [{ ...entry, impacts: [impact, { ...impact, identifier: '', extid: 'example-2' }] }] });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { file, component: 'EXAMPLE', line: null, severity: 'High',
    title: 'Check_Example', detail: impact.info, identifier: 'Check_Example', declaredType: 'procedure', externalId: '' });
  assert.equal(rows[1].externalId, 'example-2');
  assert.equal(rows[1].title, 'procedure');
  assert.deepEqual(buildPlace({ entries: [] }), []);
  assert.deepEqual(buildPlace({ entries: [{ ...entry, impacts: [] }] }), []);
});

test('rejects malformed Build Place structures including a bad row after a valid one', () => {
  for (const report of [[], { findings: [impact] }, { entries: [impact] }, { entries: [{ ...entry, impacts: {} }] },
    { entries: [entry, { ...entry, impacts: [{ ...impact, extid: 42 }] }] }]) {
    assert.throws(() => buildPlace(report), /Build Place/);
  }
  assert.throws(() => parseUpgradeReport('{"entries":', 'build-place'), /Invalid JSON/);
});

test('Studio readiness CSV accepts a BOM, empty locations, quoted delimiters and multiline remediation', () => {
  const rows = readiness('\uFEFF' + header + '\r\n' +
    '"C:\\machine\\workspace\\example\\source\\example\\database\\Example.rdf",,WARNING,EBR report,Review this file\r\n' +
    'C:/client/folder/' + file + ',42,ERROR,EBR check,"Check ""A,B"".\nThen re-run."\r\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].file, 'example/source/example/database/Example.rdf');
  assert.equal(rows[0].line, null);
  assert.deepEqual(rows[1], { file, component: 'example', line: 42, severity: 'ERROR', title: 'EBR check',
    detail: 'Check "A,B".\nThen re-run.', identifier: '', declaredType: '', externalId: '' });
  assert.deepEqual(readiness(header + '\n'), []);
});

test('normalizes host paths before handing source locations to the workbench', () => {
  for (const path of ['//host/share/local/Example.rdf', '/private/home/project/Example.rdf', 'C:/local/Example.rdf',
    '//?/UNC/host/share/local/Example.rdf', '//?/C:/local/Example.rdf']) {
    assert.equal(readiness(header + '\n' + path + ',,WARNING,EBR report,Review')[0].file, 'Example.rdf');
  }
  assert.equal(buildPlace({ entries: [{ ...entry, relativepath: '' }] })[0].file, 'Example-Cust.plsql');
  for (const path of ['component/../other/Example.rdf', 'https://example/workspace/Example.rdf', 'C:Example.rdf', '']) {
    assert.throws(() => readiness(header + '\n' + path + ',,WARNING,EBR report,Review'), /file path/);
  }
});

test('does not accept unrelated spreadsheets, damaged quoting, unknown severity or corrupt line data', () => {
  for (const text of ['File,Line,Error\nF,3,Issue', header + '\nF,0,ERROR,T,Detail', header + '\nF,1.5,ERROR,T,Detail',
    header + '\nF,2,FATAL,T,Detail', header + '\n"F,2,ERROR,T,Detail', header + '\nF,2,ERROR,"T"suffix,Detail',
    header + '\nF,2,ERROR,T,Detail,Extra', header + '\nF,2,ERROR,T']) {
    assert.throws(() => readiness(text));
  }
  assert.throws(() => parseUpgradeReport(header, 'unknown'), /supported/);
});
