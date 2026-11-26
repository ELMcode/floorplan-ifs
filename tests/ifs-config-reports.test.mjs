import assert from 'node:assert/strict';
import test from 'node:test';
import { configReportHistoryQuery, configReportScript, configStatus, readConfigReport } from '../ifs/assets/config-reports.mjs';

const target = { reportId: '5', afterItem: '0', owner: 'IFSAPP', environment: 'Test', detail: false };
const report = { ...target, detail: 0, format: 'floorplan-ifs-config-report-1',
  headerView: 'CONFIG_ANALYZER_RSLT', itemView: 'CONFIG_ANALYZER_RSLT_ITEM',
  created: '2025-09-28T11:30:00', observed: '2025-09-29T10:00:00Z' };
const row = { id: '11', type: 'CUSTOM_ATTRIBUTE', status: 3 };
const file = { report, items: [row], count: 1, more: false };
const read = (value, expected) => readConfigReport(JSON.stringify(value), expected);

test('exports one report from the two official views with bounded, ordered continuation and a read-consistent header', () => {
  const { script, filename } = configReportScript({ ...target, afterItem: '9007199254740992' });
  assert.match(script, /FROM IFSAPP\.CONFIG_ANALYZER_RSLT\s+WHERE result_id = 5/);
  assert.match(script, /FROM IFSAPP\.CONFIG_ANALYZER_RSLT_ITEM i\s+JOIN report_header h ON h.result_id = i.result_id/);
  assert.match(script, /WHERE i.result_id = 5 AND i.result_item_id > 9007199254740992/);
  assert.match(script, /ORDER BY i.result_item_id FETCH FIRST 101 ROWS ONLY/);
  assert.match(script, /WHERE ordinal <= 100/);
  assert.ok(script.includes('SPOOL ' + filename + ' CREATE'));
  assert.doesNotMatch(script, /\b(?:message|config_name|created_by|config_rowkey|objid|execute|update|insert|delete|alter|merge|commit)\b|_TAB\b/i);
  const detailed = configReportScript({ ...target, detail: true }).script;
  assert.match(detailed, /SUBSTR\(message, 1, 300\)/i);
  assert.match(detailed, /'messageCut' VALUE CASE WHEN LENGTH\(message\) > 300/i);
  assert.match(detailed, /'name' VALUE config_name/);
  assert.match(configReportHistoryQuery('IFSAPP'), /^SELECT result_id, created_date FROM IFSAPP\.CONFIG_ANALYZER_RSLT\s+ORDER BY created_date DESC, result_id DESC FETCH FIRST 20 ROWS ONLY;$/);
});

test('accepts only a schema identifier, decimal IDs and a bounded environment label for SQL generation', () => {
  for (const patch of [{ reportId: '5 OR 1=1' }, { reportId: '0' }, { reportId: '5\n' }, { reportId: 5 },
    { afterItem: '1.24' }, { owner: 'IFSAPP.FOO' }, { owner: 'A\n' }, { environment: "test's" },
    { environment: 'a\n' }, { environment: 'A&B' }, { detail: 'false' }])
    assert.throws(() => configReportScript({ ...target, ...patch }));
  assert.throws(() => configReportHistoryQuery('IFSAPP@HOST'));
});

test('returns the supplied provenance and official status, preserving null and future codes', () => {
  const { items, summary } = read(file, target);
  assert.deepEqual(items, [row]);
  assert.deepEqual(summary, { label: 'Configuration Analyzer #5', ...target, count: 1, more: false,
    created: report.created, observed: report.observed });
  assert.deepEqual([0, 1, 2, 3, 4, null, 7].map(configStatus),
    ['Unknown (0)', 'Validated (1)', 'Warning (2)', 'Warning (3, deployment error)', 'Error (4)', 'Unknown (no code)', 'Unknown (7)']);
  assert.equal(read({ ...file, items: [{ ...row, type: null, status: null }] }).items[0].type, null);
  assert.equal(read({ ...file, items: [{ ...row, type: 'FUTURE_ENUM', status: 17 }] }).items[0].status, 17);
});

test('distinguishes a missing report, an existing empty report and an incomplete export', () => {
  assert.equal(read({ report, count: 0, items: [], more: false }).summary.count, 0);
  assert.throws(() => read({ report: { ...report, created: null }, count: 0, items: [], more: false }), /No report/);
  assert.throws(() => read({ ...file, count: 0 }), /count/);
  assert.throws(() => read({ ...file, more: true }), /count/);
  assert.throws(() => readConfigReport('{"report":'), /incomplete/);
  assert.throws(() => readConfigReport(' '.repeat(512 * 1024 + 1)), /512 KiB/);
});

test('rejects wrong report context, invalid provenance, unexpected fields, duplicate and out-of-order items', () => {
  for (const patch of [{ reportId: '1' }, { afterItem: '4' }, { owner: 'APP' }, { environment: 'Other' }, { detail: true }])
    assert.throws(() => read(file, { ...target, ...patch }), /different/);
  for (const patch of [{ headerView: 'OTHER' }, { itemView: 'OTHER' }, { format: 'other' }, { detail: '0' },
    { observed: '2025-02-29T12:00:00Z' }, { created: '2025-09-28' }, { created_by: 'extra' }])
    assert.throws(() => read({ ...file, report: { ...report, ...patch } }));
  for (const items of [[row, row], [row, { ...row, id: '3' }], [{ ...row, id: 11 }],
    [{ ...row, status: true }], [{ ...row, type: '<tag>' }], [{ ...row, name: 'detail' }]])
    assert.throws(() => read({ ...file, count: items.length, items }));
});

test('retains exact large IDs and distinguishes a final full page from an intermediate one', () => {
  const after = 900719925474099312345n;
  const items = Array.from({ length: 100 }, (_, index) => ({ ...row, id: String(after + 1n + BigInt(index)) }));
  const page = { report: { ...report, afterItem: String(after) }, items, count: 100, more: true };
  assert.equal(read(page).items.at(-1).id, String(after + 100n));
  assert.equal(read({ ...page, more: false }).summary.more, false);
  assert.throws(() => read({ ...page, items: [row, ...items.slice(1)] }), /invalid ID/);
  assert.throws(() => read({ ...page, count: 101, items: [...items, row] }), /count/);
});

test('validates opt-in names, text excerpts and clipping without exposing details in the summary', () => {
  const detailReport = { ...report, detail: 1 };
  const item = { ...row, name: '<example>', message: 'A'.repeat(300), messageCut: 1 };
  const detailed = { ...file, report: detailReport, items: [item] };
  const result = read(detailed);
  assert.deepEqual(result.items[0], item);
  assert.equal(result.summary.detail, true);
  assert.doesNotMatch(JSON.stringify(result.summary), /example|AAAA/);
  assert.equal(read({ ...detailed, items: [{ ...item, message: null, messageCut: 0 }] }).items[0].message, null);
  for (const patch of [{ message: 'A'.repeat(301) }, { name: 'x'.repeat(101) }, { message: null }, { messageCut: '1' }])
    assert.throws(() => read({ ...detailed, items: [{ ...item, ...patch }] }));
});
