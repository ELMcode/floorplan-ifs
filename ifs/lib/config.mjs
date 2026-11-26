import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { studioReleaseEvidence } from './studio-engine.mjs';

export async function loadReleases(filename) {
  const config = path.resolve(filename);
  const input = JSON.parse((await readFile(config, 'utf8')).replace(/^\uFEFF/, ''));
  if (!Array.isArray(input?.releases) || input.releases.length < 1 || input.releases.length > 2) {
    throw new Error('The configuration needs one or two releases.');
  }
  if (input.aiLocalOnly !== undefined && typeof input.aiLocalOnly !== 'boolean') throw new Error('aiLocalOnly must be a boolean.');
  const root = value => typeof value === 'string' && value.trim() ? path.resolve(path.dirname(config), value) : undefined;
  const releases = await Promise.all(input.releases.map(async entry => {
    const result = { label: entry?.label, core: root(entry?.core), cust: root(entry?.cust) };
    if (input.aiLocalOnly === true) result.aiLocalOnly = true;
    if (entry?.studio !== undefined) {
      const jar = root(entry.studio?.jar);
      const java = root(entry.studio?.java);
      const evidence = await studioReleaseEvidence({ ...result, studio: { expectedTarget: entry.studio?.target } });
      const target = evidence.targets.at(-1);
      if (!entry.studio || typeof entry.studio !== 'object' || Array.isArray(entry.studio) || !target ||
          (!jar && entry.studio.jar !== undefined) || (!java && entry.studio.java !== undefined) ||
          (entry.studio.offlineDesktop !== undefined && typeof entry.studio.offlineDesktop !== 'boolean')) {
        throw new Error('Local IFS validation needs an engine target matching the release and valid paths for any overrides.');
      }
      const builds = entry.studio.builds;
      if (builds !== undefined && (!Array.isArray(builds) || builds.length > 64 || builds.some(item =>
        !item || !evidence.targets.includes(item.target) || !root(item.jar) ||
        typeof item.build !== 'string' || !/^[a-z0-9][a-z0-9._+-]{0,79}$/i.test(item.build)))) {
        throw new Error('Each Studio archive needs a compatible target, build version and local JAR path.');
      }
      result.studio = { ...(java && { java }), ...(jar && { jar }),
        ...(entry.studio.offlineDesktop === true && { offlineDesktop: true }),
        ...((entry.studio.target !== undefined || jar) && { expectedTarget: target }),
        ...(builds && { builds: builds.map(({ target, build, jar }) => ({ target, build, jar: root(jar) })) }) };
    }
    return result;
  }));
  if (releases.some(entry => typeof entry.label !== 'string' || !entry.label.trim() || (!entry.core && !entry.cust))) {
    throw new Error('Each release needs a label and a Core or Cust directory.');
  }
  if (releases.length === 2 && Boolean(releases[0].core) !== Boolean(releases[1].core)) {
    throw new Error('Provide Core in both releases to compare a Core upgrade.');
  }
  return releases;
}

export async function releasesFromOptions(values) {
  const individual = ['core', 'cust', 'label', 'previous-core', 'previous-cust', 'previous-label'];
  if (values.config) {
    if (individual.some(option => values[option] !== undefined)) throw new Error('Use --config or individual release options.');
    const config = await loadReleases(values.config);
    if (new Set(config.map(entry => entry.label.trim())).size !== config.length) throw new Error('Release labels must be unique.');
    return config;
  }
  if (!values.core && !values.cust) throw new Error('Provide an IFS source with --config, --core or --cust.');
  if (!values['previous-core'] && (values['previous-cust'] || values['previous-label'])) throw new Error('Provide --previous-core first.');
  if (values['previous-core'] && !values.core) throw new Error('Provide --core when comparing with --previous-core.');
  const config = [{ label: values.label ?? 'Current', core: values.core, cust: values.cust }];
  if (values['previous-core']) config.unshift({ label: values['previous-label'] ?? 'Previous', core: values['previous-core'],
    cust: values['previous-cust'] ?? values.cust });
  if (new Set(config.map(entry => entry.label.trim())).size !== config.length ||
      config.some(entry => !entry.label.trim())) throw new Error('Release labels must be unique and non-empty.');
  return config;
}
