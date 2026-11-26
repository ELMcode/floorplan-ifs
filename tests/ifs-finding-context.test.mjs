import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findingContext } from '../ifs/lib/finding-context.mjs';
import { createWorkbench } from '../ifs/lib/server.mjs';

const artifact = (id, layer = 'Core') => ({ id, name: 'File' + id, path: 'demo/File' + id + '.plsql', layer, kind: 'plsql', component: 'DEMO', line: 1 });
const edge = (source, target, line, kind = 'call', extra = {}) => ({ source, target, line, kind, ...extra });

test('finding graph preserves authored links, inferred links, and independently located evidence', () => {
  const files = [artifact(0, 'Cust'), artifact(1), artifact(2), artifact(3)];
  const index = { files, out: [[edge(0, 1, 7), edge(0, 2, 8, 'read', { inferred: true, evidence: { id: 1, line: 9 } })], [], [], []] };
  const item = { code: 'COLUMN_AMBIGUOUS', name: 'STATUS', line: 7,
    evidence: [{ id: 1, line: 9, message: 'Supporting declaration' }, { id: 2, line: 14 }, { id: 3, line: 26, added: true }] };
  const data = findingContext([index], { kind: 'diagnostic', release: 0, id: 0, item });
  assert.equal(data.primary.artifact, '0/0');
  assert.deepEqual(data.artifacts.map(file => file.key), ['0/0', '0/1', '0/2', '0/3']);
  assert.deepEqual(data.sources.map(source => [source.id, source.line]), [[0, 7], [1, 9], [2, 14], [3, 26]]);
  assert.equal(data.sources[3].label, 'Added Cust declaration');
  assert.deepEqual(data.relationships.map(link => [link.from, link.to, link.inferred, link.source.id, link.source.line]),
    [['0/0', '0/1', false, 0, 7], ['0/0', '0/2', true, 1, 9]]);
  assert.equal(data.diffs.length, 0);
  assert.equal(data.truncated, false);
});

test('upgrade and forecast contexts keep release-local identifiers distinct and expose only paired diffs', () => {
  const baseline = { files: [artifact(0), artifact(1, 'Cust')], out: [[], [edge(1, 0, 20, 'overrides')]] };
  const target = { files: [artifact(0), artifact(1, 'Cust')], out: [[], [edge(1, 0, 21, 'overrides')]] };
  const data = findingContext([baseline, target], { kind: 'upgrade', item: {
    code: 'OVERRIDE_SIGNATURE_CHANGED', id: 1, line: 21, before: 0, beforeLine: 4, after: 0, afterLine: 6,
  } });
  assert.deepEqual(data.artifacts.map(file => file.key), ['1/1', '0/0', '1/0']);
  assert.deepEqual(data.relationships.map(link => [link.from, link.to]), [['1/1', '1/0']]);
  assert.deepEqual(data.diffs, [{ label: 'Supporting source diff', before: 0, after: 0, beforeLine: 4, afterLine: 6 }]);
  const forecast = findingContext([baseline, target], { kind: 'forecast', item: {
    code: 'OVERRIDE_BASE_MISSING', oldCust: 1, oldCustLine: 20, newCust: null, oldCore: 0, beforeLine: 4, newCore: 0, afterLine: 6,
  } });
  assert.equal(forecast.primary.artifact, '0/1');
  assert.deepEqual(forecast.diffs.map(diff => diff.label), ['Core source diff']);
  assert.deepEqual(forecast.relationships.map(link => [link.from, link.to]), [['0/1', '0/0']]);
});

test('finding contexts limit large candidate sets and flag omitted locations', () => {
  const files = Array.from({ length: 30 }, (_, id) => artifact(id));
  const out = files.map(file => file.id ? [] : files.slice(1).map(target => edge(0, target.id, 5)));
  const item = { code: 'AMBIGUOUS', line: 5, evidence: files.slice(1).map(file => ({ id: file.id, line: 2 })) };
  const context = findingContext([{ files, out }], { kind: 'diagnostic', release: 0, id: 0, item });
  assert.equal(context.artifacts.length, 10);
  assert.equal(context.relationships.length, 9);
  assert.equal(context.truncated, true);
  assert.equal(findingContext([{ files, out }], { kind: 'diagnostic', release: 0, id: -1, item }), null);
});

test('the HTTP route resolves a displayed finding or upgrade ordinal within the matching graph generation', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ifs-finding-context-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previous = path.join(directory, 'before'), target = path.join(directory, 'after'), cust = path.join(directory, 'cust');
  for (const root of [previous, target, cust]) await mkdir(path.join(root, 'demo'), { recursive: true });
  const procedure = (type, layer, annotation = '') => [ 'layer ' + layer + ';', annotation,
    `PROCEDURE Review(value_ IN ${type}) IS BEGIN NULL; END Review;` ].join('\n');
  await Promise.all([
    writeFile(path.join(previous, 'demo', 'Queue.plsql'), procedure('NUMBER', 'Core')),
    writeFile(path.join(target, 'demo', 'Queue.plsql'), procedure('VARCHAR2', 'Core')),
    writeFile(path.join(cust, 'demo', 'Queue-Cust.plsql'), procedure('NUMBER', 'Cust', '@Override')),
    writeFile(path.join(cust, 'demo', 'Broken-Cust.fragment'), 'fragment Broken;\ncomponent DEMO;\nlayer Cust;\ninclude fragment Missing;'),
  ]);
  const app = createWorkbench([{ label: 'Before', core: previous, cust }, { label: 'After', core: target, cust }]);
  await app.refresh();
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const get = async route => {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, route);
    return response.json();
  };
  const { generation } = await get('/api/state');
  const { items: issues } = await get('/api/issues?release=1&withIssueIndex=1');
  const issue = issues.find(item => item.name === 'Missing');
  assert.ok(issue);
  const diagnose = `/api/finding-context?release=1&kind=diagnostic&id=${issue.id}&finding=${issue.issueIndex}`;
  assert.equal((await fetch(base + diagnose)).status, 404);
  assert.equal((await fetch(base + diagnose + '&generation=0')).status, 409);
  const context = await get(diagnose + '&generation=' + generation);
  assert.equal(context.finding.name, 'Missing');
  assert.equal(context.primary.line, 4);
  assert.equal(context.relationships.length, 0);
  const { items: risks } = await get('/api/changes?view=risks&withFindingIndex=1&q=Review');
  const risk = risks.find(item => item.code === 'OVERRIDE_SIGNATURE_CHANGED');
  assert.ok(risk);
  const upgrade = await get(`/api/finding-context?release=1&kind=upgrade&finding=${risk.findingIndex}&generation=${generation}`);
  assert.equal(upgrade.finding.code, risk.code);
  assert.equal(upgrade.diffs.length, 1);
  assert.deepEqual(upgrade.artifacts.map(item => item.release), [1, 0, 1]);
});
