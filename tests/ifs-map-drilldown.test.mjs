import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../ifs/assets/ifs-map-source.js', import.meta.url), 'utf8');
const scope = { release: 0, generation: 13 };
function viewer(path, fetch) {
  const origin = 'http://127.0.0.1:63000';
  const assigned = [];
  const location = { origin, href: origin + path, assign: url => assigned.push(url) };
  const window = {};
  vm.runInNewContext(script, { window, location, URL, URLSearchParams, fetch });
  return { nav: window.ifsMapNavigation, location, assigned };
}

test('file impact links restore the selected file, component, filters, page and index generation', () => {
  const { nav, location } = viewer('/map?component=DEMO&level=files&q=abc&page=2#s=n%3Aartifact-80');
  const next = nav.child(scope, { id: 80, direction: 'both' }, { s: 'n:artifact-80' });
  location.href = new URL(next, location.origin).href;
  const parent = nav.parent(scope);
  assert.equal(parent.hash, '#s=n%3Aartifact-80');
  assert.deepEqual(Object.fromEntries(parent.searchParams), { component: 'DEMO', level: 'files', q: 'abc', page: '2', release: '0', generation: '13' });
  assert.equal(nav.parentLabel(parent), 'Back to file map');
  for (const wrong of ['https://elsewhere.invalid/map?release=0&generation=13', '/api/source?release=0&generation=13',
    '/map?release=0&generation=12', '/map?release=1&generation=13', '/map?release=0&generation=13&export=1']) {
    location.href = location.origin + '/map?' + new URLSearchParams({ parentMap: wrong });
    assert.equal(nav.parent(scope), null);
  }
});

test('the direct editor action checks the current source on each click and discards superseded selections', async () => {
  let response, finish, query;
  const { nav, assigned } = viewer('/map', async url => {
    query = new URL(url, 'http://127.0.0.1').searchParams;
    await new Promise(resolve => { finish = resolve; });
    return { ok: response.ok, json: async () => response };
  });
  const editor = { isConnected: true, closest: () => null }, status = {}, show = {};
  const container = { querySelector: key => ({ '[data-ifs-editor]': editor, '[data-ifs-source]': show, '[data-ifs-source-status]': status })[key] };
  const press = async result => { const pending = editor.onclick(); response = result; finish(); await pending; };
  nav.bindSource(container, scope, 7, 18);
  const staleSelection = editor.onclick();
  nav.bindSource(container, scope, 3, 9);
  response = { ok: true, line: 18, editor: 'vscode://file/test/Old.plsql:18' };
  finish();
  await staleSelection;
  assert.deepEqual(assigned, []);
  await press({ ok: true, line: 9, editor: 'vscode://file/test/Unit.plsql:9' });
  assert.deepEqual(Object.fromEntries(query), { release: '0', generation: '13', id: '3', line: '9' });
  assert.deepEqual(assigned, ['vscode://file/test/Unit.plsql:9']);
  for (const url of ['https://example.invalid/', 'vscode://other/test:9', 'vscode://file/test:99']) {
    await press({ ok: true, line: 9, editor: url });
    assert.match(status.textContent, /no valid VS Code link/);
  }
  await press({ ok: false, error: 'Index changed' });
  assert.equal(status.textContent, 'Index changed');
  assert.equal(assigned.length, 1);
});
