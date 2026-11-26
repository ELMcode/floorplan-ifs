import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { artifactEvidence, askArtifact, reviewCitations } from '../ifs/lib/ask.mjs';

test('local IFS Ask forwards bounded index evidence and returns evidence links', async t => {
  const file = { name: 'Fixture', kind: 'entity', layer: 'Core', component: 'DEMO', line: 1,
    path: 'private/root/internal', members: [{ name: 'PartNo', kind: 'attribute', line: 7 }] };
  const index = { label: '25', files: [file], out: [[]], incoming: [[]], issues: [[]] };
  let received;
  let answer = 'PartNo is an attribute [E2].';
  const mock = http.createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = Buffer.concat(chunks).toString();
    res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => mock.close());
  const ask = () => askArtifact({ port: mock.address().port, model: 'local' }, index, 0, 'Which attributes?', AbortSignal.timeout(2000));
  const result = await ask();
  assert.match(result.answer, /\[E2\]/);
  assert.equal(result.evidence.find(item => item.ref === 'E2').line, 7);
  assert.deepEqual(result.citations, { cited: ['E2'], note: '' });
  assert.match(JSON.parse(received).messages[1].content, /\[E2\] Core internal:7 \| attribute PartNo/);
  assert.ok(received.includes('Which attributes?') && received.includes('PartNo'));
  assert.ok(!received.includes(file.path));
  for (answer of ['It has 7 live rows [E2].', 'See L89 [E2].', 'See [E99].', 'A value without a citation.']) {
    const rejected = await ask();
    assert.equal(rejected.responseKind, 'index-fallback');
    assert.ok(!rejected.answer.includes(answer));
    assert.deepEqual(rejected.citations.cited, []);
  }
  answer = 'See line 7 [E2].';
  assert.equal((await ask()).responseKind, 'model');
  const offline = await askArtifact({ port: 0, model: 'unused' }, index, 0, 'Combien de lignes sont présentes en production ?');
  assert.equal(offline.responseKind, 'index-fallback');
  assert.match(offline.answer, /no measurements/);
  answer = 'PartNo [E2].';
  const choose = question => askArtifact({ port: mock.address().port, model: 'local' }, index, 0, question, AbortSignal.timeout(2000));
  assert.equal((await choose('Which of the fields is reserved for cold storage?')).responseKind, 'index-fallback');
  assert.equal((await choose('Quel champ est associé à PartNo ?')).responseKind, 'model');
});

test('a question finds named declarations beyond the overview while preserving their stable IDs', () => {
  const members = Array.from({ length: 35 }, (_, i) => ({ name: 'Helper' + i, kind: 'procedure', line: i + 3 }));
  const file = { name: 'Domain', kind: 'plsql', layer: 'Core', component: 'DEMO', line: 1, path: 'demo/Domain.plsql', members };
  const index = { label: 'Release', files: [file], out: [[]], incoming: [[]], issues: [[]] };
  assert.equal(artifactEvidence(index, 0).at(-1).ref, 'E11');
  const selected = artifactEvidence(index, 0, 'Where is the procedure Helper33 declared?');
  assert.deepEqual(selected.map(x => [x.ref, x.line]), [['E35', 36]]);
});

test('incoming references cite the caller file, layer and occurrence even when the target is selected', () => {
  const target = { name: 'Target', kind: 'plsql', component: 'A', layer: 'Core', path: 'a/Target.plsql', line: 1, members: [] };
  const caller = { ...target, name: 'Caller', component: 'B', layer: 'Cust', path: 'b/Caller-Cust.plsql' };
  const index = { label: 'Example', files: [target, caller], out: [[]], issues: [[]],
    incoming: [[{ source: 1, line: 47, name: 'Target_API', kind: 'call', inferred: true }]] };
  const [, fact] = artifactEvidence(index, 0);
  assert.equal(fact.artifact, 1);
  assert.equal(fact.file, 'Caller-Cust.plsql');
  assert.equal(fact.layer, 'Cust');
  assert.equal(fact.line, 47);
  assert.match(fact.text, /\[inferred\]/);
});

test('citations match supplied IDs, including grouped, repeated and late references', () => {
  const facts = Array.from({ length: 20 }, (_, n) => ({ ref: 'E' + (n + 1) }));
  const review = reviewCitations('See [e19, E3], [E3] and [E7; E999].', facts);
  assert.deepEqual(review.cited, ['E19', 'E3', 'E7']);
  assert.match(review.note, /E999/);
  assert.match(reviewCitations('Insufficient evidence.', facts).note, /no indexed evidence/);
});
