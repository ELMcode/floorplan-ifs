// Compare authored statements, preserving literal values, quoted identifiers, hints and predicates.
const quotes = { '[': ']', '{': '}', '(': ')', '<': '>' };
const ddlKinds = new Set(['TABLE', 'INDEX', 'SEQUENCE', 'VIEW', 'SYNONYM', 'CONSTRAINT']);
const ddlVerbs = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE']);
const modifiers = new Set(['OR', 'REPLACE', 'GLOBAL', 'PRIVATE', 'TEMPORARY', 'UNIQUE', 'BITMAP', 'MATERIALIZED', 'PUBLIC',
  'FORCE', 'NOFORCE', 'EDITIONABLE', 'NONEDITIONABLE', 'EDITIONING']);
const layoutCommand = /^(?:PROMPT|REM(?:ARK)?|SPOOL|SET[ \t]+(?:ECHO|FEEDBACK|HEADING|LINESIZE|PAGESIZE|SERVEROUTPUT|TERMOUT|TIMING|TRIMSPOOL|VERIFY))\b/i;
const sqlplusContext = /^(?:DEFINE|UNDEFINE|ACCEPT|VARIABLE|WHENEVER|CONNECT|SET[ \t]+(?:DEFINE|ESCAPE|SCAN|SQLTERMINATOR|SQLBLANKLINES|AUTOCOMMIT|EXITCOMMIT))\b/i;
const harmlessCalls = /^(?:DATABASE_SYS\.LOG_DETAIL_TIME_STAMP|DBMS_OUTPUT\.|LOG_SYS\.)/;
const preparatory = new Set(['RESET_COLUMN_TABLE', 'RESET_COLUMN']);
const tableConsumers = new Map([['CREATE_OR_REPLACE_TABLE', 1], ['CREATE_TABLE', 1], ['ALTER_TABLE', 1],
  ['ALTER_TABLE_COLUMN', 2], ['CREATE_CONSTRAINT', 2], ['CREATE_INDEX', 2]]);

export const continuitySourceKinds = new Set(['cdb', 'upg', 'cre', 'ins', 'sql', 'ddl', 'dml', 'dbchange', 'storage', 'ddlsource',
  'dmlsource', 'clnsource', 'xetrigger', 'plsql', 'plsvc', 'views', 'api', 'apy', 'apv', 'tem', 'drp', 'pks', 'pkb']);

