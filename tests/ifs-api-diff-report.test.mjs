import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeApiDiffReport } from '../ifs/lib/api-diff-report.mjs';
import { indexRelease } from '../ifs/lib/index.mjs';
import { apiDiffFixture } from './fixtures/ifs-api-workbook.mjs';

test('official sections and limits join only explicit Cust declarations and case-sensitive first path segments', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'ifs-api-report-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const files = {
    'AuditHandling.projection':'projection AuditHandling;\ncomponent DEMO;\nentityset KnownSet for Record;\n',
    'AuditPage.client':'client AuditPage;\nprojection AuditHandling;\ncomponent DEMO;\npage Browse using PageSet {\n}\n',
    'OtherPage.client':'client OtherPage;\nprojection OtherHandling;\ncomponent DEMO;',
    'Unrelated.projection':'// projection Unrelated;\ncomponent DEMO;',
    'AuditHandling.client':'client AuditHandling;\ncomponent DEMO;\npage Wrong using OtherSet;',
  };
  await Promise.all(Object.entries(files).map(([name, text]) => writeFile(path.join(folder, name), text)));
  const index = await indexRelease({label:'test', cust:folder});
  const bytes = apiDiffFixture();
  const result = await analyzeApiDiffReport(bytes, index, {from:'24.2.3', to:'25R2 SU6'});
  assert.deepEqual(result.summary, {totalRows:9, includedRows:8, excludedRows:1, partialRows:1,
    projectionRows:7, endpointRows:3, matchedApis:2, unreadableFiles:0});
  assert.equal(result.sections.length, 4);
  assert.equal(result.limited, false);
  const match = result.matches[0];
  assert.equal(match.api, 'AuditHandling');
  assert.equal(match.sources.length, 2);
  assert.equal(match.partialRows, 1);
  assert.deepEqual(match.examples.filter(row => row.evidence.length).map(row => [row.row, row.evidence[0].kind, row.evidence[0].line]),
    [[6, 'entityset', 3], [9, 'page', 4], [15, 'entityset', 3]]);
  assert.equal(match.examples.find(row => row.row === 6).details, 'A & B');
  assert.ok(match.examples.some(row => row.sheet === 'Premium API Breaking Changes'));
  assert.ok(match.examples.some(row => row.partial));
  await writeFile(path.join(folder, 'AuditHandling.projection'), 'projection Changed;');
  const stale = await analyzeApiDiffReport(bytes, index);
  assert.equal(stale.summary.unreadableFiles, 1);
  assert.equal(stale.summary.endpointRows, 1);
  const outside = await analyzeApiDiffReport(bytes, index, {from:'26R1'});
  assert.equal(outside.summary.includedRows, 0);
  assert.equal(outside.summary.excludedRows, 9);
});

test('malformed packages, unsafe XML declarations, unsupported schemas and ambiguous release inputs fail explicitly', async () => {
  const index = { files:[] };
  await assert.rejects(analyzeApiDiffReport(Buffer.from('not Excel'), index), {status:400});
  await assert.rejects(analyzeApiDiffReport(apiDiffFixture(), index, {from:'25.2.8', to:'25.2.6'}), /target release/);
  await assert.rejects(analyzeApiDiffReport(apiDiffFixture(), index, {to:'latest'}), /Use a release/);
  for (const overrides of [
    {'xl/workbook.xml':'<!DOCTYPE book><workbook/>'},
    {'xl/workbook.xml':'<workbook><sheets/></workbook>'},
    {'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Type="rel/worksheet" TargetMode="External" Target="https://example.invalid"/></Relationships>'},
    {'xl/worksheets/report.xml':'<worksheet><sheetData/></worksheet>'},
    {'xl/worksheets/report.xml':'<worksheet><sheetData><row r="9"><c r="A9" t="s"><v>9999999</v></c></row></sheetData></worksheet>'},
    {'xl/worksheets/report.xml':'<worksheet><sheetData><row r="9"><c r="A9" t="inlineStr"><is><t>API changes between bad and 25R2 GA</t></is></c></row></sheetData></worksheet>'},
  ]) await assert.rejects(analyzeApiDiffReport(apiDiffFixture(overrides), index), {status:400});
  const damaged = apiDiffFixture();
  const central = damaged.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  damaged.writeUInt32LE(2 ** 30, central + 24);
  await assert.rejects(analyzeApiDiffReport(damaged, index), /limits/);
});

test('a late direct set stays visible when the displayed row sample is full', async t => {
  const cust = await mkdtemp(path.join(os.tmpdir(), 'ifs-api-sample-'));
  t.after(() => rm(cust, {recursive:true, force:true}));
  await writeFile(path.join(cust, 'Demo.projection'), 'projection Demo;\nentityset Known for Record;');
  const index = await indexRelease({label:'test', cust});
  const rows = [
    ['API changes between 25R2 GA and 25R2 SU1'],
    ['API Name', 'Previous Path', 'Previous HTTP Method', 'Category of the Change'],
    ...Array.from({length:12}, () => ['Demo', '/Other', 'GET', 'Changed']),
    ['Demo', '/Known', 'PATCH', 'Changed'],
  ];
  const xml = '<worksheet><sheetData>' + rows.map((values, i) => {
    const line = i + 1;
    const cells = values.map((value, col) => '<c t="inlineStr" r="' + String.fromCharCode(65 + col) +
      line + '"><is><t>' + value + '</t></is></c>');
    return '<row r="' + line + '">' + cells.join('') + '</row>';
  }).join('') + '</sheetData></worksheet>';
  const result = await analyzeApiDiffReport(apiDiffFixture({'xl/worksheets/report.xml':xml}), index);
  assert.equal(result.limited, true);
  assert.equal(result.summary.projectionRows, 13);
  assert.equal(result.matches[0].examples.length, 8);
  assert.equal(result.matches[0].examples.find(row => row.evidence.length)?.row, 15);
});
