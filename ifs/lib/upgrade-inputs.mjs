import path from 'node:path';

// Before delivery, index the same physical Cust against both Core trees.
export function withBaselineCust(releases) {
  const [before, after] = releases;
  if (before?.core && before.cust && after?.core && !after.cust) return [before, { ...after, cust: before.cust }];
  return releases;
}

export function upgradeStage(releases, indexes = []) {
  if (releases.length !== 2 || !releases.every(release => release.core && release.cust)) return null;
  const [before, after] = releases.map((release, i) => indexes[i]?.roots.Cust ?? release.cust);
  return path.relative(before, after) === '' ? 'preparation' : 'delivery';
}
