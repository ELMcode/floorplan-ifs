import { dbName } from './parse.mjs';

export function oracleTargets(file) {
  const targets = new Map();
  function add(family, name) {
    if (/^[A-Z][A-Z0-9_$#]{0,127}$/.test(name)) targets.set(family + ':' + name, { family, name });
  }
  for (const name of file.packages ?? []) add('package', name.toUpperCase());
  if (!targets.size && ['plsql', 'plsvc'].includes(file.kind)) {
    add('package', dbName(file.name) + (file.kind === 'plsvc' ? '_SVC' : '_API'));
  }
  for (const relation of file.databaseRelations ?? []) {
    if (['table','view'].includes(relation.kind)) add(relation.kind, relation.name);
  }
  return [...targets.values()];
}
