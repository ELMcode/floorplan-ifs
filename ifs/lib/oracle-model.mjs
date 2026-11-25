const identifier = /^[A-Za-z][\w$#]*$/;
const sqlFiles = new Set(['plsql', 'plsvc', 'views']);
const tableFiles = new Set(['storage', 'cre', 'cdb', 'ddl', 'sql']);
const tableDdl = /^\s*CREATE\s+(?:(?:GLOBAL|PRIVATE)\s+TEMPORARY\s+)?TABLE\b\s*/i;
const tableApi = /^CREATE_(?:TEMPORARY_)?TABLE$/;
const bodyKinds = new Set(['plsql', 'plsvc', 'api', 'apy']);
const toDb = name => name.replace(/(?<=[A-Za-z0-9])([A-Z])/g, '_$1').toUpperCase();
const key = name => name.toUpperCase();
const associationName = name => name === key(name) ? name : toDb(name);
const unit = file => file.component + ':' + key(file.name);
const YES = /^(?:TRUE|YES|1)$/i;

function append(map, name, item) {
  if (!map.has(name)) map.set(name, []);
  map.get(name).push(item);
}

function lineNumbers(raw, breaks = lineBreaks(raw)) {
  return offset => {
    let low = 0, high = breaks.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (breaks[middle] < offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
}

function lineBreaks(raw) {
  const breaks = [-1];
  for (let i = raw.indexOf('\n'); i >= 0; i = raw.indexOf('\n', i + 1)) breaks.push(i);
  return breaks;
}

function xmlText(value) {
  const text = value.trim();
  if (text.startsWith('<![CDATA[') && text.endsWith(']]>')) return text.slice(9, -3).trim();
  const xmlChars = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };
  return text.replace(/&(amp|apos|gt|lt|quot|#\d+|#x[\da-f]+);/gi, (match, entity) => {
    if (entity[0] !== '#') return xmlChars[entity.toLowerCase()];
    const code = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

const xmlTags = new Map();
function tagMatch(raw, name) {
  if (!xmlTags.has(name)) xmlTags.set(name, new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}\\s*>`, 'i'));
  return xmlTags.get(name).exec(raw);
}

function tag(raw, name) {
  const found = tagMatch(raw, name);
  return found ? xmlText(found[1]) : '';
}

function dbIdentifier(value) {
  return identifier.test(value) ? key(value) : undefined;
}

const textTypes = /^(?:ALPHA|TEXT|STRING|VARCHAR2?|CHAR|NCHAR|NVARCHAR2|CHARACTER)$/;
const numericTypes = /^(?:NUMBER|NUMERIC|DECIMAL|INTEGER|INT|PLS_INTEGER|BINARY_INTEGER|SIMPLE_INTEGER|POSITIVE|NATURAL|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|IDENTITY)$/;

function datatype(raw, length, modelType = false) {
  const value = raw?.trim().toUpperCase();
  const anchor = /^(?:(?:IFSAPP|&AO)\s*\.\.?\s*)?([A-Z][\w$#]*)\s*\.\s*([A-Z][\w$#]*)\s*%\s*TYPE$/.exec(value);
  if (anchor) return { kind: 'column', relation: anchor[1], column: anchor[2] };
  const name = /^([A-Z][A-Z0-9_]*)(?:\s*\(\s*(\d+)\s*(CHAR|BYTE)?(?:\s*,\s*-?\d+)?\s*\))?(?:\s+(?:WITH(?: LOCAL)? TIME ZONE))?$/.exec(value);
  if (!name) return undefined;
  const [, type, size, unit] = name;
  if (textTypes.test(type) || (modelType && type === 'ENUMERATION')) {
    const max = Number(length || size) || undefined;
    return { kind: 'type', family: 'TEXT', ...(max ? { length: max } : {}), ...(unit ? { unit } : {}) };
  }
  if (numericTypes.test(type)) return { kind: 'type', family: 'NUMBER' };
  if (type === 'DATE' || (modelType && /^(?:TIME|TIMESTAMP(?:_?UTC)?)$/.test(type))) return { kind: 'type', family: 'DATE' };
  if (type === 'TIMESTAMP') return { kind: 'type', family: 'TIMESTAMP' };
  if (/^(?:LONG_TEXT|CLOB|NCLOB)$/.test(type)) return { kind: 'type', family: 'CLOB' };
  if (/^(?:BINARY|BLOB)$/.test(type)) return { kind: 'type', family: 'BLOB' };
  if (/^(?:RAW|LONG_RAW)$/.test(type)) return { kind: 'type', family: 'RAW' };
  if (type === 'BOOLEAN' && !modelType) return { kind: 'type', family: 'BOOLEAN' };
  return undefined;
}

const typeLabel = type => type?.family + (type?.length ? `(${type.length})` : '');

function readEntity(raw, file) {
  const source = raw.replace(/<!--[\s\S]*?-->/g, comment => comment.replace(/[^\r\n]/g, ' '));
  if (YES.test(tag(source, 'ABSTRACT')) || YES.test(tag(source, 'IS_ABSTRACT'))) return undefined;
  const tableTag = tagMatch(source, 'DB_TABLE_NAME');
  const viewTag = tagMatch(source, 'DB_VIEW_NAME');
  const tableName = tableTag && dbIdentifier(xmlText(tableTag[1]));
  const viewName = viewTag && dbIdentifier(xmlText(viewTag[1]));
  const table = tableName ?? toDb(file.name) + '_TAB';
  const view = viewName ?? toDb(file.name);
  const lineAt = lineNumbers(source);
  const attributes = [];
  for (const match of source.matchAll(/<ATTRIBUTE\b[^>]*>([\s\S]*?)<\/ATTRIBUTE\s*>/gi)) {
    const nameTag = tagMatch(match[1], 'NAME');
    const name = nameTag ? xmlText(nameTag[1]) : '';
    if (!identifier.test(name)) continue;
    const rawType = key(tag(match[1], 'DATATYPE'));
    const enumeratedLookup = rawType === 'LOOKUP' && identifier.test(tag(match[1], 'ENUMERATION_NAME'));
    const expression = tag(match[1], 'DB_SQL_IMPLEMENTATION');
    const column = dbIdentifier(tag(match[1], 'DB_COLUMN_NAME')) ?? toDb(name);
    const viewColumn = dbIdentifier(tag(match[1], 'DB_VIEW_COLUMN_NAME'));
    const tableType = datatype(tag(match[1], 'DB_TABLE_COLUMN_DECLARE_TYPE'));
    const nameLine = lineAt(match.index + match[0].indexOf('>') + 1 + nameTag.index);
    attributes.push({ name, column, line: nameLine,
      type: datatype(enumeratedLookup ? 'ENUMERATION' : rawType, tag(match[1], 'LENGTH'), true), rawType,
      ...(enumeratedLookup ? { enumeratedLookup: true } : {}),
      ...(viewColumn ? { viewColumn } : {}), ...(tableType ? { tableType } : {}),
      ...(expression ? { expression: parseExpression(expression) ?? { kind: 'unknown' } } : {}),
      derived: YES.test(tag(match[1], 'IS_DERIVED')) || Boolean(expression),
      public: YES.test(tag(match[1], 'IS_PUBLIC')) && !YES.test(tag(match[1], 'EXCLUDE_GET_METHOD')),
      primary: YES.test(tag(match[1], 'IS_PRIMARY_KEY')) || YES.test(tag(match[1], 'IS_PARENT_KEY')),
    });
  }
  const uses = [];
  if (/<USE_DEFINITION\b/i.test(source)) {
    for (const association of source.matchAll(/<ASSOCIATION\b[^>]*>([\s\S]*?)<\/ASSOCIATION\s*>/gi)) {
      const target = tag(association[1], 'TO_ENTITY') || tag(association[1], 'REF_ENTITY');
      if (!identifier.test(target)) continue;
      for (const definition of association[1].matchAll(/<USE_DEFINITION\b[^>]*>([\s\S]*?)<\/USE_DEFINITION\s*>/gi)) {
        const column = tag(definition[1], 'COLUMN_NAME');
        const local = tag(definition[1], 'COLUMN_ALIAS') || column;
        if (identifier.test(column) && identifier.test(local)) uses.push({ target: key(target), column: associationName(column), local: associationName(local) });
      }
    }
  }
  return { attributes, ...(uses.length ? { uses } : {}), relations: [
    { name: table, kind: 'table', line: tableName ? lineAt(tableTag.index) : file.line, generated: true, ...(tableName ? { explicit: true } : {}) },
    { name: view, kind: 'view', line: viewName ? lineAt(viewTag.index) : file.line, generated: true, table, ...(viewName ? { explicit: true } : {}) },
  ] };
}

const quotePairs = { '[': ']', '{': '}', '(': ')', '<': '>' };

function skipSpecial(raw, start, opener, end) {
  if (opener === '--') {
    const newline = raw.indexOf('\n', end);
    return newline < 0 ? raw.length : newline;
  }
  if (opener === '/*') {
    const close = raw.indexOf('*/', end);
    return close < 0 ? raw.length : close + 2;
  }
  if (/q'/i.test(opener)) {
    const close = raw.indexOf((quotePairs[raw[end]] ?? raw[end]) + "'", end + 1);
    return close < 0 ? raw.length : close + 2;
  }
  const character = raw[end - 1];
  for (let close = raw.indexOf(character, end); close >= 0; close = raw.indexOf(character, close + 2)) {
    if (raw[close + 1] !== character) return close + 1;
  }
  return raw.length;
}

// Tokenize only candidate SQL statements. Quoted values contribute a datatype and length without retaining their contents.
function tokensOf(raw, start = 0, end = raw.length) {
  const lex = /--|\/\*|(?<![\w$#])n?q'|(?<![\w$#])n'|'|"|&[A-Za-z_]\w*|[A-Za-z][\w$#]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|=>|:=|[^\s]/gi;
  const tokens = [];
  const parents = [];
  lex.lastIndex = start;
  for (let match; (match = lex.exec(raw)) && match.index < end;) {
    const text = match[0];
    const index = tokens.length;
    let field;
    if (text === '--' || text === '/*' || /['"]$/.test(text)) {
      const close = skipSpecial(raw, match.index, text, lex.lastIndex);
      lex.lastIndex = close;
      if (text === '--' || text === '/*') continue;
      if (text === '"') {
        const quoted = raw.slice(match.index + 1, close - 1);
        field = { kind: 'identifier', value: Buffer.from(quoted.replaceAll('""', '"')).toString(), quoted: true };
      } else {
        const isAlternate = /q'/i.test(text);
        const content = raw.slice(match.index + text.length + Number(isAlternate), close - 1 - Number(isAlternate));
        const length = [...(isAlternate ? content : content.replaceAll("''", "'"))].length;
        field = { kind: 'literal', length, end: close };
      }
    } else if (identifier.test(text) || text[0] === '&') field = { kind: 'identifier', value: key(text) };
    else if (/^\.?\d/.test(text)) field = { kind: 'number', value: Number(text) };
    else field = { kind: 'syntax', value: text };
    if (text === ')') {
      const open = parents.pop();
      if (open !== undefined) {
        tokens[open].mate = index;
        field.mate = open;
      }
    }
    tokens.push({ ...field, offset: match.index, depth: parents.length, parent: parents.at(-1) });
    if (text === '(') parents.push(index);
  }
  return tokens;
}

const word = (token, value) => token?.value === value && !token.quoted;
const ident = token => token?.kind === 'identifier';

function splitAt(tokens, start, end, separator) {
  const ranges = [];
  let first = start;
  for (let i = start; i < end; i++) {
    if (word(tokens[i], '(') && tokens[i].mate < end) i = tokens[i].mate;
    else if (word(tokens[i], separator)) { ranges.push([first, i]); first = i + 1; }
  }
  if (first < end) ranges.push([first, end]);
  return ranges;
}

function literalBetween(raw, start, end) {
  const markers = /--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|['"]/g;
  for (const found of raw.slice(start, end).matchAll(markers)) {
    if (found[0] === "'" || found[0] === '"') return true;
  }
  return false;
}

export function sqlCallArity(masked, raw, open) {
  if (masked[open] !== '(' || masked.length !== raw.length) return null;
  let depth = 0, count = 0, start = open + 1;
  let present = false;
  // Bound the scan for malformed sources and leave calls with unsupported syntax unresolved.
  const limit = Math.min(masked.length, start + 65536);
  for (let i = start; i < limit; i++) {
    const ch = masked[i];
    if (ch === '(') depth++;
    if (!depth && (ch === ',' || ch === ')')) {
      const argument = present || literalBetween(raw, start, i);
      if (ch === ')') return argument ? count + 1 : count ? null : 0;
      if (!argument) return null;
      count++;
      present = false;
      start = i + 1;
      continue;
    }
    if (ch === ')') depth--;
    if (ch === ';' || (ch === '$' && /^\$(?:IF|THEN|ELSIF|ELSE|END)\b/i.test(masked.slice(i, i + 7)))) return null;
    if (!present && !/\s/.test(ch)) present = true;
  }
  return null;
}

function sqlParameters(member) {
  if (!['function', 'procedure', 'generated-method'].includes(member.kind) || typeof member.signature !== 'string' ||
    /\bVARIADIC\b|\.\.\.|…/i.test(member.signature)) return undefined;
  const tail = /(?:^|\s)RETURN\s+(.+)$/i.exec(member.signature);
  if (!tail && member.kind === 'function') return undefined;
  const params = tokensOf(member.signature, 0, tail?.index ?? member.signature.length);
  if (word(params.at(-1), ',') || params.some(token => (word(token, '(') || word(token, ')')) && token.mate === undefined)) return undefined;
  const ranges = splitAt(params, 0, params.length, ',');
  if (ranges.some(([start, end]) => end < start + 2 || !ident(params[start]) || !ident(params[start + 1]))) return undefined;
  return { params, ranges, returnType: tail?.[1],
    minimum: ranges.filter(([start, end]) => !params.slice(start, end).some(token => word(token, 'DEFAULT') || word(token, ':='))).length };
}

export function sqlParameterRange(member) {
  const parameters = sqlParameters(member);
  return parameters ? { min: parameters.minimum, max: parameters.ranges.length } : null;
}

function parseExpression(expression) {
  const tokens = tokensOf(expression);
  return expressionFrom(tokens, 0, tokens.length);
}

function expressionFrom(tokens, start, end) {
  while (word(tokens[start], '(') && tokens[start].mate === end - 1) { start++; end--; }
  const first = tokens[start];
  if (start >= end) return undefined;
  if (end === start + 1) {
    if (first.kind === 'literal' && first.length) return { kind: 'type', family: 'TEXT', length: first.length };
    if (first.kind === 'number') return { kind: 'type', family: 'NUMBER' };
    if (ident(first) && !word(first, 'NULL')) return { kind: 'column', column: first.value };
  }
  if (end === start + 2 && tokens[start + 1].kind === 'literal' && (word(first, 'DATE') || word(first, 'TIMESTAMP'))) {
    return { kind: 'type', family: first.value };
  }
  if (end === start + 3 && ident(first) && word(tokens[start + 1], '.') && ident(tokens[start + 2])) {
    return { kind: 'column', qualifier: first.value, column: tokens[start + 2].value };
  }
  if (!ident(first)) return undefined;
  const qualified = word(tokens[start + 1], '.') && ident(tokens[start + 2]);
  const open = start + (qualified ? 3 : 1);
  if (!word(tokens[open], '(') || tokens[open].mate !== end - 1) return undefined;
  if (qualified) {
    const args = splitAt(tokens, open + 1, end - 1, ',');
    return { kind: 'call', name: first.value + '.' + tokens[start + 2].value, arity: args.length };
  }
  if (word(first, 'CAST')) {
    const ranges = splitAt(tokens, open + 1, end - 1, 'AS');
    if (ranges.length !== 2) return undefined;
    const [typeStart, typeEnd] = ranges[1];
    return datatype(tokens.slice(typeStart, typeEnd).map(token => token.value).join(' '));
  }
  if (word(first, 'EXTRACT') && ident(tokens[open + 1]) && word(tokens[open + 2], 'FROM')) {
    const field = tokens[open + 1].value;
    if (/^(?:TIMEZONE_ABBR|TIMEZONE_REGION)$/.test(field)) return { kind: 'type', family: 'TEXT' };
    if (/^(?:YEAR|MONTH|DAY|HOUR|MINUTE|SECOND|TIMEZONE_HOUR|TIMEZONE_MINUTE)$/.test(field)) return { kind: 'type', family: 'NUMBER' };
  }
  if (!first.quoted && Object.hasOwn(casts, first.value)) return { kind: 'type', family: casts[first.value] };
  return undefined;
}

const casts = { TO_CHAR: 'TEXT', TO_NCHAR: 'TEXT', TO_NUMBER: 'NUMBER', TO_DATE: 'DATE', TO_TIMESTAMP: 'TIMESTAMP',
  TO_TIMESTAMP_TZ: 'TIMESTAMP', TO_CLOB: 'CLOB', TO_NCLOB: 'CLOB', TO_BLOB: 'BLOB', HEXTORAW: 'RAW', COUNT: 'NUMBER' };

const endFrom = new Set(['WHERE', 'GROUP', 'ORDER', 'HAVING', 'CONNECT', 'START', 'MODEL', 'OFFSET', 'FETCH', 'FOR', 'LOOP', 'RETURNING']);
const noAlias = new Set([...endFrom, 'UNION', 'INTERSECT', 'MINUS', 'EXCEPT', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL',
  'OUTER', 'CROSS', 'NATURAL', 'ON', 'USING', 'APPLY', 'SAMPLE', 'PARTITION', 'SUBPARTITION', 'VERSIONS', 'AS', 'SET', 'INTO']);
const keyword = new Set([...noAlias, 'SELECT', 'BY', 'FROM', 'DISTINCT', 'UNIQUE', 'ALL', 'CASE', 'WHEN', 'THEN', 'ELSE',
  'END', 'NULL', 'TRUE', 'FALSE', 'IS', 'AND', 'OR', 'NOT', 'LIKE', 'BETWEEN', 'IN', 'EXISTS', 'ESCAPE', 'ASC', 'DESC',
  'FIRST', 'LAST', 'NULLS', 'OVER', 'ROWS', 'RANGE', 'UNBOUNDED', 'PRECEDING', 'FOLLOWING', 'CURRENT', 'NEXT', 'ROW',
  'ONLY', 'MINVALUE', 'MAXVALUE', 'WITHIN', 'PRIOR', 'LEVEL', 'ROWID', 'ROWNUM', 'SYSDATE', 'SYSTIMESTAMP']);
const isWordIn = (token, set) => !token.quoted && set.has(token.value);
const isAlias = token => ident(token) && !isWordIn(token, noAlias);
const setOperator = new Set(['UNION', 'INTERSECT', 'MINUS', 'EXCEPT']);

function selectItem(tokens, start, end) {
  if (word(tokens[start], 'DISTINCT') || word(tokens[start], 'UNIQUE') || word(tokens[start], 'ALL')) start++;
  if (start >= end) return {};
  const last = tokens[end - 1];
  if (word(last, '*')) return { star: true };
  const candidate = end - 1;
  if (ident(last) && !isWordIn(last, keyword) && candidate > start && !word(tokens[candidate - 1], '.')) {
    if (word(tokens[candidate - 1], 'AS')) return { name: last.value, aliasIndex: candidate, expressionEnd: candidate - 1, start };
    const previous = tokens[candidate - 1];
    if ((previous.kind === 'identifier' || previous.kind === 'number' || previous.kind === 'literal' || word(previous, ')')) &&
      !word(previous, 'DATE') && !word(previous, 'TIMESTAMP')) {
      return { name: last.value, aliasIndex: candidate, expressionEnd: candidate, start };
    }
  }
  const expression = expressionFrom(tokens, start, end);
  return { name: expression?.kind === 'column' ? expression.column : undefined, expression, start, expressionEnd: end };
}

function cteNames(tokens) {
  const names = new Map();
  for (let i = 0; i < tokens.length; i++) {
    if (!word(tokens[i], 'WITH')) continue;
    const scope = tokens[i].parent;
    for (let name = i + 1; ident(tokens[name]);) {
      let as = name + 1;
      if (word(tokens[as], '(')) as = (tokens[as].mate ?? tokens.length) + 1;
      const body = tokens[as + 1];
      if (!word(tokens[as], 'AS') || !word(body, '(') || body.mate === undefined) break;
      if (!names.has(scope)) names.set(scope, new Set());
      names.get(scope).add(tokens[name].value);
      if (!word(tokens[body.mate + 1], ',')) break;
      name = body.mate + 2;
    }
  }
  return names;
}

function isCte(name, parent, tokens, ctes) {
  if (!ctes.size) return false;
  for (let scope = parent; scope !== undefined; scope = tokens[scope].parent) {
    if (ctes.get(scope)?.has(name)) return true;
  }
  return ctes.get(undefined)?.has(name) ?? false;
}

function relationName(tokens, start) {
  if (!ident(tokens[start]) || isWordIn(tokens[start], keyword)) return { after: start };
  let after = start + 1;
  let name = tokens[start].value;
  let local = true;
  const qualified = word(tokens[after], '.');
  if (qualified) {
    local = ['&AO', '&IFSAPP', 'IFSAPP', 'APP_OWNER'].includes(name);
    after++;
    if (word(tokens[after], '.')) after++;
    if (!ident(tokens[after])) return { after };
    name = tokens[after++].value;
  }
  if (word(tokens[after], '@')) local = false;
  return { name: local ? name : undefined, after, qualified };
}

function readSources(tokens, from, end, ctes, relationRefs) {
  const sources = [];
  const skip = new Set();
  const using = new Set();
  const onScopes = new Map();
  let natural = false;
  let clauseEnd = end;
  for (let i = from; i < end; i++) {
    const token = tokens[i];
    if (isWordIn(token, endFrom)) { clauseEnd = i; break; }
    if (word(token, 'NATURAL')) natural = true;
    if (word(token, 'ON')) onScopes.set(i, sources.length);
    if (word(token, 'USING') && word(tokens[i + 1], '(') && tokens[i + 1].mate < end) {
      const close = tokens[i + 1].mate;
      for (let column = i + 2; column < close; column++) if (ident(tokens[column])) using.add(tokens[column].value);
      i = close;
      continue;
    }
    if (word(token, '(') && token.mate < end) { i = token.mate; continue; }
    if (!word(token, 'FROM') && !word(token, 'JOIN') && !word(token, ',') && !word(token, 'APPLY')) continue;
    onScopes.set(i, undefined);
    const start = i + 1;
    let { name, after, qualified } = relationName(tokens, start);
    const relationToken = tokens[after - 1];
    if (word(tokens[after], '(') && tokens[after].mate < end) {
      after = tokens[after].mate + 1;
      name = undefined;
    }
    if (word(tokens[after], 'AS') && !word(tokens[after + 1], 'OF')) after++;
    if (word(tokens[after], '@') && ident(tokens[after + 1])) after += 2;
    const hasAlias = isAlias(tokens[after]) && after < end;
    const alias = hasAlias ? tokens[after++].value : name;
    for (let j = start; j < after; j++) skip.add(j);
    const physical = name && name !== 'DUAL' && (qualified || !isCte(name, token.parent, tokens, ctes));
    sources.push({ ...(physical ? { name } : {}), ...(alias ? { alias } : {}) });
    if (physical && (!relationToken.quoted || (name === key(name) && identifier.test(name)))) {
      relationRefs.push({ name, offset: relationToken.offset });
    }
    i = after - 1;
  }
  onScopes.set(clauseEnd, undefined);
  return { sources, skip, using, natural, onScopes };
}

function queryAt(tokens, index, ctes, lineAt, viewColumns, compoundBranch, relationRefs) {
  const limit = tokens[tokens[index].parent]?.mate ?? tokens.length;
  let end = limit;
  let from = -1, into = -1;
  let conditional = false;
  for (let i = index + 1; i < limit; i++) {
    const token = tokens[i];
    if (word(token, '(') && token.mate < limit) { i = token.mate; continue; }
    if (isWordIn(token, setOperator) || word(token, 'LOOP') || word(token, 'SELECT')) { end = i; break; }
    if (word(token, '$') && ['IF', 'THEN', 'ELSIF', 'ELSE', 'END'].includes(tokens[i + 1]?.value)) conditional = true;
    if (from < 0 && word(token, 'FROM')) from = i;
    if (from < 0 && word(token, 'INTO')) into = i;
  }
  if (from < 0 && !viewColumns) return undefined;
  const { sources, skip, using, natural, onScopes } = from >= 0 ? readSources(tokens, from, end, ctes, relationRefs)
    : { sources: [], skip: new Set(), using: new Set(), natural: false, onScopes: new Map() };
  if (conditional) return undefined;
  if (!viewColumns && (sources.length < 2 || natural || sources.some(source => !source.name))) return undefined;
  const items = splitAt(tokens, index + 1, into >= 0 ? into : from >= 0 ? from : end, ',')
    .map(([start, finish]) => selectItem(tokens, start, finish));
  const columns = [];
  const aliases = new Set();
  for (const item of items) {
    if (item.aliasIndex !== undefined) {
      skip.add(item.aliasIndex);
    }
    if (item.name) aliases.add(item.name);
    if (!viewColumns || !item.name) continue;
    const expression = item.expression ?? expressionFrom(tokens, item.start, item.expressionEnd) ?? { kind: 'unknown' };
    columns.push({ name: item.name, expression, line: lineAt(tokens[item.start].offset) });
  }
  const references = [];
  if (sources.length >= 2 && !natural && sources.every(source => source.name)) {
    const seen = new Map();
    let orderBy = false;
    let visible;
    for (let i = index + 1; i < end; i++) {
      if (i === into) { i = from; continue; }
      const token = tokens[i];
      if (word(token, '(') && (word(tokens[i + 1], 'SELECT') || word(tokens[i + 1], 'WITH')) && token.mate < end) {
        i = token.mate;
        continue;
      }
      if (token.depth === tokens[index].depth && word(token, 'ORDER') && word(tokens[i + 1], 'BY')) {
        if (compoundBranch) break;
        orderBy = true;
      }
      if (onScopes.has(i)) visible = onScopes.get(i);
      if (token.parent !== undefined) {
        const fn = tokens[token.parent - 1];
        if (word(fn, 'EXTRACT') && i === token.parent + 1 && word(tokens[i + 1], 'FROM')) continue;
        if (word(fn, 'CAST') && word(token, 'AS') && tokens[token.parent].mate < end) {
          i = tokens[token.parent].mate;
          continue;
        }
      }
      if (skip.has(i) || !ident(token) || isWordIn(token, keyword) || using.has(token.value) ||
        (orderBy && aliases.has(token.value)) || word(tokens[i - 1], '.') || word(tokens[i - 1], ':') ||
        word(tokens[i - 1], '%') || word(tokens[i + 1], '.') || word(tokens[i + 1], '(') || word(tokens[i + 1], '=>')) continue;
      const line = lineAt(token.offset);
      const occurrence = token.value + ':' + (visible ?? sources.length);
      if (seen.get(occurrence) === line) continue;
      seen.set(occurrence, line);
      references.push({ name: token.value, line, ...(visible < sources.length ? { scopeSize: visible } : {}) });
    }
  }
  return { sources, references, columns, ...(references.length ? { fromLine: lineAt(tokens[from].offset) } : {}),
    complete: items.length > 0 && items.every(item => item.name) };
}

function readRelation(tokens, lineAt, kind, raw) {
  const header = tokens.findIndex((token, i) => token.depth === 0 && word(token, kind) &&
    (i === 0 || (kind === 'VIEW' && ['MATERIALIZED', 'EDITIONING', 'FORCE', 'REPLACE', 'CREATE', 'OVERRIDE', 'OVERTAKE', 'BASE', 'CORE'].includes(tokens[i - 1].value)) ||
      (kind === 'TABLE' && ['CREATE', 'TEMPORARY', 'OVERRIDE', 'OVERTAKE', 'BASE', 'CORE'].includes(tokens[i - 1].value)) ||
      /^[ \t]*$/.test(raw.slice(raw.lastIndexOf('\n', token.offset - 1) + 1, token.offset))));
  if (header < 0) return undefined;
  const { name, after } = relationName(tokens, header + 1);
  if (!name) return undefined;
  let annotation;
  for (let i = tokens[header].offset; i > 0;) {
    const line = raw.lastIndexOf('\n', i - 1) + 1;
    const prefix = raw.slice(line, i).trim();
    if (prefix && !prefix.startsWith('@')) break;
    const found = /^@(Override|Overtake)\b/i.exec(prefix);
    if (found) { annotation = found[1].toLowerCase(); break; }
    if (!line) break;
    i = line - 1;
  }
  return { name, kind: kind.toLowerCase(), line: lineAt(tokens[header].offset), annotation, after, header };
}

function readTable(tokens, lineAt, raw, file) {
  const relation = readRelation(tokens, lineAt, 'TABLE', raw);
  if (!relation) return undefined;
  const isStorage = file.kind === 'storage' && word(tokens[relation.after], 'IS');
  const open = relation.after + Number(isStorage);
  if (!word(tokens[open], '(') || tokens[open].mate === undefined) {
    if (isStorage) {
      return { name: relation.name, kind: 'table', line: relation.line, columns: [], complete: false, annotation: relation.annotation };
    }
    return undefined;
  }
  const columns = [];
  const definitions = splitAt(tokens, open + 1, tokens[open].mate, ',');
  const tableConstraints = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK', 'SUPPLEMENTAL']);
  for (const [start, end] of definitions) {
    const name = tokens[start];
    if (!ident(name) || isWordIn(name, tableConstraints) || !ident(tokens[start + 1])) continue;
    let typeEnd = start + 2;
    if (word(tokens[typeEnd], '(') && tokens[typeEnd].mate < end) typeEnd = tokens[typeEnd].mate + 1;
    const type = datatype(tokens.slice(start + 1, typeEnd).map(token => token.value).join(' '));
    columns.push({ name: name.value, line: lineAt(name.offset), ...(type ? { type } : {}) });
  }
  return { name: relation.name, kind: 'table', line: relation.line, columns, complete: true, annotation: relation.annotation };
}

function stringValue(token, raw) {
  if (token?.kind !== 'literal') return undefined;
  const source = raw.slice(token.offset, token.end);
  const quoted = /^n?q'/i.exec(source);
  if (quoted) {
    const delimiter = source[quoted[0].length];
    const close = quotePairs[delimiter] ?? delimiter;
    return delimiter && source.endsWith(close + "'") ? source.slice(quoted[0].length + 1, -2) : undefined;
  }
  return /^n?'(?:[^']|'')*'$/i.test(source) ? source.slice(source.indexOf("'") + 1, -1).replaceAll("''", "'") : undefined;
}

function scriptedTables(tokens, raw, names, lineAt) {
  const relations = [];
  const boundaries = new Set(['IF', 'ELSIF', 'ELSE', 'CASE', 'WHEN', 'LOOP', 'EXCEPTION']);
  const tableName = token => {
    const literal = stringValue(token, raw);
    if (literal !== undefined) return identifier.test(literal) ? key(literal) : undefined;
    return ident(token) ? names.get(token.value) : undefined;
  };
  let guardedAssignment = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (word(token, 'END') && !tokens[i + 1]) names.clear();
    if (isWordIn(token, boundaries)) guardedAssignment = true;
    if (ident(token) && !token.quoted && !word(tokens[i - 1], '.')) {
      let assign = i + 1;
      const declaration = ident(tokens[assign]) && (i === 0 || word(tokens[i - 1], 'DECLARE'));
      if (declaration) {
        assign++;
        if (word(tokens[assign], '(') && tokens[assign].mate !== undefined) assign = tokens[assign].mate + 1;
      }
      if (declaration || word(tokens[assign], ':=')) names.delete(token.value);
      if (word(tokens[assign], ':=') && !guardedAssignment && !tokens[assign + 2]) {
        const name = tableName(tokens[assign + 1]);
        if (name) names.set(token.value, name);
      }
    }
    let name;
    if (!token.quoted && tableApi.test(token.value) && word(tokens[i - 1], '.') &&
      (word(tokens[i - 2], 'DATABASE_SYS') || word(tokens[i - 2], 'INSTALLATION_SYS')) && word(tokens[i + 1], '(')) {
      const first = tokens[i + 2];
      const named = word(tokens[i + 3], '=>');
      const value = named ? i + 4 : i + 2;
      if ((!named || word(first, 'TABLE_NAME_')) && [',', ')'].includes(tokens[value + 1]?.value)) name = tableName(tokens[value]);
    }
    if (word(token, 'EXECUTE') && word(tokens[i + 1], 'IMMEDIATE')) {
      const ddl = stringValue(tokens[i + 2], raw);
      const prefix = ddl?.match(tableDdl);
      if (!prefix) continue;
      const rest = ddl.slice(prefix[0].length);
      const continues = word(tokens[i + 3], '|') && word(tokens[i + 4], '|');
      const identifierInDdl = /^([A-Za-z][\w$#]*)(?=\s|\(|$)/.exec(rest);
      if (identifierInDdl && (!continues || rest.length > identifierInDdl[1].length)) name = key(identifierInDdl[1]);
      const suffix = stringValue(tokens[i + 8], raw);
      if (!rest && continues && /\s$/.test(ddl) && word(tokens[i + 6], '|') &&
        word(tokens[i + 7], '|') && /^[\s(]/.test(suffix ?? '')) name = tableName(tokens[i + 5]);
    }
    if (name) relations.push({ name, kind: 'table', line: lineAt(token.offset), columns: [], complete: false });
  }
  return relations;
}

function readSql(raw, file) {
  const extractQueries = sqlFiles.has(file.kind);
  const extractViews = file.kind === 'views';
  const extractTables = tableFiles.has(file.kind);
  const markers = extractTables
    ? /--|\/\*|(?<![\w$#])n?q'|(?<![\w$#])n'|'|"|;|\b(?:TABLE|CREATE_(?:TEMPORARY_)?TABLE|EXECUTE)\b|:=/gi
    : /--|\/\*|(?<![\w$#])n?q'|(?<![\w$#])n'|'|"|;|\b(?:SELECT|VIEW)\b/gi;
  let start = 0;
  let selects = false, views = false, tables = false, script = false;
  let lineAt;
  const relations = [];
  const queries = [];
  const relationRefs = [];
  const names = new Map();
  function readStatement(end) {
    if (!((selects && extractQueries) || (views && extractViews) || ((tables || script) && extractTables))) {
      if (extractTables && /^\s*END\b/i.test(raw.slice(start, end))) names.clear();
      return;
    }
    lineAt ??= lineNumbers(raw);
    const tokens = tokensOf(raw, start, end);
    if (tables && extractTables) {
      const table = readTable(tokens, lineAt, raw, file);
      if (table) relations.push(table);
    }
    if (script && extractTables) relations.push(...scriptedTables(tokens, raw, names, lineAt));
    const view = views && extractViews ? readRelation(tokens, lineAt, 'VIEW', raw) : undefined;
    const ctes = selects ? cteNames(tokens) : new Map();
    const compounds = new Set();
    let viewQuery;
    let viewSelect;
    for (let i = 0; selects && i < tokens.length; i++) {
      if (isWordIn(tokens[i], setOperator)) compounds.add(tokens[i].parent);
      if (!word(tokens[i], 'SELECT')) continue;
      const definesView = view && i > view.after && tokens[i].depth === 0 && viewSelect === undefined;
      const query = queryAt(tokens, i, ctes, lineAt, definesView, compounds.has(tokens[i].parent), relationRefs);
      if (definesView) { viewQuery = query; viewSelect = i; }
      if (query?.references.length) queries.push({ sources: query.sources, references: query.references, fromLine: query.fromLine });
    }
    if (view) {
      const explicitNames = word(tokens[view.after], '(')
        ? splitAt(tokens, view.after + 1, tokens[view.after].mate, ',').map(([index]) => tokens[index].value) : [];
      const columns = viewQuery?.columns ?? [];
      if (explicitNames.length && columns.length === explicitNames.length) {
        columns.forEach((column, i) => { column.name = explicitNames[i]; });
      }
      relations.push({ name: view.name, kind: 'view', line: view.line, annotation: view.annotation,
        columns, ...(viewQuery?.sources.length ? { sources: viewQuery.sources } : {}), complete: viewQuery?.complete ?? false });
    }
  }
  for (let match; (match = markers.exec(raw));) {
    const text = match[0];
    if (text === ';') {
      readStatement(match.index);
      start = markers.lastIndex;
      selects = views = tables = script = false;
    } else if (text === '--' || text === '/*' || /['"]$/.test(text)) {
      markers.lastIndex = skipSpecial(raw, match.index, text, markers.lastIndex);
    } else {
      const word = key(text);
      selects ||= word === 'SELECT';
      views ||= word === 'VIEW';
      tables ||= word === 'TABLE';
      script ||= word === 'EXECUTE' || word === ':=' || tableApi.test(word);
    }
  }
  readStatement(raw.length);
  if (!relations.length && !queries.length && !relationRefs.length) return undefined;
  if (relationRefs.length > 1) relationRefs.sort((a, b) => a.offset - b.offset);
  return { ...(relations.length ? { relations } : {}), ...(queries.length ? { queries } : {}), ...(relationRefs.length ? { relationRefs } : {}) };
}

const declarationStarts = new Set([';', 'AS', 'IS', 'DECLARE']);
const nestedDeclarations = new Set(['DECLARE', 'FUNCTION', 'PROCEDURE']);

function anchoredVariables(tokens, start, end, lineAt) {
  const declarations = new Map();
  for (let i = start; i < end - 1; i++) {
    const variable = tokens[i];
    if (!ident(variable) || variable.quoted || variable.depth !== 0 || !ident(tokens[i + 1]) ||
      (i > start && !isWordIn(tokens[i - 1], declarationStarts))) continue;
    const afterName = i + 1 + Number(word(tokens[i + 1], 'CONSTANT'));
    // Plain declarations shadow package variables and prevent us from guessing their provenance.
    if (!declarations.has(variable.value)) {
      const lookahead = Math.min(afterName + 9, end);
      let afterType = afterName;
      while (afterType < lookahead && !word(tokens[afterType], ';') && !word(tokens[afterType], ':=')) afterType++;
      const type = afterType < lookahead ? datatype(tokens.slice(afterName, afterType).map(token => token.value).join('')) : undefined;
      declarations.set(variable.value, type?.kind === 'column' ? { type, variable: variable.value, declaredLine: lineAt(variable.offset) } : undefined);
    } else declarations.set(variable.value, undefined);
  }
  return declarations;
}

function readReturnAnchors(raw, file) {
  if (!/%\s*TYPE\b/i.test(raw)) return undefined;
  const candidates = file.members.filter(member => member.kind === 'function' && !member.declaration && member.endLine &&
    /\bRETURN\s+(?:NVARCHAR2|VARCHAR2?|N?CHAR|CHARACTER)$/i.test(member.signature ?? ''));
  if (!candidates.length) return undefined;
  const offsets = lineBreaks(raw);
  const lineAt = lineNumbers(raw, offsets);
  const firstMethod = file.members.find(member => member.kind === 'function' || member.kind === 'procedure');
  const globalsEnd = offsets[firstMethod.line - 1] + 1;
  const packageTokens = /%\s*TYPE\b/i.test(raw.slice(0, globalsEnd)) ? tokensOf(raw, 0, globalsEnd) : [];
  const globals = anchoredVariables(packageTokens, 0, packageTokens.length, lineAt);
  const hasGlobalAnchor = [...globals.values()].some(Boolean);
  const facts = {};
  for (const method of candidates) {
    const start = offsets[method.line - 1] + 1;
    const end = (offsets[method.endLine] ?? raw.length - 1) + 1;
    const snippet = raw.slice(start, end);
    if (!hasGlobalAnchor && !/%\s*TYPE\b/i.test(snippet)) continue;
    if (!/\bRETURN\s+(?:\(\s*)?[A-Za-z][\w$#]*\s*\)?\s*;/i.test(snippet)) continue;
    const tokens = tokensOf(raw, start, end);
    const declaration = tokens.findIndex((token, i) => word(token, 'FUNCTION') && word(tokens[i + 1], key(method.name)));
    if (declaration < 0) continue;
    const parameterStart = declaration + 2;
    const parameterEnd = word(tokens[parameterStart], '(') ? tokens[parameterStart].mate : undefined;
    const afterParameters = parameterEnd === undefined ? parameterStart : parameterEnd + 1;
    const headerEnd = tokens.findIndex((token, i) => i >= afterParameters && token.depth === 0 && (word(token, 'IS') || word(token, 'AS')));
    const begin = tokens.findIndex((token, i) => i > headerEnd && token.depth === 0 && word(token, 'BEGIN'));
    if (headerEnd < 0 || begin < 0 || tokens.slice(headerEnd + 1).some(token => isWordIn(token, nestedDeclarations))) continue;
    const locals = anchoredVariables(tokens, headerEnd + 1, begin, lineAt);
    if (parameterEnd !== undefined) {
      for (const [parameter] of splitAt(tokens, parameterStart + 1, parameterEnd, ',')) locals.set(tokens[parameter].value, undefined);
    }
    let found;
    for (let i = begin + 1; i < tokens.length; i++) {
      if (!word(tokens[i], 'RETURN')) continue;
      const one = tokens[i + 1];
      const wrapped = word(one, '(') && one.mate === i + 3;
      const variable = wrapped ? tokens[i + 2] : one;
      if (!ident(variable) || !word(tokens[i + (wrapped ? 4 : 2)], ';')) { found = undefined; break; }
      if (word(variable, 'NULL')) continue;
      const source = locals.has(variable.value) ? locals.get(variable.value) : globals.get(variable.value);
      if (!source || (found && source.variable !== found.variable)) { found = undefined; break; }
      found ??= { ...source, returnLine: lineAt(tokens[i].offset) };
    }
    if (found) facts[method.line] = found;
  }
  return Object.keys(facts).length ? facts : undefined;
}

export function extractOracleModel(raw, file) {
  if (file.kind === 'entity' && /^\s*</.test(raw)) return readEntity(raw, file);
  const returnAnchors = bodyKinds.has(file.kind) ? readReturnAnchors(raw, file) : undefined;
  const markers = tableFiles.has(file.kind) ? /\b(?:TABLE|CREATE_(?:TEMPORARY_)?TABLE)\b/i
    : file.kind === 'views' ? /\b(?:SELECT|VIEW)\b/i : sqlFiles.has(file.kind) ? /\bSELECT\b/i : undefined;
  const model = markers?.test(raw) ? readSql(raw, file) : undefined;
  return returnAnchors ? { ...model, returnAnchors } : model;
}

function visibleUnit(groups, file, effective) {
  if (!groups) return undefined;
  if (groups.size === 1) {
    const [group] = groups.values();
    return effective || group.some(entry => entry.file.layer === 'Core') ? group : undefined;
  }
  let candidates = [...groups.values()].filter(group => effective || group.some(entry => entry.file.layer === 'Core'));
  const sameComponent = candidates.filter(group => group[0].file.component === file.component);
  if (sameComponent.length) candidates = sameComponent;
  return candidates.length === 1 ? candidates[0] : undefined;
}

function catalogIndex(map, name, file, record) {
  if (!map.has(name)) map.set(name, new Map());
  append(map.get(name), unit(file), { ...record, file });
}

function sameType(a, b) {
  return a?.family === b?.family && a?.length === b?.length && a?.unit === b?.unit;
}

function signatureInfo(member) {
  if (member.kind !== 'function') return undefined;
  const parameters = sqlParameters(member);
  if (!parameters) return undefined;
  const { params, ranges, returnType, minimum } = parameters;
  return { type: datatype(returnType), arity: ranges.length, minimum,
    overload: ranges.map(([start, end]) => params.slice(start + 1, end).map(token => token.value ?? '').join(' ').split(/DEFAULT|:=/)[0].trim()).join(',') };
}

function modelCatalog(files) {
  const relations = new Map();
  const entities = new Map();
  const entitiesByUnit = new Map();
  for (const file of files) {
    if (!file.oracle?.attributes) continue;
    append(entitiesByUnit, unit(file), file);
    catalogIndex(entities, key(file.name), file, { attributes: file.oracle.attributes });
  }
  for (const file of files) {
    for (const record of effectiveRelations(file)) {
      catalogIndex(relations, record.name, file, record);
    }
  }
  function effectiveRelations(file) {
    const definitions = file.oracle?.relations ?? [];
    if (file.layer !== 'Cust' || !file.oracle?.attributes) return definitions;
    const core = entitiesByUnit.get(unit(file))?.filter(entity => entity.layer === 'Core');
    if (core?.length !== 1) return definitions;
    const base = core[0].oracle.relations;
    const table = definitions.find(relation => relation.kind === 'table');
    const tableName = table.explicit ? table.name : base.find(relation => relation.kind === 'table').name;
    return definitions.map(relation => ({ ...relation, name: relation.explicit ? relation.name : base.find(entry => entry.kind === relation.kind).name,
      ...(relation.kind === 'view' ? { table: tableName } : {}) }));
  }
  const catalogCache = [new Map(), new Map()];
  function relationFor(name, file, effective = file.layer === 'Cust') {
    const group = visibleUnit(relations.get(name), file, effective);
    if (!group) return undefined;
    const cache = catalogCache[Number(effective)];
    if (cache.has(group)) return cache.get(group);
    const layers = effective ? ['Core', 'Cust'] : ['Core'];
    let columns = new Map();
    let complete = true;
    let inheritedSources;
    for (const layer of layers) {
      const records = group.filter(entry => entry.file.layer === layer);
      const authored = records.filter(entry => !entry.generated);
      const generated = records.filter(entry => entry.generated);
      if (authored.length > 1 || generated.length > 1) {
        cache.set(group, undefined);
        return undefined;
      }
      const replaces = authored[0] && authored[0].annotation !== 'override' &&
        (authored[0].kind === 'view' || authored[0].complete || !generated.length);
      if (replaces) {
        columns = new Map();
        complete = authored[0].complete;
        inheritedSources = undefined;
      }
      const selected = replaces ? authored : [...generated, ...authored];
      for (const entry of selected) {
        const sources = entry.sources ?? (entry.table ? [{ name: entry.table, alias: entry.table }] : undefined) ?? inheritedSources;
        if (entry.generated) {
          for (const attr of entry.file.oracle.attributes) {
            if (entry.kind === 'table' && attr.derived) continue;
            const column = entry.kind === 'view' ? attr.viewColumn ?? attr.column : attr.column;
            const type = entry.kind === 'table' ? attr.tableType ?? attr.type : attr.type;
            columns.set(column, { line: attr.line, type, id: entry.file.id, file: entry.file });
          }
        } else {
          for (const column of entry.columns ?? []) {
            columns.set(column.name, { ...column, id: entry.file.id, file: entry.file, sources });
          }
        }
        inheritedSources = sources;
      }
    }
    const result = { columns, complete };
    cache.set(group, result);
    return result;
  }
  return { entities, entitiesByUnit, relationFor, effectiveRelations };
}

function buildGenerated(files, catalog) {
  const getters = new Map();
  const calls = new Map();
  const requested = new Map();
  for (const file of files) {
    const expressions = [
      ...(file.oracle?.attributes ?? []).map(attr => attr.expression),
      ...(file.oracle?.relations ?? []).flatMap(relation => (relation.columns ?? []).map(column => column.expression)),
    ];
    for (const expression of expressions) {
      if (expression?.kind !== 'call') continue;
      const [pkg, method] = expression.name.split('.');
      if (!requested.has(pkg)) requested.set(pkg, new Set());
      requested.get(pkg).add(method);
    }
  }
  const generatedAttribute = (file, attribute, method, keys, type, dependencies) => {
    const parameters = keys.map(attr => attr.column + '_ IN ' + (attr.type ? typeLabel(attr.type) : 'UNKNOWN')).join(',');
    const signature = parameters + (type ? ' RETURN ' + typeLabel(type) : method === 'GET' ? ' RETURN PUBLIC_REC' : '');
    const pkg = toDb(file.name) + '_API';
    const name = pkg + '.' + method;
    const info = { id: file.id, line: attribute?.line ?? file.line, name, arity: keys.length, signature, generated: true,
      ...(attribute ? { attribute: attribute.name } : {}), ...(type ? { returnType: typeLabel(type) } : {}),
      ...(dependencies.length ? { dependencies } : {}) };
    append(getters, name, info);
    if (requested.get(pkg)?.has(method)) {
      catalogIndex(calls, name, file, { ...info, type, minimum: keys.length, overload: parameters, route: 'generated' });
    }
  };
  for (const file of files) {
    if (file.oracle?.attributes) {
      const attrs = file.oracle.attributes;
      const base = catalog.entitiesByUnit.get(unit(file))?.filter(entry => entry.layer === 'Core') ?? [];
      if (file.layer === 'Cust' && base.length > 1) continue;
      const inherited = file.layer === 'Cust' ? base[0]?.oracle.attributes ?? [] : [];
      const keys = [...new Map([...inherited, ...attrs].filter(attr => attr.primary).map(attr => [attr.column, attr])).values()];
      const publicAttrs = attrs.filter(attr => attr.public);
      const dependencies = new Map(publicAttrs.filter(attr => attr.expression?.kind === 'call')
        .map(attr => [attr.column, [{ kind: 'call', name: attr.expression.name, line: attr.line }]]));
      if (publicAttrs.length) generatedAttribute(file, undefined, 'GET', keys, undefined, [...dependencies.values()].flat());
      for (const attr of publicAttrs) {
        const refs = dependencies.get(attr.column) ?? [];
        const translated = attr.rawType === 'ENUMERATION' || attr.enumeratedLookup;
        generatedAttribute(file, attr, 'GET_' + attr.column, keys, translated ? { kind: 'type', family: 'TEXT' } : attr.type, refs);
        if (translated || attr.rawType === 'BOOLEAN') {
          generatedAttribute(file, attr, 'GET_' + attr.column + '_DB', keys, attr.type, refs);
        }
      }
    }
    if (bodyKinds.has(file.kind)) {
      const packages = [...new Set(file.packages?.map(key))];
      if (packages.length > 1) continue;
      const pkg = packages[0] ?? toDb(file.name) + (file.kind === 'plsvc' ? '_SVC' : '_API');
      const relevant = requested.get(pkg);
      if (!relevant) continue;
      for (const member of file.members) {
        if (member.kind !== 'function' || !relevant.has(key(member.name))) continue;
        const info = signatureInfo(member) ?? { arity: Infinity, minimum: 0, overload: `unknown:${file.id}:${member.line}` };
        catalogIndex(calls, pkg + '.' + key(member.name), file, { ...info, id: file.id, line: member.line, route: 'authored',
          anchor: file.oracle?.returnAnchors?.[member.line] });
      }
    }
  }
  return { calls, getters };
}

function typeResolver(catalog, calls) {
  function resolveColumn(relation, name, source, depth) {
    if (depth > 14) return undefined;
    const column = catalog.relationFor(relation, source)?.columns.get(name);
    if (!column) return undefined;
    const resolved = resolve(column.expression ?? column.type, column.file, column.sources, undefined, depth + 1);
    if (!resolved) return undefined;
    return { type: resolved.type, evidence: [{ id: column.id, line: column.line, name: relation + '.' + name }, ...resolved.evidence] };
  }

  function resolveCall(expression, file, depth) {
    const group = visibleUnit(calls.get(expression.name), file, file.layer === 'Cust');
    if (!group) return undefined;
    const signatures = new Map();
    for (const method of group) {
      if ((file.layer === 'Core' && method.file.layer !== 'Core') || expression.arity < method.minimum || expression.arity > method.arity) continue;
      const key = method.route + ':' + method.overload;
      const current = signatures.get(key);
      if (!current || (current.file.layer === 'Core' && method.file.layer === 'Cust')) signatures.set(key, method);
      else if (current.file.layer === method.file.layer && JSON.stringify(current.type) !== JSON.stringify(method.type)) return undefined;
      else if (current.file.layer === method.file.layer && !current.anchor && method.anchor) signatures.set(key, method);
    }
    let result;
    for (const method of signatures.values()) {
      let resolved = resolve(method.type, method.file, undefined, undefined, depth + 1);
      if (resolved?.type.family === 'TEXT' && !resolved.type.length && method.anchor) {
        const anchor = resolve(method.anchor.type, method.file, undefined, undefined, depth + 1);
        if (anchor?.type.family === 'TEXT' && anchor.type.length) {
          resolved = { type: anchor.type, evidence: [
            { id: method.id, line: method.anchor.returnLine, name: 'RETURN ' + method.anchor.variable },
            { id: method.id, line: method.anchor.declaredLine, name: method.anchor.variable + ' %TYPE declaration' },
            ...anchor.evidence,
          ] };
        }
      }
      if (!resolved || (result && !sameType(result.type, resolved.type))) return undefined;
      result ??= { type: resolved.type, evidence: [{ id: method.id, line: method.line, name: expression.name }, ...resolved.evidence] };
    }
    return result;
  }

  function resolve(expression, file, sources, ownTable, depth = 0) {
    if (!expression || depth > 14) return undefined;
    if (expression.kind === 'type') return { type: expression, evidence: [] };
    if (expression.kind === 'call') return resolveCall(expression, file, depth);
    if (expression.kind !== 'column') return undefined;
    if (expression.relation) return resolveColumn(expression.relation, expression.column, file, depth);
    if (!sources?.length) {
      return ownTable && (!expression.qualifier || expression.qualifier === ownTable)
        ? resolveColumn(ownTable, expression.column, file, depth) : undefined;
    }
    const qualified = expression.qualifier;
    const matching = sources.filter(source => qualified ? source.alias === qualified : source.name &&
      catalog.relationFor(source.name, file)?.columns.has(expression.column));
    if ((!qualified && sources.some(source => !source.name || !catalog.relationFor(source.name, file)?.complete)) ||
      matching.length !== 1 || !matching[0].name) return undefined;
    return resolveColumn(matching[0].name, expression.column, file, depth);
  }
  return { resolve, resolveColumn };
}

function findColumnAmbiguities(file, catalog) {
  const issues = [];
  const seen = new Set();
  for (const query of file.oracle.queries ?? []) {
    const core = query.sources.map(source => catalog.relationFor(source.name, file, false));
    const effective = query.sources.map(source => catalog.relationFor(source.name, file, true));
    if (core.some(item => !item?.complete) || effective.some(item => !item)) continue;
    for (const ref of query.references) {
      const occurrence = ref.line + ':' + ref.name;
      if (seen.has(occurrence)) continue;
      const coreScope = ref.scopeSize === undefined ? core : core.slice(0, ref.scopeSize);
      const effectiveScope = ref.scopeSize === undefined ? effective : effective.slice(0, ref.scopeSize);
      const before = coreScope.map(item => item.columns.get(ref.name)).filter(Boolean);
      if (before.length !== 1) continue;
      const after = effectiveScope.map(item => item.columns.get(ref.name)).filter(Boolean);
      if (after.length < 2 || !effectiveScope.every((item, i) => !item.columns.get(ref.name) || core[i].columns.has(ref.name) || item.columns.get(ref.name).file.layer === 'Cust')) continue;
      seen.add(occurrence);
      const evidence = query.sources.flatMap((source, i) => {
        const column = effectiveScope[i]?.columns.get(ref.name);
        return column ? [{ id: column.id, line: column.line, name: source.name, alias: source.alias,
          added: !core[i].columns.has(ref.name) }] : [];
      });
      issues.push({ code: 'COLUMN_AMBIGUOUS', kind: 'column', name: ref.name, line: ref.line, severity: 'error',
        candidates: [...new Set(after.map(column => column.id))], evidence, fromLine: query.fromLine,
        message: 'This unqualified column matches multiple relations after applying Cust.' });
    }
  }
  return issues;
}

function findDatatypeMismatches(file, catalog, resolver) {
  const issues = [];
  if (!file.oracle.attributes?.length) return issues;
  const ownView = catalog.effectiveRelations(file).find(relation => relation.kind === 'view');
  const ownTable = ownView.table;
  for (const attribute of file.oracle.attributes) {
    if (!attribute.derived || attribute.type?.kind !== 'type') continue;
    let inferred;
    if (attribute.expression) {
      inferred = resolver.resolve(attribute.expression, file, undefined, ownTable);
    } else {
      const uses = file.oracle.uses?.filter(use => use.local === attribute.column || use.local === attribute.viewColumn) ?? [];
      if (uses.length === 1) {
        const [{ target, column }] = uses;
        const entities = visibleUnit(catalog.entities.get(target), file, file.layer === 'Cust');
        const matched = entities?.filter(entry => file.layer === 'Cust' || entry.file.layer === 'Core').sort((a, b) => a.file.layer.localeCompare(b.file.layer)).at(-1);
        const view = matched && catalog.effectiveRelations(matched.file).find(relation => relation.kind === 'view');
        if (view) inferred = resolver.resolveColumn(view.name, column, file, 0);
      } else if (!uses.length) {
        const name = attribute.viewColumn ?? attribute.column;
        const column = catalog.relationFor(ownView.name, file)?.columns.get(name);
        if (column?.expression) inferred = resolver.resolveColumn(ownView.name, name, file, 0);
      }
    }
    if (!inferred) continue;
    const expected = attribute.type;
    const actual = inferred.type;
    const incompatible = expected.family !== actual.family;
    const tooShort = expected.length && actual.length > expected.length && (!expected.unit || !actual.unit || expected.unit === actual.unit);
    if (!incompatible && !tooShort) continue;
    issues.push({ code: 'DATATYPE_MISMATCH', kind: 'attribute', name: attribute.name, line: attribute.line,
      severity: incompatible ? 'error' : 'warning', expected: typeLabel(expected), actual: typeLabel(actual),
      ...(attribute.public ? { getter: toDb(file.name) + '_API.GET' } : {}),
      candidates: [...new Set(inferred.evidence.map(item => item.id))], evidence: inferred.evidence,
      message: incompatible ? 'The derived expression has a different datatype from the declared attribute.'
        : 'The declared attribute length is shorter than the source length.' });
  }
  return issues;
}

export function buildOracleModel(files) {
  const catalog = modelCatalog(files);
  const { getters, calls } = buildGenerated(files, catalog);
  const resolver = typeResolver(catalog, calls);
  const hasCustomization = files.some(file => file.layer === 'Cust' && file.oracle?.relations?.length);
  const issues = files.map(file => {
    if (!file.oracle) return [];
    const ambiguity = hasCustomization && file.oracle.queries ? findColumnAmbiguities(file, catalog) : [];
    return [...ambiguity, ...findDatatypeMismatches(file, catalog, resolver)];
  });
  return { issues, generated: getters };
}
