import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('the first render sees inline presenter registrations even when fonts are already ready', async () => {
  const html = fs.readFileSync(new URL('../skills/floorplan/assets/viewer.html', import.meta.url), 'utf8');
  const start = html.slice(html.indexOf('const fontsReady =')).split('\n})();')[0];
  const document = new EventTarget();
  document.readyState = 'loading';
  let presenter, renders = [];
  const initial = vm.runInNewContext(start, { document, render: () => renders.push(presenter) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(renders, []);
  presenter = 'layered root';
  document.dispatchEvent(new Event('DOMContentLoaded'));
  await initial;
  assert.deepEqual(renders, ['layered root']);
});
