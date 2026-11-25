import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { studioReviewBundle } from '../ifs/lib/studio-review.mjs';
import { studioSources } from '../ifs/lib/studio-sources.mjs';

function filesFromZip(bytes) {
  const files = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0);
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const start = offset + 30 + nameLength + bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 30, offset + 30 + nameLength);
    files.set(name, bytes.toString('utf8', start, start + size));
    offset = start + size;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), files.size);
  return files;
}

const entry = 'syntest/model/syntest/Audit-Cust.projection';
const coreEntry = 'syntest/model/syntest/Audit.projection';
const source = 'projection Audit;\ncomponent SYNTEST;\nlayer Cust;\n-- Straße\n';
const documents = [{ path: entry, layer: 'Cust', text: source }, {
  path: coreEntry, layer: 'Core', text: source.replace('layer Cust;', 'layer Core;'),
}];

test('exports a deterministic bounded Studio snapshot with separate Core and Cust folders', () => {
  const settings = { target: '23R2-GA', entry, entryLayer: 'Cust', documents, limited: false };
  const result = studioReviewBundle(settings);
  assert.deepEqual(result.bytes, studioReviewBundle(settings).bytes);
  assert.equal(result.filename, 'Floorplan-IFS-Studio-23R2-GA.zip');
  assert.equal(result.entry, `workspace/${entry}`);
  assert.equal(result.files, 2);
  const files = filesFromZip(result.bytes);
  assert.equal(files.get(`workspace/${entry}`), source);
  assert.match(files.get(`core/${coreEntry}`), /layer Core;/);
  const manifest = JSON.parse(files.get('floorplan-snapshot.json'));
  assert.equal(manifest.target, '23R2-GA');
  assert.equal(manifest.files.find(file => file.path === result.entry).sha256, createHash('sha256').update(source).digest('hex'));
  assert.match(files.get('README.txt'), /Existing/);
  assert.match(files.get('README.txt'), /Static Code Analysis/);
  assert.match(files.get('README.txt'), /23R2-GA/);
  assert.deepEqual([...files.keys()].sort(), ['README.txt', `core/${coreEntry}`, 'floorplan-snapshot.json', `workspace/${entry}`].sort());
});

test('marks a Cust snapshot with missing Core context and excludes Cust code from a Core project', () => {
  const cust = studioReviewBundle({ target: '23R2-GA', entry, entryLayer: 'Cust', documents: [documents[0]] });
  assert.equal(cust.limited, true);
  assert.match(filesFromZip(cust.bytes).get('README.txt'), /Core context is missing/);
  const core = studioReviewBundle({ target: '23R2-GA', entry: coreEntry, entryLayer: 'Core', documents });
  assert.equal(core.files, 1);
  assert.equal(core.limited, true);
  assert.equal(filesFromZip(core.bytes).has(`workspace/${entry}`), false);
});

test('rejects traversal, unrelated executable files, colliding paths and invalid entry layers', () => {
  const settings = { target: '23R2-GA', entry, entryLayer: 'Cust', documents };
  for (const extra of [
    { path: '../outside.plsql', layer: 'Cust', text: '' },
    { path: 'scripts/start.exe', layer: 'Cust', text: '' },
    { path: entry.toUpperCase(), layer: 'Cust', text: '' },
  ]) {
    assert.throws(() => studioReviewBundle({ ...settings, documents: [...documents, extra] }), { code: 'STUDIO_REVIEW_INPUT' });
  }
  assert.throws(() => studioReviewBundle({ ...settings, entryLayer: 'wrong' }), { code: 'STUDIO_REVIEW_INPUT' });
  assert.throws(() => studioReviewBundle({ ...settings, target: '../../invalid' }), { code: 'STUDIO_REVIEW_INPUT' });
});

test('preserves paths and deployment profiles independently by layer for manual Studio snapshots', async () => {
  const profile = 'syntest/deploy.ini';
  const entries = [{ path: entry, kind: 'projection', layer: 'Cust' }, { path: entry, kind: 'projection', layer: 'Core' },
    { path: profile, kind: 'component', layer: 'Core' }, { path: profile, kind: 'component', layer: 'Cust' }];
  const index = { files: entries.map(file => ({ ...file, component: 'SYNTEST', bytes: 1 })),
    components: new Map([['SYNTEST', [0, 1, 2, 3]]]), out: [[{ kind: 'layers', target: 1 }], [], [], []] };
  const sources = await studioSources(index, 0, async (_, id) => String(id), { separateLayers: true });
  assert.equal(sources.entryLayer, 'Cust');
  assert.deepEqual(sources.documents.map(({ path, layer }) => [path, layer]).sort(),
    [[entry, 'Core'], [entry, 'Cust'], [profile, 'Core'], [profile, 'Cust']].sort());
  const flat = await studioSources(index, 0, async (_, id) => String(id));
  assert.equal(flat.documents.length, 2);
  assert.equal(flat.entryLayer, undefined);
});
