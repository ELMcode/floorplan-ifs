import assert from 'node:assert/strict';
import test from 'node:test';
import { promptReleases } from '../ifs/lib/setup.mjs';

function terminal(answers) {
  const questions = [];
  return {
    questions,
    async question(text) {
      questions.push(text);
      assert.ok(answers.length, 'unexpected prompt');
      return answers.shift();
    },
  };
}

test('Cust-only setup uses the native chooser only on request and keeps cancellation at the same prompt', async () => {
  const prompt = terminal(['', '?', '?', 'My Cust']);
  let dialogCount = 0;
  const releases = await promptReleases(prompt, async () => ++dialogCount === 1 ? '' : 'C:\\Example\\Cust');
  assert.deepEqual(releases, [{ label: 'My Cust', core: undefined, cust: 'C:\\Example\\Cust' }]);
  assert.equal(dialogCount, 2);
  assert.equal(prompt.questions[1], prompt.questions[2]);
  assert.ok(prompt.questions.every(question => !question.startsWith('Previous')));
});

test('plain setup keeps typed and pasted paths and can reuse target Cust for previous Core', async () => {
  const prompt = terminal(['"C:\\Source Root\\Core"', 'C:\\Work\\Cust', '', 'D:\\Older Core', '', 'Old']);
  const releases = await promptReleases(prompt, async () => assert.fail('setup launched a chooser without being asked'));
  assert.deepEqual(releases, [
    { label: 'Old', core: 'D:\\Older Core', cust: 'C:\\Work\\Cust' },
    { label: 'Target', core: 'C:\\Source Root\\Core', cust: 'C:\\Work\\Cust' },
  ]);
});

test('setup falls back to typed paths if the requested picker is unavailable', async () => {
  const prompt = terminal(['?', 'C:\\Work\\Core', '', '', '']);
  const messages = [];
  const releases = await promptReleases(prompt, async () => { throw new Error('Unavailable'); }, message => messages.push(message));
  assert.deepEqual(releases, [{ label: 'Target', core: 'C:\\Work\\Core', cust: undefined }]);
  assert.equal(messages.length, 1);
  await assert.rejects(promptReleases(terminal(['', '']), null), /Provide a target Core or Cust directory/);
});
