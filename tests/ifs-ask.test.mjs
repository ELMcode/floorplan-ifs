import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { askArtifact } from '../skills/floorplan/scripts/lib/ifs/ask.mjs';

test('local IFS Ask forwards bounded index evidence and returns evidence links', async t => {
  const file = { name: 'Fixture', kind: 'entity', layer: 'Core', component: 'DEMO', line: 1,
    path: 'private/root/internal', members: [{ name: 'PartNo', kind: 'attribute', line: 7 }] };
  const index = { label: '25', files: [file], out: [[]], incoming: [[]], issues: [[]] };
  let received;
  const mock = http.createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = Buffer.concat(chunks).toString();
    res.end(JSON.stringify({ choices: [{ message: { content: 'PartNo is an attribute [E2].' } }] }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => mock.close());
  const result = await askArtifact({ port: mock.address().port, model: 'local' }, index, 0, 'Which attributes?', AbortSignal.timeout(2000));
  assert.match(result.answer, /\[E2\]/);
  assert.equal(result.evidence[1].line, 7);
  assert.ok(received.includes('Which attributes?') && received.includes('PartNo'));
  assert.ok(!received.includes(file.path));
});
