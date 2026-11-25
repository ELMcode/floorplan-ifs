import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { studioTarget } from './studio-engine.mjs';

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
      const target = studioTarget({ ...result, studio: { expectedTarget: entry.studio?.target } });
      if (!entry.studio || typeof entry.studio !== 'object' || Array.isArray(entry.studio) || !target ||
          (!jar && entry.studio.jar !== undefined) || (!java && entry.studio.java !== undefined)) {
        throw new Error('Local IFS validation needs an engine target matching the release and valid paths for any overrides.');
      }
      result.studio = { ...(java && { java }), ...(jar && { jar }), expectedTarget: target };
    }
    return result;
  });
  if (releases.some(entry => typeof entry.label !== 'string' || !entry.label.trim() || (!entry.core && !entry.cust))) {
    throw new Error('Each release needs a label and a Core or Cust directory.');
  }
  if (releases.length === 2 && Boolean(releases[0].core) !== Boolean(releases[1].core)) {
    throw new Error('Provide Core in both releases to compare a Core upgrade.');
  }
  return releases;
}