function tokenize(source, { preserveCommands = false } = {}) {
  const pattern = /[ \t\f\v]+|\r\n|[\r\n]|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|[nN]?[qQ]'|[nN]?'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|[A-Za-z_$#][\w$#]*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|:=|=>|\|\||<>|!=|<=|>=|\.\.|[^]/g;
  const tokens = [];
  let line = 1, beginsLine = true, context = false, truncated = false;
  for (let match; (match = pattern.exec(source));) {
    const at = match.index;
    let raw = match[0];
    if (beginsLine && (layoutCommand.test(source.slice(at, at + 80)) || sqlplusContext.test(source.slice(at, at + 80)))) {
      if (!layoutCommand.test(source.slice(at, at + 80))) context = true;
      while (pattern.lastIndex < source.length && !/[\r\n]/.test(source[pattern.lastIndex])) pattern.lastIndex++;
      if (preserveCommands) tokens.push({ type: 'directive', text: source.slice(at, pattern.lastIndex).trimEnd(), line, endLine: line });
      continue;
    }
    let literal;
    let type = 'symbol';
    if (/^n?q'$/i.test(raw)) {
      const delimiter = source[pattern.lastIndex];
      const closer = (quotes[delimiter] ?? delimiter) + "'";
      const end = source.indexOf(closer, pattern.lastIndex + 1);
      if (end < 0) { truncated = true; break; }
      literal = source.slice(pattern.lastIndex + 1, end);
      pattern.lastIndex = end + 2;
      raw = source.slice(at, pattern.lastIndex);
      type = /^n/i.test(raw) ? 'national' : 'string';
    } else if (/^n?'/i.test(raw)) {
      if (raw.length < 2 || !raw.endsWith("'")) { truncated = true; break; }
      literal = raw.slice(raw.indexOf("'") + 1, -1).replaceAll("''", "'");
      type = /^n/i.test(raw) ? 'national' : 'string';
    } else if (raw.startsWith('"')) {
      if (raw.length < 2 || !raw.endsWith('"')) { truncated = true; break; }
      literal = raw.slice(1, -1).replaceAll('""', '"');
      type = 'quoted';
    } else if (/^[A-Za-z_$#]/.test(raw)) type = 'word';
    else if (/^\d/.test(raw)) type = 'number';
    const endLine = line + (raw.match(/\r\n|\r|\n/g)?.length ?? 0);
    if (/^[\r\n]/.test(raw)) beginsLine = true;
    else if (/^[ \t\f\v]/.test(raw) || (raw.startsWith('--') && !(preserveCommands && raw.startsWith('--+'))) ||
      (raw.startsWith('/*') && !raw.startsWith('/*+'))) {
      if (endLine !== line) beginsLine = true;
      if (raw.startsWith('/*') && !raw.endsWith('*/')) truncated = true;
    } else {
      if (beginsLine && raw === '@') {
        while (pattern.lastIndex < source.length && !/[\r\n]/.test(source[pattern.lastIndex])) pattern.lastIndex++;
        raw = source.slice(at, pattern.lastIndex).trimEnd();
        type = 'include';
      } else if (beginsLine && raw === '/' && /^[ \t]*(?:--[^\r\n]*)?(?:\r|\n|$)/.test(source.slice(pattern.lastIndex, pattern.lastIndex + 140))) {
        type = 'separator';
      } else if (raw.startsWith('/*+') || raw.startsWith('--+')) type = 'hint';
      const value = type === 'word' ? raw.toUpperCase() : type === 'symbol' || type === 'separator' ? raw : undefined;
      tokens.push({ type, value, text: literal ?? (type === 'word' ? value : raw), line, endLine });
      beginsLine = false;
      if (tokens.length === 200000) { truncated = true; break; }
    }
    line = endLine;
  }
  return { tokens, context, truncated };
}

/** Retains commands and optimizer hints for evidence-only comparison of delivered text. */
export function comparableDeliveryTokens(source) {
  const { tokens, truncated } = tokenize(source, { preserveCommands: true });
  return truncated ? null : tokens;
}

function identifier(tokens, at) {
  const parts = [];
  while (tokens[at]?.value === '&') at++;
  while (tokens[at]?.type === 'word' || tokens[at]?.type === 'quoted') {
    parts.push(tokens[at++].text);
    if (!['.', '..'].includes(tokens[at]?.value) || !['word', 'quoted'].includes(tokens[at + 1]?.type)) break;
    at++;
  }
  return { name: parts.join('.'), anchor: parts.at(-1), at };
}

function statementEnd(tokens, start) {
  let depth = 0;
  for (let i = start; i < Math.min(tokens.length, start + 3000); i++) {
    const token = tokens[i];
    if (token.value === '(') depth++;
    else if (token.value === ')') depth--;
    if ((token.value === ';' && depth === 0) || token.type === 'separator') return depth === 0 ? i : -1;
    if (depth < 0) return -1;
  }
  return -1;
}

function direct(tokens, start) {
  const verb = tokens[start].value;
  let at = start + 1;
  if (['INSERT', 'MERGE', 'DELETE', 'UPDATE'].includes(verb)) {
    if (verb === 'INSERT' || verb === 'MERGE') {
      if (tokens[at++]?.value !== 'INTO') return null;
    } else if (verb === 'DELETE' && tokens[at]?.value === 'FROM') at++;
    const object = identifier(tokens, at);
    if (!object.name) return null;
    if (verb === 'UPDATE' && ![object.at, object.at + 1, object.at + 2].some(i => tokens[i]?.value === 'SET')) return null;
    if (verb === 'DELETE' && !['WHERE', ';', 'RETURNING', '/'].includes(tokens[object.at]?.value) &&
        !['word', 'quoted'].includes(tokens[object.at]?.type)) return null;
    return { ...object, kind: verb, type: 'dml' };
  }
  if (ddlVerbs.has(verb)) {
    while (modifiers.has(tokens[at]?.value)) at++;
    if (!ddlKinds.has(tokens[at]?.value)) return null;
    const noun = tokens[at++].value;
    const object = identifier(tokens, at);
    if (object.name) return { ...object, kind: verb + ' ' + noun, type: 'ddl' };
  }
  if (verb === 'RENAME' || (verb === 'COMMENT' && tokens[at]?.value === 'ON')) {
    const object = identifier(tokens, verb === 'RENAME' ? at : at + 2);
    if (object.name) return { ...object, kind: verb, type: 'ddl' };
  }
  return null;
}

function packageCall(tokens, at) {
  if (tokens[at + 1]?.value !== '.') return null;
  const object = identifier(tokens, at);
  if (!/\b\w+_(?:API|SYS|SVC|RPI)\.\w+$/.test(object.name) || harmlessCalls.test(object.name) || tokens[object.at]?.value !== '(') return null;
  return { ...object, kind: object.name.startsWith('DATABASE_SYS.') ? 'Database_SYS call' : 'PL/SQL call', type: 'call' };
}

function callArguments(tokens, open) {
  const args = [[]];
  let depth = 0;
  for (let i = open + 1; i < Math.min(open + 3000, tokens.length); i++) {
    const token = tokens[i];
    if (token.value === ')' && !depth) return args;
    if (token.value === '(') depth++;
    if (token.value === ')') depth--;
    if (token.value === ',' && !depth) args.push([]);
    else args.at(-1).push(token);
    if (token.value === ';' || token.type === 'separator') break;
  }
  return [];
}

const single = (tokens, type) => tokens?.length === 1 && tokens[0].type === type ? tokens[0].text : undefined;
const variable = tokens => single(tokens, 'word');
const literal = tokens => single(tokens, 'string');
const datatypeToken = /^(?:VARCHAR2?|CHAR|NVARCHAR2|NCHAR|NUMBER|NUMERIC|DECIMAL|INTEGER|FLOAT|DATE|TIMESTAMP|CLOB|NCLOB|BLOB|RAW|LONG)$/;

export function deliveryDatatype(name) {
  const type = /^([A-Z][A-Z0-9_]*)(?:\s*\(\s*(\d+)(?:\s*,\s*(-?\d+))?\s*(BYTE|CHAR)?\s*\))?$/i.exec(name?.trim() ?? '');
  if (!type || !datatypeToken.test(type[1].toUpperCase())) return undefined;
  const [, raw, size, scale, unit] = type;
  const sql = raw.toUpperCase();
  let family = sql;
  if (/^(?:VAR)?(?:N?CHAR|CHAR2)$|^NVARCHAR2$/.test(sql)) family = 'TEXT';
  else if (/^(?:NUMBER|DECIMAL|NUMERIC|INTEGER|FLOAT)$/.test(sql)) family = 'NUMBER';
  const signature = [sql, size, scale, unit?.toUpperCase()].join(':');
  return { signature, family, ...(family === 'TEXT' && size ? { length: Number(size) } : {}) };
}

const identifierText = token => ['word', 'quoted'].includes(token?.type) ? token.text : undefined;
const columnDefinition = (table, tokens) => {
  const name = identifierText(tokens[0]);
  if (!name || !datatypeToken.test(tokens[1]?.value ?? '')) return undefined;
  let end = 2;
  if (tokens[end]?.value === '(') {
    const limit = tokens.slice(end + 1, end + 8).findIndex(token => token.value === ')');
    if (limit < 0) return undefined;
    end += limit + 2;
  }
  const datatype = deliveryDatatype(tokens.slice(1, end).map(token => token.text).join(' '));
  if (!datatype) return undefined;
  return { table, column: name, datatype, line: tokens[0].line, endLine: tokens.at(-1).endLine, sourceForm: 'SQL declaration' };
};

function tableDefinitions(spec, tokens, end) {
  if (spec.type !== 'ddl' || !['CREATE TABLE', 'ALTER TABLE', 'STORAGE TABLE'].includes(spec.kind)) return [];
  let at = spec.at;
  if (spec.kind === 'ALTER TABLE') {
    if (!['ADD', 'MODIFY'].includes(tokens[at++]?.value)) return [];
    if (tokens[at]?.value === 'COLUMN') at++;
  }
  if (spec.kind === 'STORAGE TABLE') at++;
  const columns = tokens[at]?.value === '(' ? callArguments(tokens, at) : spec.kind === 'ALTER TABLE' ? [tokens.slice(at, end)] : [];
  return columns.map(column => columnDefinition(spec.name, column)).filter(Boolean);
}

function completeColumns(name, table, type, args, token, sourceForm) {
  const columns = args.map(arg => arg.length === 1 ? identifierText(arg[0]) : undefined);
  return !columns.length || columns.some(column => !column) ? undefined :
    { name, table, type, columns, line: token.line, endLine: tokensEnd(args, token), sourceForm };
}

const tokensEnd = (args, fallback) => args.at(-1)?.at(-1)?.endLine ?? fallback.endLine;

function keyDefinition(spec, tokens, start) {
  let name = spec.name, table, type, at = spec.at;
  if (['CREATE INDEX', 'STORAGE INDEX'].includes(spec.kind)) {
    if (tokens[at++]?.value !== (spec.kind === 'CREATE INDEX' ? 'ON' : 'IS')) return undefined;
    const relation = identifier(tokens, at);
    ({ name: table, at } = relation);
    type = 'index';
  } else if (spec.kind === 'ALTER TABLE') {
    table = spec.name;
    if (tokens[at++]?.value !== 'ADD') return undefined;
    if (tokens[at]?.value === 'CONSTRAINT') {
      const constraint = identifier(tokens, at + 1);
      ({ name, at } = constraint);
    } else name = undefined;
    if (tokens[at]?.value === 'PRIMARY' && tokens[at + 1]?.value === 'KEY') { type = 'primary-key'; at += 2; }
    else if (tokens[at]?.value === 'UNIQUE') { type = 'unique-key'; at++; }
  }
  return type && table && tokens[at]?.value === '(' ?
    completeColumns(name, table, type, callArguments(tokens, at), tokens[start], 'SQL declaration') : undefined;
}

function scriptContext(tokens) {
  const bindings = new Map(), collections = new Map(), calls = [], descriptors = new Map(), resets = new Map();
  let segment = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.value === ';' || token.value === 'DECLARE' || token.value === 'BEGIN') segment = i + 1;
    if (token.value === ':=') {
      const head = tokens.slice(segment, i);
      const typed = /^[A-Z][A-Z0-9_$#]*$/.test(head[0]?.value ?? '') &&
        /^[A-Z][A-Z0-9_$#.]*$/.test(head[1]?.value ?? '') &&
        ['VARCHAR2', 'VARCHAR', 'CHAR', 'NVARCHAR2', 'NCHAR'].includes(head[1]?.value);
      const name = typed ? head[0].value : tokens[i - 1]?.type === 'word' ? tokens[i - 1].value : undefined;
      const value = tokens[i + 1]?.type === 'string' && tokens[i + 2]?.value === ';' ? tokens[i + 1].text : undefined;
      if (name) {
        const entry = bindings.get(name);
        bindings.set(name, entry ? { value: entry.value === value && value !== undefined ? value : undefined, at: entry.at } : { value, at: i });
      }
    }
    if (token.value !== 'DATABASE_SYS') continue;
    if (tokens[i + 1]?.value !== '.' || tokens[i + 3]?.value !== '(') continue;
    const method = tokens[i + 2]?.value;
    if (preparatory.has(method)) {
      const name = variable(callArguments(tokens, i + 3)[0]);
      if (name) {
        if (!resets.has(name)) resets.set(name, []);
        resets.get(name).push(i);
      }
    }
    if (tableConsumers.has(method) || method === 'SET_TABLE_COLUMN' || method === 'SET_COLUMN_VALUES') {
      const args = callArguments(tokens, i + 3);
      calls.push({ token, i, method, args,
        collection: method === 'SET_COLUMN_VALUES' && tokens[i - 1]?.value === ':=' ? tokens[i - 2]?.value : variable(args[0]) });
    }
  }
  for (const call of calls) {
    const slot = tableConsumers.get(call.method);
    if (slot === undefined) continue;
    const binding = bindings.get(variable(call.args[0]));
    const table = literal(call.args[0]) ?? (binding?.at < call.i ? binding.value : undefined);
    if (!/^[\w$#]+(?:\.[\w$#]+)?$/.test(table ?? '')) continue;
    call.table = table;
    const collection = variable(call.args[slot]);
    if (collection) {
      if (!collections.has(collection)) collections.set(collection, []);
      collections.get(collection).push(call);
    }
  }
  for (const call of calls) {
    if (call.method !== 'SET_TABLE_COLUMN' && call.method !== 'SET_COLUMN_VALUES') continue;
    const matches = collections.get(call.collection) ?? [];
    const next = matches.find(consumer => consumer.i > call.i);
    if (!next || matches.some(consumer => consumer.table !== next.table) ||
        resets.get(call.collection)?.some(reset => reset > call.i && reset < next.i)) continue;
    call.table = next.table;
    const slot = call.method === 'SET_TABLE_COLUMN' ? 1 : 0;
    const column = literal(call.args[slot]);
    const datatype = deliveryDatatype(literal(call.args[slot + 1]));
    if (/^[\w$#]+$/.test(column ?? '') && datatype) call.column = { table: next.table, column, datatype };
    if (!descriptors.has(next.token)) descriptors.set(next.token, []);
    descriptors.get(next.token).push(call);
  }
  return new Map(calls.map(call => {
    const inputs = descriptors.get(call.token);
    const type = call.method === 'CREATE_INDEX' ? 'index' : call.method === 'CREATE_CONSTRAINT' ?
      { P: 'primary-key', U: 'unique-key' }[literal(call.args[3])] : undefined;
    const nameBinding = bindings.get(variable(call.args[1]));
    const name = literal(call.args[1]) ?? (nameBinding?.at < call.i ? nameBinding.value : undefined);
    const columns = inputs?.map(input => input.method === 'SET_TABLE_COLUMN' ? literal(input.args[1]) : undefined);
    const key = type && call.table && name && columns?.length && columns.every(column => /^[\w$#]+$/.test(column ?? '')) ?
      { name, table: call.table, type, columns } : undefined;
    return [call.token, { table: call.table, column: call.column, key, shape: inputs?.map(descriptor =>
      [descriptor.method, descriptor.args.slice(descriptor.method === 'SET_TABLE_COLUMN' ? 1 : 0).map(arg => fingerprint(arg))]) }];
  }));
}

function contexts(tokens) {
  const result = new Map();
  let start = 0;
  for (let i = 0; i <= tokens.length; i++) {
    if (i < tokens.length && tokens[i].type !== 'separator') continue;
    const chunk = tokens.slice(start, i);
    if (chunk.some(token => token.value === 'DATABASE_SYS')) {
      for (const [token, context] of scriptContext(chunk)) result.set(token, context);
    }
    start = i + 1;
  }
  return result;
}

function fingerprint(tokens, shape = false) {
  return JSON.stringify(tokens.map(token => [token.type, shape && ['string', 'national', 'number'].includes(token.type) ? '' : token.text]));
}

function operation(spec, tokens, context, sourceForm = 'statement', binding) {
  const dependency = context || sourceForm !== 'statement' || spec.type === 'call' || tokens.some(token => ['&', ':'].includes(token.value));
  const signature = fingerprint(tokens);
  return { kind: spec.kind, type: spec.type, anchor: binding?.table ?? spec.anchor, line: tokens[0].line, endLine: tokens.at(-1).endLine,
    signature: binding?.table ? JSON.stringify([signature, binding.table, binding.shape ?? null]) : signature,
    ...(binding?.table ? { table: binding.table } : {}), ...(binding?.column ? { column: binding.column } : {}),
    ...(binding?.key ? { key: binding.key } : {}),
    ...(spec.type !== 'call' ? { shape: fingerprint(tokens, true) } : {}),
    sourceForm, contextDependent: dependency };
}

export function extractDeliveryOperations(source, { accepts = () => true, kind } = {}) {
  const { tokens, context, truncated } = tokenize(source);
  const bindings = contexts(tokens);
  const operations = [], columns = [], keys = [], unresolvedLocations = [];
  let setupCalls = 0;
  const unresolved = (token, kind) => unresolvedLocations.push({ line: token.line, endLine: token.endLine, kind });
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at];
    const before = tokens[at - 1];
    if (token.type === 'include') { unresolved(token, 'SQL*Plus include'); continue; }
    if (token.value === 'EXECUTE' && tokens[at + 1]?.value === 'IMMEDIATE') {
      const literal = tokens[at + 2];
      if (literal?.type === 'string' && tokens[at + 3]?.value === ';') {
        const statement = tokenize(literal.text);
        if (!statement.truncated && statement.tokens.length) {
          const spec = direct(statement.tokens, 0);
          const nested = statement.tokens.at(-1)?.value === ';' ? statement.tokens.slice(0, -1) : statement.tokens;
          if (spec && nested.every(token => token.value !== ';')) {
            if (accepts(spec)) {
              const found = operation(spec, nested, true, 'literal dynamic SQL');
              operations.push({ ...found, line: token.line, endLine: literal.endLine });
              columns.push(...tableDefinitions(spec, nested, nested.length).map(column =>
                ({ ...column, line: token.line, endLine: literal.endLine, sourceForm: 'literal dynamic SQL' })));
              const key = keyDefinition(spec, nested, 0);
              if (key) keys.push({ ...key, line: token.line, endLine: literal.endLine, sourceForm: 'literal dynamic SQL' });
            }
            at += 3;
            continue;
          }
        }
      }
      unresolved(token, 'Dynamic SQL requiring runtime context');
      continue;
    }
    if (token.type !== 'word' || before?.value === '.') continue;
    const storage = kind === 'storage' && ['TABLE', 'INDEX'].includes(token.value) ? identifier(tokens, at + 1) : undefined;
    const spec = storage?.name && tokens[storage.at]?.value === 'IS' ? { ...storage, type: 'ddl', kind: 'STORAGE ' + token.value } :
      direct(tokens, at) ?? packageCall(tokens, at);
    if (!spec) continue;
    const end = statementEnd(tokens, at);
    if (end < 0) { unresolved(token, 'Statement boundary unavailable'); continue; }
    const body = tokens.slice(at, end);
    // Only capture a package invocation that constitutes the whole statement's tail.
    if (spec.type !== 'call' || body.at(-1)?.value === ')') {
      const database = spec.name.startsWith('DATABASE_SYS.');
      const binding = bindings.get(token);
      if (database && preparatory.has(spec.anchor)) setupCalls++;
      else if (database && !binding?.table) unresolved(token, 'Database_SYS table binding unavailable');
      else if (accepts(binding?.table ? { ...spec, anchor: binding.table } : spec)) {
        operations.push(operation(spec, body, context, undefined, binding));
        if (binding?.column) columns.push({ ...binding.column, line: token.line, endLine: body.at(-1).endLine, sourceForm: 'Database_SYS descriptor' });
        else columns.push(...tableDefinitions(spec, tokens, end));
        if (binding?.key) keys.push({ ...binding.key, line: token.line, endLine: body.at(-1).endLine, sourceForm: 'Database_SYS constraint' });
        else {
          const key = keyDefinition(spec, tokens, at);
          if (key) keys.push(key);
        }
      }
      at = end;
    }
  }
  return { operations, columns, keys, unresolved: unresolvedLocations.length, unresolvedLocations, setupCalls, truncated };
}
