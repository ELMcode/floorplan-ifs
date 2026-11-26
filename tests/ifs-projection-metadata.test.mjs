import assert from 'node:assert/strict';
import test from 'node:test';
import { compareProjection } from '../ifs/assets/projection-metadata.mjs';
import { parseArtifact } from '../ifs/lib/parse.mjs';
import { projectionContract } from '../ifs/lib/projection-contract.mjs';

test('projection contract uses direct declarations, original case and exact source lines', () => {
  const source = ['projection AuditHandling;', 'component SYNTEST;', 'layer Core;', '// entityset NotReal for Fake;',
    'entityset VisibleSet', '  for CaseSensitiveRecord;', 'entityset OtherSet /* conditional */ for Other;',
    'entity SomeEntity {', '   entityset Nested for Unrelated;', '}'].join('\n');
  const file = parseArtifact('AuditHandling.projection', 'projection', 'Core', Buffer.from(source));
  assert.deepEqual(projectionContract(file, source), { name: 'AuditHandling', sets: [
    { name: 'VisibleSet', line: 5, type: 'CaseSensitiveRecord' }, { name: 'OtherSet', line: 7 },
  ] });
  assert.equal(projectionContract(file, null), undefined);
  assert.equal(projectionContract(file, source.replace('projection AuditHandling;', '// absent header;')), undefined);
});

test('metadata comparison keeps duplicate declarations, unresolved types and inherited membership uncertain', () => {
  const sets = ['D', 'D', 'Variant', 'Unknown', 'External'].map((name, i) => ({ name, type: 'CaseRecord', line: i + 1 }));
  const model = { extendsContainer: true, sets: new Map([
    ['Variant', { qualified: 'Demo.CASERECORD', verified: true, type: 'CASERECORD' }],
    ['External', { qualified: 'Shared.CaseRecord', verified: false, type: 'CaseRecord' }],
  ]) };
  assert.deepEqual(compareProjection({ sets }, model).map(row => row.status), ['Repeated source declaration',
    'Repeated source declaration', 'Set present · type differs', 'Inherited exposure unverified', 'Set present · type unverified']);
});
