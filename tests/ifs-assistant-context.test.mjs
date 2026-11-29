import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildAssistantContext } from '../ifs/lib/assistant-context.mjs';
import { indexRelease } from '../ifs/lib/index.mjs';
import { keyForMember } from '../ifs/lib/parse.mjs';
import { symbolRef } from '../ifs/lib/symbols.mjs';

const source = (...lines) => lines.join('\n');

async function fixture(t, sources) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ifs-assistant-context-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const roots = {};
  for (const [layer, files] of Object.entries(sources)) {
    const root = roots[layer] = path.join(base, layer);
    for (const [relative, text] of Object.entries(files)) {
      const filename = path.join(root, relative);
      await mkdir(path.dirname(filename), { recursive: true });
      await writeFile(filename, text);
    }
  }
  return indexRelease({ label: '25R2 local', workers: 1, ...roots });
}

test('repository context includes only configured roots and scope metadata, while component context includes declared and used dependencies', async t => {
  const index = await fixture(t, { core: {
    'sales/deploy.ini': source('[Connections]', 'STOCK=STATIC', 'MISSING=DYNAMIC'),
    'stock/deploy.ini': '[Connections]',
    'sales/Orders.plsql': source('layer Core;', 'PROCEDURE Release IS', 'BEGIN', ' Stock_Task_API.Validate();', 'END;'),
    'stock/StockTask.plsql': source('layer Core;', 'PROCEDURE Validate IS BEGIN NULL; END;'),
  }, cust: {
    'sales/Orders-Cust.plsql': source('layer Cust;', 'PROCEDURE Custom IS BEGIN NULL; END;'),
  } });
  const readSource = () => assert.fail('Repository and component context should use indexed metadata.');
  const repo = await buildAssistantContext(index, { layer: 'Core' }, { release: 1, readSource });
  assert.deepEqual(repo.roots, Object.entries(index.roots).map(([layer, path]) => ({ layer, path })));
  assert.equal(repo.selection.kind, 'repository');
  assert.equal(repo.selection.release, 1);
  assert.equal(repo.selection.releaseLabel, '25R2 local');
  assert.equal(repo.selection.artifactCount, 4);
  assert.equal(repo.selection.componentCount, 2);
  assert.deepEqual(repo.anchors, []);
  assert.deepEqual(repo.references, []);

  const component = await buildAssistantContext(index, { component: 'sales', limit: 1 }, { readSource });
  assert.equal(component.selection.kind, 'component');
  assert.equal(component.selection.artifactCount, 3);
  assert.deepEqual(component.anchors.map(row => row.path), ['sales/deploy.ini']);
  assert.deepEqual(component.coverage, { total: 3, truncated: true, nextOffset: 1 });
  assert.equal(component.references[0].direction, 'outgoing');
  assert.equal(component.references[0].line, 2);
  assert.equal(component.references[0].related.path, 'stock/deploy.ini');

  const next = await buildAssistantContext(index, { component: 'SALES', offset: 1 }, { readSource });
  assert.deepEqual(next.coverage, { total: 3, truncated: false });
  assert.match(next.references[0].label, /MISSING.*unresolved in index/);
  assert.equal(next.references[0].related, undefined);
  const brief = await buildAssistantContext(index, { component: 'sales', brief: '1' }, { readSource });
  assert.deepEqual(brief.coverage, { total: 3, truncated: false, byDirection: { incoming: 0, outgoing: 3 } });
  assert.equal(brief.references.length, 3);
  assert.equal(next.references[1].path, 'sales/Orders.plsql');
  assert.equal(next.references[1].related.path, 'stock/StockTask.plsql');
  const reverse = await buildAssistantContext(index, { component: 'STOCK' }, { readSource });
  assert.deepEqual(reverse.references.map(row => [row.direction, row.path, row.line]),
    [['incoming', 'sales/deploy.ini', 2], ['incoming', 'sales/Orders.plsql', 4]]);
});

test('exact declaration context keeps incoming and outgoing occurrence lines with physical or effective endpoints', async t => {
  const index = await fixture(t, { core: {
    'stock/StockTask.plsql': source('layer Core;',
      'PROCEDURE Validate___ IS BEGIN NULL; END Validate___;',
      'PROCEDURE Release__ IS', 'BEGIN', ' Validate___();', 'END Release__;',
      'PROCEDURE Finish__ IS', 'BEGIN', ' Release__();', 'END Finish__;'),
  }, cust: {
    'stock/StockTask-Cust.plsql': source('layer Cust;', '@Override',
      'PROCEDURE Validate___ IS', 'BEGIN', ' super();', 'END Validate___;'),
  } });
  const file = index.files.find(item => item.layer === 'Core');
  const ref = symbolRef(file.id, keyForMember(file.members.find(item => item.name === 'Release__')));
  const selected = await buildAssistantContext(index, { id: String(file.id), ref, line: '5', limit: '1' });
  assert.equal(selected.selection.kind, 'object');
  assert.deepEqual(selected.anchors.map(row => [row.path, row.line]), [['stock/StockTask.plsql', 5], ['stock/StockTask.plsql', 3]]);
  assert.deepEqual(selected.coverage, { total: 2, truncated: true, nextOffset: 1 });
  assert.deepEqual(selected.references[0].related, { layer: 'Core', path: 'stock/StockTask.plsql', line: 2, label: 'StockTask.Validate___' });
  const reverse = await buildAssistantContext(index, { ref, offset: 1 });
  assert.deepEqual(reverse.coverage, { total: 2, truncated: false });
  assert.deepEqual(reverse.references.map(row => [row.direction, row.path, row.line, row.related.line]),
    [['incoming', 'stock/StockTask.plsql', 9, 3]]);
  const effective = await buildAssistantContext(index, { ref, execution: 'effective' });
  assert.match(effective.references[0].label, /effective Cust dispatch/);
  assert.deepEqual(effective.references[0].related,
    { layer: 'Cust', path: 'stock/StockTask-Cust.plsql', line: 3, label: 'StockTask.Validate___' });
  const artifact = await buildAssistantContext(index, { id: file.id });
  assert.equal(artifact.selection.kind, 'artifact');
  assert.ok(artifact.references.some(row => row.direction === 'incoming'));
  assert.ok(artifact.references.some(row => row.direction === 'outgoing'));
  await assert.rejects(buildAssistantContext(index, { id: 1000 }), { status: 404 });
  await assert.rejects(buildAssistantContext(index, { ref: file.id + '/20:procedure:MISSING' }), { status: 404 });
  await assert.rejects(buildAssistantContext(index, { id: file.id, line: 800 }), { status: 400 });
});

