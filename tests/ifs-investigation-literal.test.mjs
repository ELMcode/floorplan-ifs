import assert from 'node:assert/strict';
import test from 'node:test';
import { findRepositoryLiteral } from '../ifs/lib/investigation-literal.mjs';

const files = Array.from({ length: 125 }, (_, id) => ({
  id, component: id < 120 ? 'EARLY' : 'LATE', layer: 'Core', path: 'src/File' + id + '.plsql',
  bytes: id === 121 ? 3 * 1024 * 1024 : 20,
}));

test('a literal search crosses components and checks late sources, with metadata-only and skipped-file coverage', async () => {
  for (const local of [true, false]) {
    const visited = new Set();
    const result = await findRepositoryLiteral({ files }, 'ExAcT Phrase', {
      scope: { component: 'EARLY' }, signal: new AbortController().signal, local,
      readSource: async (_, id) => {
        visited.add(id);
        if (id === 2) return null;
        return id === 124 ? 'first\nsecret exact phrase last\nexact phrase\nexact phrase' : '';
      },
    });
    assert.equal(visited.size, 124);
    assert.equal(visited.has(121), false);
    assert.deepEqual(result.evidence.map(e => [e.artifact, e.line]), [[124, 2], [124, 3]]);
    assert.equal(result.evidence.some(e => e.text.includes('secret')), local);
    assert.equal(result.coverage.matchedFiles, 1);
    assert.ok(result.coverage.limited);
    assert.match(result.coverage.notes.join(' '), /2 indexed files were unavailable/);
  }
});

test('a literal search reports early termination and honors cancellation', async () => {
  const options = { scope: {}, signal: new AbortController().signal, local: true, readSource: async () => 'yes\nyes' };
  const result = await findRepositoryLiteral({ files }, 'yes', options);
  assert.equal(result.evidence.length, 16);
  assert.ok(result.coverage.limited && result.coverage.inspectedSources < files.length);
  await assert.rejects(findRepositoryLiteral({ files }, '  ', options), /single phrase/);
  await assert.rejects(findRepositoryLiteral({ files }, 'yes', {
    ...options, signal: AbortSignal.abort(), readSource: () => assert.fail('read after cancel'),
  }), { name: 'AbortError' });
});
