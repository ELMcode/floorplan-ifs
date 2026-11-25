import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createWorkbench } from '../ifs/lib/server.mjs';

test('the IFS workbench serves the native Floorplan theme and fonts locally', async t => {
  const app = createWorkbench([{ label: 'UI fixture', core: 'unused' }]);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const page = await fetch(base);
  assert.match(page.headers.get('content-security-policy'), /font-src 'self'/);
  const html = await page.text();
  assert.ok(html.indexOf('src="/floorplan/theme.js"') < html.indexOf('href="/floorplan/design.css"'));
  assert.match(html, /class="mark" src="\/floorplan\/logo\.png"/);
  assert.match(html, /id="mobile-view" aria-label="Analysis view"/);
  assert.match(html, /id="engine-dialog"/);
  const sharedAssets = new URL('../skills/floorplan/assets/', import.meta.url);
  for (const name of ['design.css', 'theme.js']) {
    const response = await fetch(base + '/floorplan/' + name);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), await readFile(new URL(name, sharedAssets), 'utf8'));
  }
  const font = await fetch(base + '/floorplan/fonts/inter-latin-wght-normal.woff2');
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString(), 'wOF2');
});
