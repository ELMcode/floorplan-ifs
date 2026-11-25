import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceDiff } from '../skills/floorplan/scripts/lib/ifs/diff.mjs';

test('IFS source diff shows exact lines around the first changed lines', () => {
  assert.deepEqual(sourceDiff('a\nb\nc', 'a\nB\nc').rows, [
    { kind: 'same', before: 1, after: 1, text: 'a' },
    { kind: 'remove', before: 2, text: 'b' },
    { kind: 'add', after: 2, text: 'B' },
    { kind: 'same', before: 3, after: 3, text: 'c' },
  ]);
  assert.equal(sourceDiff('a\r\nb', 'a\nb').changed, false);
  assert.equal(sourceDiff('', 'a').rows[0].kind, 'add');
});

test('IFS source diff can jump to a later declaration and bounds output', () => {
  const input = Array.from({length: 800}, (_, i) => 'Line ' + i);
  const after = input.slice();
  after[550] = 'New signature';
  const result = sourceDiff(input.join('\n'), after.join('\n'), 551, 551);
  assert.equal(result.clipped, true);
  assert.ok(result.rows.length < 301);
  assert.ok(result.rows.some(r => r.kind === 'add' && r.after === 551 && r.text === 'New signature'));
});
