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
  assert.equal(result.limited, true);
  const files = filesFromZip(result.bytes);
  assert.equal(files.get(`workspace/${entry}`), source);
  assert.match(files.get(`core/${coreEntry}`), /layer Core;/);
  const manifest = JSON.parse(files.get('floorplan-snapshot.json'));
  assert.equal(manifest.target, '23R2-GA');
  assert.equal(manifest.requiresCoreFiles, true);
  assert.equal(manifest.files.find(file => file.path === result.entry).sha256, createHash('sha256').update(source).digest('hex'));
  assert.match(files.get('README.txt'), /File > Open Project/);
  assert.match(files.get('README.txt'), /Static Code Analysis/);
  assert.match(files.get('README.txt'), /23R2-GA/);
  assert.match(files.get('README.txt'), /Core Files to a separate, complete local copy/);
  assert.match(files.get('README.txt'), /core\/ directory preserves the bounded Core inputs/);
  assert.match(files.get('nbproject/project.xml'), /ifs\.dev\.nb\.project\.custom/);
  assert.match(files.get('nbproject/project.properties'), /^applications.version=23R2-GA$/m);
  assert.doesNotMatch(files.get('nbproject/project.properties'), /jdbc|password|connections/i);
  assert.match(files.get('workspace/layers.ini'), /^Cust=/m);
  assert.deepEqual([...files.keys()].sort(), ['README.txt', `core/${coreEntry}`, 'floorplan-snapshot.json', `workspace/${entry}`,
    'nbproject/project.xml', 'nbproject/project.properties', 'workspace/layers.ini'].sort());
});

test('marks a Cust snapshot with missing Core context and excludes Cust code from a Core project', () => {
  const cust = studioReviewBundle({ target: '23R2-GA', entry, entryLayer: 'Cust', documents: [documents[0]] });
  assert.equal(cust.limited, true);
  assert.match(filesFromZip(cust.bytes).get('README.txt'), /Core Files to a separate, complete local copy/);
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

test('exports the unique same-component model when the implementation edge faces the selected file', async () => {
  const implementation = 'syntest/source/syntest/database/Audit.plsql';
  const model = 'syntest/model/syntest/Audit.entity';
  const profile = 'syntest/deploy.ini';
  const files = [
    { path: implementation, kind: 'plsql', name: 'Audit' },
    { path: model, kind: 'entity', name: 'audit' },
    { path: profile, kind: 'component', name: 'SYNTEST' },
    { path: 'unrelated/model/unrelated/Audit.entity', kind: 'entity', name: 'Audit', component: 'UNRELATED' },
    { path: model, kind: 'entity', name: 'Audit', layer: 'Cust' },
  ].map(file => ({ layer: 'Core', component: 'SYNTEST', bytes: 5, ...file }));
  const index = { files, components: new Map([['SYNTEST', [0, 1, 2, 4]], ['UNRELATED', [3]]]),
    out: [[], [{ kind: 'implementation', source: 1, target: 0 }], [], [], []] };
  const copy = await studioSources(index, 0, async (_, id) => `file ${id}`, { separateLayers: true });
  assert.deepEqual(copy.documents.map(document => document.path), [implementation, model, profile]);
  assert.equal(copy.limited, false);
  const archive = filesFromZip(studioReviewBundle({ ...copy, target: '23R2-GA' }).bytes);
  assert.equal(archive.get(`workspace/${model}`), 'file 1');
  assert.equal(archive.get(`workspace/${profile}`), 'file 2');
  assert.deepEqual((await studioSources(index, 0, async (_, id) => `file ${id}`)).documents.map(document => document.path),
    [implementation, profile]);
});

test('explains a missing or ambiguous companion and a missing deployment profile in the archive', async () => {
  const implementation = 'syntest/source/syntest/database/Audit.plsql';
  for (const modelPaths of [[], ['syntest/model/syntest/Audit.entity', 'syntest/alternate/model/syntest/Audit.entity']]) {
    const files = [{ path: implementation, kind: 'plsql' }, ...modelPaths.map(path => ({ path, kind: 'entity' }))]
      .map(file => ({ ...file, name: 'Audit', layer: 'Core', bytes: 4, component: 'SYNTEST' }));
    const index = { files, components: new Map([['SYNTEST', files.map((_, id) => id)]]), out: files.map(() => []) };
    const copy = await studioSources(index, 0, async () => 'text', { separateLayers: true });
    assert.equal(copy.missingCompanion, true);
    assert.equal(copy.missingDeployment, true);
    const bundle = studioReviewBundle({ ...copy, target: '23R2-GA' });
    assert.equal(bundle.limited, true);
    assert.equal(bundle.files, 1);
    const readme = filesFromZip(bundle.bytes).get('README.txt');
    assert.match(readme, /could not identify a unique companion model/);
    assert.match(readme, /could not find deploy.ini/);
  }
});
