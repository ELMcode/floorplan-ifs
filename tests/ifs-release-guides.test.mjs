import assert from 'node:assert/strict';
import test from 'node:test';
import { guideRelease } from '../ifs/assets/ifs-tools.mjs';
import { evidenceWorkspace } from '../ifs/assets/upgrade-evidence.mjs';

test('release guides use Foundation metadata, then the label or Core folder, independently of the generator selection', () => {
  assert.deepEqual(guideRelease({ label: '23.2.7' }), { family: '23R2', apiBound: '23R2 SU7', readiness: false });
  for (const label of ['25r2 SU6', '25R2-SU6', '25R2 Service Update 6', '25_2_6']) {
    assert.deepEqual(guideRelease({ label }), { family: '25R2', apiBound: '25R2 SU6', readiness: true });
  }
  assert.equal(guideRelease({ label: '26R1-EA' }).apiBound, undefined);
  assert.equal(guideRelease({ label: '26R2 GA' }).apiBound, '26R2 GA');
  const named = { label: 'Quarterly upgrade', studioEngine: { target: '25R2-GA' } };
  assert.deepEqual(guideRelease(named), {});
  for (const basis of ['Core fndbas/source/version.txt', 'Core folder name']) {
    assert.equal(guideRelease({ ...named, studioSelection: { basis, value: '24.1.0' } }).family, '24R1');
  }
  assert.equal(guideRelease({ label: '25.2.6', studioSelection: { basis: 'Core fndbas/source/version.txt', value: '23.2.7' } }).family, '23R2');
  for (const label of ['', 'Client 25R2', '25R2-old', '25.3.1', 'https://example.invalid/25r2']) {
    assert.deepEqual(guideRelease({ label }), {});
  }
});

class Element {
  constructor(tag) { this.tag = tag; this.children = []; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  add(option) {
    if (!this.children.length) this.value = option.value;
    this.append(option);
  }
  addEventListener() {}
  setAttribute(name, value) { this[name] = value; }
  *descendants() {
    for (const child of this.children) {
      if (child instanceof Element) { yield child; yield* child.descendants(); }
    }
  }
}

test('switching the evidence review updates both the tools and import choices, and preserves each open review', t => {
  globalThis.document = { createElement: tag => new Element(tag) };
  globalThis.Option = class extends Element {
    constructor(label, value) { super('option'); this.textContent = label; this.value = value; }
  };
  t.after(() => { delete globalThis.document; delete globalThis.Option; });
  const releases = ['23.2.7', '25.2.6', 'Unlabeled project', '25R1', '26.1.0', '29R2'].map(label => ({ label }));
  const info = { token: 'fixture', releases };
  const open = release => evidenceWorkspace({ release, info, generation: 1 });
  const target = open(1);
  for (const [index, targetFamily, readiness] of [
    [1, '25r2', true], [0, null, false], [2, null, false], [3, '25r1', false], [4, '26r1', true], [5, null, false], [1, '25r2', true]
  ]) {
    const nodes = [...open(index).descendants()];
    const links = nodes.filter(node => node.tag === 'a');
    assert.equal(nodes.filter(node => node.tag === 'strong').some(node => node.textContent === 'Delivery Continuity readiness'), readiness);
    assert.ok(nodes.every(node => !/25R2 Readiness Tool/i.test(node.textContent || '')));
    assert.equal(nodes.some(node => node.tag === 'option' && node.value === 'readiness'), readiness);
    assert.equal(links.some(link => link.href.endsWith('Readiness-and-Preparation-Tools.pdf')), readiness);
    for (const name of ['Configuration Analyzer', 'Page Rebase Designer']) {
      const link = links.find(link => link['aria-label'].startsWith(name + ' ·'));
      if (targetFamily) assert.ok(link.href.startsWith('https://docs.ifs.com/techdocs/' + targetFamily + '/'));
      else assert.equal(link.href, 'https://docs.ifs.com/');
    }
    assert.ok(links.some(link => link.href.endsWith('/stories/api_diff')));
    assert.ok(links.some(link => link.href.includes('/techdocs/ale/en/')));
  }
  assert.equal(open(1), target);
});
