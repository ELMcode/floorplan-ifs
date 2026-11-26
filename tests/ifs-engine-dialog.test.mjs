import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const ui = vm.createContext({});
vm.runInContext(readFileSync(new URL('../ifs/assets/engine-dialog.js', import.meta.url), 'utf8'), ui);

test('engine recommendations use workspace target priority, exact available builds, and numeric build ordering', () => {
  const ga = '25R2-GA', su = '25R2-SU6';
  const older = { target: ga, build: '25.2.99', download: 'official' };
  const newer = { target: ga, build: '25.2.100', download: 'official' };
  const service = { target: su, build: '25.2.1', id: 'installed' };
  const selection = { targets: [su, ga], offers: [older, newer, { target: '26R1-EA', build: '26.1', download: 'official' },
    { target: su, build: '25.2.2' }], installed: [] };
  assert.equal(ui.recommendedEngine(selection), newer);
  selection.installed.push(service);
  assert.equal(ui.recommendedEngine(selection), service);
  selection.targets = ['22R2-GA'];
  assert.equal(ui.recommendedEngine(selection), undefined);
});

test('engine installation progress describes byte totals only when supplied and distinguishes verification from selection', () => {
  assert.match(ui.engineInstallStatus({ phase: 'download', received: 2097152, total: 4194304 }), /2.0 MiB of 4.0 MiB/);
  assert.doesNotMatch(ui.engineInstallStatus({ phase: 'download', received: 2097152 }), /of|undefined/);
  assert.match(ui.engineInstallStatus({ phase: 'verify' }), /signature/);
  assert.match(ui.engineInstallStatus({ phase: 'register' }), /Selecting/);
});

test('an exact build reuses the active VS Code or archived copy before any other installed copy', () => {
  const offer = { target: '25R2-GA', build: '25.2.0.201', download: 'official' };
  const kit = { ...offer, location: 'VS Code', id: 'kit' };
  const archive = { ...offer, location: 'Workspace archive', id: 'archive' };
  const unknown = { target: offer.target, id: 'unknown' };
  const selection = { installed: [archive, kit, unknown], selected: kit };
  assert.equal(ui.localEngineCopy(selection, offer), kit);
  selection.selected = archive;
  assert.equal(ui.localEngineCopy(selection, offer), archive);
  selection.selected = unknown;
  assert.equal(ui.localEngineCopy(selection, offer), archive);
  assert.equal(ui.localEngineCopy(selection, { ...offer, build: '25.2.0.202' }), undefined);
  assert.equal(ui.localEngineCopy(selection, { ...offer, target: '22R2-GA' }), undefined);
});
