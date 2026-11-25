import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function loadReleases(filename) {
  const config = path.resolve(filename);
  const input = JSON.parse((await readFile(config, 'utf8')).replace(/^\uFEFF/, ''));
  if (!Array.isArray(input?.releases) || input.releases.length < 1 || input.releases.length > 2) {
    throw new Error('The configuration needs one or two releases.');
  }
  const root = value => typeof value === 'string' && value.trim() ? path.resolve(path.dirname(config), value) : undefined;
  const releases = input.releases.map(entry => ({ label: entry?.label, core: root(entry?.core), cust: root(entry?.cust) }));
  if (releases.some(entry => typeof entry.label !== 'string' || !entry.label.trim() || !entry.core)) {
    throw new Error('Each release needs a label and a Core directory.');
  }
  return releases;
}
