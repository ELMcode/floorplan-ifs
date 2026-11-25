import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function loadReleases(filename) {
  const config = path.resolve(filename);
  const input = JSON.parse((await readFile(config, 'utf8')).replace(/^\uFEFF/, ''));
  if (!Array.isArray(input?.releases) || input.releases.length < 1 || input.releases.length > 2) {
    throw new Error('The configuration needs one or two releases.');
  }
  const root = value => typeof value === 'string' && value.trim() ? path.resolve(path.dirname(config), value) : undefined;
  const releases = input.releases.map(entry => {
    const result = { label: entry?.label, core: root(entry?.core), cust: root(entry?.cust) };
    if (entry?.studio !== undefined) {
      const jar = root(entry.studio?.jar);
      const java = root(entry.studio?.java);
      const target = typeof entry.studio?.target === 'string' ? entry.studio.target.toUpperCase() : '';
      const release = /^(\d{2})[.R]([12])(?:\.\d+)?$/i.exec(result.label ?? '');
      if (!jar || !java || !/^\d{2}R[12]-(?:GA|EA)$/.test(target) ||
          (release && target !== release[1] + 'R' + release[2] + '-GA')) {
        throw new Error('Local IFS validation needs Java, a build tools JAR and an engine target matching the release.');
      }
      result.studio = { java, jar, expectedTarget: target };
    }
    return result;
  });
  if (releases.some(entry => typeof entry.label !== 'string' || !entry.label.trim() || !entry.core)) {
    throw new Error('Each release needs a label and a Core directory.');
  }
  return releases;
}