test('artifact context preserves the actual evidence source and labels inferred ambiguous overloads', async () => {
  const from = { name: 'Caller', kind: 'procedure', line: 3 };
  const overloads = [{ name: 'Work', kind: 'procedure', line: 7 }, { name: 'Work', kind: 'procedure', line: 11 }];
  const files = [
    { id: 0, layer: 'Core', path: 'demo/Caller.plsql', component: 'DEMO', name: 'Caller', kind: 'plsql', line: 1, members: [from] },
    { id: 1, layer: 'Core', path: 'stock/Work.plsql', component: 'STOCK', name: 'Work', kind: 'plsql', line: 1, members: overloads },
    { id: 2, layer: 'Cust', path: 'demo\\Caller-Cust.plsql', component: 'DEMO', name: 'Caller', kind: 'plsql', line: 1, members: [] },
  ];
  const edge = { source: 0, target: 1, sourceMember: keyForMember(from), targetMembers: overloads.map(keyForMember),
    kind: 'call', name: 'Work_API.Work', line: 4, inferred: true, evidence: { id: 2, line: 13 } };
  const index = { files, label: 'release', roots: { Core: 'core root', Cust: 'cust root' }, out: [[edge], [], []], incoming: [[], [edge], []] };
  const selected = await buildAssistantContext(index, { id: 0 });
  assert.deepEqual(selected.references.map(row => [row.layer, row.path, row.line, row.related.path, row.related.line]), [
    ['Cust', 'demo/Caller-Cust.plsql', 13, 'stock/Work.plsql', 7],
    ['Cust', 'demo/Caller-Cust.plsql', 13, 'stock/Work.plsql', 11],
  ]);
  assert.ok(selected.references.every(row => /inferred, possible overload/.test(row.label)));
});

test('ticket context verifies exact selected locations with Cust history scope and rejects stale or malformed locations', async t => {
  const original = source('layer Core;', '-- ticket: AB-123 inherited source comment', 'PROCEDURE Work IS BEGIN NULL; END;');
  const custom = source('layer Cust;', '-- ticket: AB-123 inherited source comment', '-- ticket: AB-123 custom source comment',
    'PROCEDURE Work IS BEGIN NULL; END;');
  const corePath = 'demo/Queue.plsql', custPath = 'demo/Queue-Cust.plsql';
  const index = await fixture(t, { core: { [corePath]: original }, cust: { [custPath]: custom } });
  const file = index.files.find(item => item.layer === 'Cust');
  const ticket = { ticket: 'AB-123', layer: 'Cust', component: 'DEMO' };
  const selected = await buildAssistantContext(index, { ...ticket, locations: file.id + ':3' });
  assert.equal(selected.selection.kind, 'ticket');
  assert.deepEqual(selected.anchors, [{ layer: 'Cust', path: custPath, line: 3, label: 'Ticket AB-123 annotation (Cust addition)' }]);
  assert.deepEqual(selected.references, []);
  assert.equal(selected.coverage.total, 1);
  assert.match(selected.coverage.note, /verified sample/);
  assert.ok(!JSON.stringify(selected).includes('custom source comment'));

  const all = await buildAssistantContext(index, { ...ticket, layer: 'all', limit: 1, locations: file.id + ':2,' + file.id + ':3' });
  assert.equal(all.anchors[0].line, 2);
  assert.equal(all.coverage.nextOffset, 1);
  const lookup = await buildAssistantContext(index, ticket);
  assert.deepEqual(lookup.anchors.map(row => row.line), [3]);
  await assert.rejects(buildAssistantContext(index, { ...ticket, locations: file.id + ':2' }), { status: 409 });
  await assert.rejects(buildAssistantContext(index, { ...ticket, locations: file.id + ':4' }), { status: 409 });
  await assert.rejects(buildAssistantContext(index, { ...ticket, locations: custPath + ':3' }), { status: 400 });
  await assert.rejects(buildAssistantContext(index, { ...ticket, locations: '9999:3' }), { status: 409 });

  await writeFile(path.join(index.roots.Cust, custPath), custom.replace('custom source comment', 'edited after indexing'));
  await assert.rejects(buildAssistantContext(index, { ...ticket, locations: file.id + ':3' }), { status: 409 });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(buildAssistantContext(index, ticket, { signal: controller.signal }), { name: 'AbortError' });
});
