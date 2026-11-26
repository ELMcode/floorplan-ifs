const identifier = /^[A-Z][A-Z0-9_$#]{0,127}$/;
const families = { package: ['PACKAGE', 'PACKAGE BODY'], view: ['VIEW'], table: ['TABLE'] };
const maxDiagnostics = 20;
const maxDependencies = 50;

export function dictionaryQuery({ owner, name, family }) {
  if (!identifier.test(owner) || !identifier.test(name) || !Object.hasOwn(families, family)) {
    throw new Error('Choose an unquoted Oracle owner and object name.');
  }
  const types = families[family].map(type => "'" + type + "'").join(', ');
  const filter = (nameColumn, typeColumn) => "owner = '" + owner + "' AND " + nameColumn + " = '" + name + "' AND " + typeColumn + ' IN (' + types + ')';
  const nested = (view, fields, order, condition, limit) => {
    const columns = fields.map(([key, column]) => "'" + key + "' VALUE " + column).join(', ');
    return "COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT(" + columns + ") ORDER BY " + order + " RETURNING CLOB)\n" +
      "    FROM (SELECT * FROM SYS." + view + " WHERE " + condition + "\n" +
      "          ORDER BY " + order + " FETCH FIRST " + limit + " ROWS ONLY)), TO_CLOB('[]')) FORMAT JSON";
  };
  return [
    "SELECT JSON_OBJECT('format' VALUE 'floorplan-oracle-1',",
    "  'owner' VALUE '" + owner + "', 'name' VALUE '" + name + "', 'family' VALUE '" + family + "',",
    "  'observed' VALUE TO_CHAR(SYS_EXTRACT_UTC(SYSTIMESTAMP), 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),",
    "  'objects' VALUE " + nested('ALL_OBJECTS', [['type','object_type'],['status','status']], 'object_type', filter('object_name','object_type') + ' AND subobject_name IS NULL', 3) + ',',
    "  'diagnostics' VALUE " + nested('ALL_ERRORS', [['type','type'],['severity','attribute'],['number','message_number'],['line','line'],['column','position']], 'type, sequence', filter('name','type'), maxDiagnostics + 1) + ',',
    "  'dependencies' VALUE " + nested('ALL_DEPENDENCIES', [['sourceType','type'],['owner','referenced_owner'],['name','referenced_name'],['type','referenced_type'],['remote','CASE WHEN referenced_link_name IS NULL THEN 0 ELSE 1 END']], 'type, referenced_owner, referenced_name, referenced_type, referenced_link_name', filter('name','type'), maxDependencies + 1),
    '  RETURNING CLOB) AS metadata_json FROM SYS.DUAL;',
  ].join('\n');
}

const integer = value => Number.isSafeInteger(value) && value >= 0;
const label = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\u0000-\u001f]/.test(value);

export function readDictionaryEvidence(text, target) {
  if (typeof text !== 'string' || text.length > 128 * 1024) throw new Error('Paste the JSON value for one object (up to 128 KB).');
  let value;
  try { value = JSON.parse(text.trim()); } catch { throw new Error('Copy the complete METADATA_JSON cell, including its braces.'); }
  if (value?.format !== 'floorplan-oracle-1' || ['owner','name','family'].some(key => value[key] !== target[key])) {
    throw new Error('This result belongs to a different object, owner, or query format.');
  }
  const types = families[target.family];
  const validRows = (rows, max, valid) => Array.isArray(rows) && rows.length <= max && rows.every(row => row && valid(row));
  if (!types || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.observed) || !Number.isFinite(Date.parse(value.observed)) ||
      !validRows(value.objects, 3, row => types.includes(row.type) && ['VALID','INVALID','N/A'].includes(row.status)) ||
      !validRows(value.diagnostics, maxDiagnostics + 1, row => types.includes(row.type) && ['ERROR','WARNING'].includes(row.severity) &&
        integer(row.line) && integer(row.column) && integer(row.number)) ||
      !validRows(value.dependencies, maxDependencies + 1, row => types.includes(row.sourceType) && label(row.name) &&
        label(row.owner) && label(row.type) && [0,1].includes(row.remote))) {
    throw new Error('The dictionary result is incomplete or contains unexpected values.');
  }
  return { observed: value.observed, objects: value.objects, diagnostics: value.diagnostics.slice(0, maxDiagnostics),
    dependencies: value.dependencies.slice(0, maxDependencies), moreDiagnostics: value.diagnostics.length > maxDiagnostics,
    moreDependencies: value.dependencies.length > maxDependencies };
}

