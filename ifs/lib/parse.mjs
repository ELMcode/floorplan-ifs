import { createHash } from 'node:crypto';
import path from 'node:path';
import { attributeOrigins, compilerGuards, marbleScopes } from './source-context.mjs';
import { extractOracleModel, sqlCallArity } from './oracle-model.mjs';

import { modelExtensions, sqlExtensions } from './artifact-kinds.mjs';

const modelKinds = new Set(modelExtensions);
const sqlKinds = new Set(sqlExtensions);
const marbleKinds = new Set(['client', 'projection', 'fragment', 'bo', 'offline', 'app', 'outbound']);
const ident = '[A-Za-z][\\w$#]*';
const xmlName = '[A-Za-z][\\w$#]*';
const wrappers = { '[': ']', '{': '}', '(': ')', '<': '>' };
const utf8 = new TextDecoder('utf-8', { fatal: true });
const legacy = new TextDecoder('windows-1252');
const utf16 = new TextDecoder('utf-16be');
const digest = (input) => createHash('sha256').update(input).digest('base64url');
const upper = (word) => word.toUpperCase();
// Small captured identifiers must not retain the whole decoded source through V8 sliced strings.
const owned = (value) => value?.length > 12 ? Buffer.from(value).toString() : value;
export const dbName = (name) => name.replace(/(?<=[A-Za-z0-9])([A-Z])/g, '_$1').toUpperCase();
export const folded = (name) => name.replaceAll('_', '').toUpperCase();

const nullCandidate = /[=>]\s*(?:\(\s*)*NULL\b|\bNULL\s*(?:\)\s*)*[!^=<>~]/i;
const leftBoundary = new Set(['IF', 'ELSIF', 'WHILE', 'WHEN', 'AND', 'OR', 'NOT', '(']);
const rightBoundary = new Set(['THEN', 'LOOP', 'AND', 'OR', ')', 'IS', undefined]);
const equality = new Set(['=', '<>', '!=', '^=', '~=']);

function literalNullOperand(tokens, operator, step) {
  let i = operator + step;
  const opening = step > 0 ? '(' : ')';
  const closing = step > 0 ? ')' : '(';
  let wrapped = 0;
  while (tokens[i]?.word === opening) { wrapped++; i += step; }
  if (tokens[i]?.word !== 'NULL') return false;
  i += step;
  while (wrapped > 0) {
    if (tokens[i]?.word !== closing) return false;
    wrapped--;
    i += step;
  }
  // In f(NULL) and NULL || 'suffix', the operand is an expression, not the literal.
  return (step > 0 ? rightBoundary : leftBoundary).has(tokens[i]?.word);
}

// A semicolon ends a predicate. UPDATE SET assignments in the branch body are separate.
function nullComparisons(code, lineAt) {
  if (!nullCandidate.test(code)) return [];
  const lines = new Set();
  for (const statement of code.matchAll(/[^;]+/g)) {
    if (!nullCandidate.test(statement[0])) continue;
    const tokens = Array.from(statement[0].matchAll(/[\w$#]+|:=|=>|<=|>=|<>|[!^~]=|\|\||\S/g),
      match => ({ word: match[0].toUpperCase(), offset: statement.index + match.index }));
    let condition = false;
    const cases = [];
    for (const [i, token] of tokens.entries()) {
      const word = token.word;
      if (word === 'CASE' && tokens[i - 1]?.word !== 'END') cases.push(condition);
      else if (word === 'END' && !['IF','LOOP'].includes(tokens[i + 1]?.word)) condition = cases.pop() ?? false;
      else if (['IF','ELSIF','WHILE','WHEN'].includes(word) && tokens[i - 1]?.word !== 'END') condition = true;
      else if (['THEN','LOOP','ELSE'].includes(word)) condition = false;
      else if (condition && equality.has(word) && (literalNullOperand(tokens, i, 1) || literalNullOperand(tokens, i, -1))) {
        lines.add(lineAt(token.offset));
      }
    }
  }
  return [...lines];
}

export function kindOf(file) {
  const name = path.basename(file).toLowerCase();
  if (name === 'deploy.ini') return 'component';
  const ext = path.extname(name).slice(1);
  return modelKinds.has(ext) || sqlKinds.has(ext) || ext === 'mkd' ? ext : null;
}

export function decode(bytes) {
  if (bytes[0] === 255 && bytes[1] === 254) return bytes.toString('utf16le', 2);
  if (bytes[0] === 254 && bytes[1] === 255) return utf16.decode(bytes);
  try { return utf8.decode(bytes); } catch { return legacy.decode(bytes); }
}

function mask(text, sql, literal, keepLiterals = false, comment) {
  const tokens = sql ? /--|\/\*|(?<![\w$#])n?q'|["']/gi : /--|\/\/|\/\*|["']/g;
  const parts = [];
  let previous = 0;
  for (let match; (match = tokens.exec(text));) {
    const start = match.index;
    const token = match[0];
    let end = tokens.lastIndex;
    if (token === '--' || token === '//') {
      const newline = text.indexOf('\n', end);
      end = newline < 0 ? text.length : newline;
    } else if (token === '/*') {
      const close = text.indexOf('*/', end);
      end = close < 0 ? text.length : close + 2;
    } else if (token.length > 1) {
      const closer = (wrappers[text[end]] ?? text[end]) + "'";
      const close = text.indexOf(closer, end + 1);
      end = close < 0 ? text.length : close + 2;
    } else {
      while (end < text.length) {
        const close = text.indexOf(token, end);
        if (close < 0) { end = text.length; break; }
        end = close + 1;
        if (sql && text[end] === token) { end++; continue; }
        if (!sql && text[close - 1] === '\\') {
          let escapes = 0;
          for (let i = close - 1; i > start && text[i] === '\\'; i--) escapes++;
          if (escapes % 2) continue;
        }
        break;
      }
      if (literal && token === '"' && end > start + 1) literal(start, text.slice(start + 1, end - 1));
    }
    if (comment) {
      if (token === '--' || token === '//' || token === '/*') comment(start, end, token);
      tokens.lastIndex = end;
      continue;
    }
    const fragment = text.slice(start, end);
    const preserve = keepLiterals && !['--', '//', '/*'].includes(token);
    parts.push(text.slice(previous, start), preserve ? fragment : fragment.replace(/[^\r\n]/g, ' '));
    previous = tokens.lastIndex = end;
  }
  return parts.length ? parts.join('') + text.slice(previous) : text;
}

// Use the same string and comment boundaries as the index, including Oracle q-quotes.
export function visitSourceComments(text, kind, visit) {
  if (modelKinds.has(kind) && /^\s*</.test(text)) {
    for (const match of text.matchAll(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<!--[\s\S]*?(?:-->|$)/g)) {
      if (match[0].startsWith('<!--')) visit(match.index, match.index + match[0].length, '<!--');
    }
  } else if (modelKinds.has(kind) || sqlKinds.has(kind)) {
    mask(text, sqlKinds.has(kind), undefined, false, visit);
  }
}

function locations(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return {
    lines: starts.length - Number(text.endsWith('\n')),
    at(pos) {
      let left = 0, right = starts.length;
      while (left + 1 < right) {
        const middle = (left + right) >>> 1;
        if (starts[middle] <= pos) left = middle;
        else right = middle;
      }
      return left + 1;
    },
  };
}

function closeParen(code, start) {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    if (code[i] === '(') depth++;
    if (code[i] === ')' && --depth === 0) return i;
    if (code[i] === ';') break;
  }
  return -1;
}

function annotations(code, offset) {
  const lines = code.slice(Math.max(0, offset - 560), offset).split('\n');
  if (lines.pop().trim()) return '';
  const found = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!/^@[A-Za-z_]/.test(line)) break;
    found.push(line);
  }
  return found.reverse().join('\n');
}

const guardsFor = (code, raw) => code.includes('$') ? compilerGuards(code, raw) : () => [];

function readSql(code, add, members, raw = code, guardsAt = guardsFor(code, raw)) {
  const packages = [];
  for (const m of code.matchAll(new RegExp('\\bPACKAGE\\s+(?:BODY\\s+)?(' + ident + ')\\s+(?:AS|IS|AUTHID)\\b', 'gi'))) packages.push(m[1]);
  for (const m of code.matchAll(/^[ \t]*(PROCEDURE|FUNCTION)\s+([A-Za-z][\w$#]*)\s*(\()?/gim)) {
    const start = m.index + m[0].length;
    const close = m[3] ? closeParen(code, start - 1) : start - 1;
    if (close < 0) continue;
    const tail = /^\s*(?:RETURN\s+([\w.$#%]+(?:\s*\([^;()]*\))?))?\s*(?:(?:DETERMINISTIC|PIPELINED|RESULT_CACHE|PARALLEL_ENABLE)\b\s*)*(IS\b|AS\b|;)/i.exec(code.slice(close + 1, close + 1024));
    if (!tail) continue;
    const preceding = annotations(code, m.index);
    const annotation = /@(Override|Overtake)\b/i.exec(preceding);
    const guards = [...preceding.matchAll(/@DynamicComponentDependency\s+\(?\s*([A-Za-z]\w*)/gi)].map(m => upper(m[1]));
    const signature = code.slice(start, close).trim().replace(/\s+/g, ' ').replace(/\s*([,().%])\s*/g, '$1');
    const end = close + 1 + tail[0].length;
    members.push({ kind: m[1].toLowerCase(), name: m[2], offset: m.index, end,
      signature: upper(signature + (tail[1] ? ' RETURN ' + tail[1] : '')), declaration: tail[2] === ';',
      ...(annotation ? { annotation: annotation[1].toLowerCase() } : {}), ...(guards.length ? { guards } : {}) });
  }
  for (let i = 0; i < members.length; i++) {
    if (!members[i].declaration) members[i].blockEnd = members[i + 1]?.offset ?? code.length;
  }
  for (const m of code.matchAll(/\b([A-Za-z][\w$#]*_(?:API|SYS|RPI|SVC))\s*\.\s*([A-Za-z][\w$#]*)\s*\(/gi)) {
    add('call', m[1] + '.' + m[2], m.index, undefined, guardsAt(m.index), sqlCallArity(code, raw, m.index + m[0].length - 1));
  }
  for (const m of code.matchAll(/(?:^[ \t]*|\b(?:RETURN|THEN|ELSE|BEGIN)[ \t]+|:=[ \t]*)([A-Za-z][\w$#]*_(?:API|SYS|RPI|SVC))[ \t]*\.[ \t]*([A-Za-z][\w$#]*)[ \t]*;/gim)) {
    const offset = m.index + m[0].indexOf(m[1]);
    add('call', m[1] + '.' + m[2], offset, undefined, guardsAt(offset), 0, { bare: true });
  }
  if (members.length) {
    const routines = new Set(members.map(member => upper(member.name)));
    for (const m of code.matchAll(/(?<![\w.$#])([A-Za-z][\w$#]*)[ \t]*\(/g)) {
      const declared = routines.has(upper(m[1]));
      if ((!declared && !/[A-Za-z0-9]__{1,3}$/.test(m[1])) ||
          /(?:\bPROCEDURE|\bFUNCTION|\.)\s*$/i.test(code.slice(Math.max(0, m.index - 32), m.index))) continue;
      add('local-call', m[1], m.index, undefined, guardsAt(m.index),
        sqlCallArity(code, raw, m.index + m[0].length - 1), declared ? undefined : { localCandidate: true });
    }
  }
  const ctes = new Map();
  if (/\bWITH\s+[A-Za-z]\w*\s*(?:\([^;]{0,250}\)\s*)?AS\s*\(/i.test(code)) {
    for (const m of code.matchAll(/\bWITH\s+([A-Za-z][\w$#]*)\s*(?:\([^;]{0,250}\)\s*)?AS\s*\(/gi)) {
      const name = upper(m[1]);
      if (!ctes.has(name)) ctes.set(name, []);
      ctes.get(name).push(m.index);
    }
  }
  for (const m of code.matchAll(/\b(?:FROM|JOIN|UPDATE|USING|INSERT\s+INTO|MERGE\s+INTO)\s+(?:(?:&\w+|[A-Za-z][\w$#]*)\s*\.\.?\s*)?([A-Za-z][\w$#]*)/gi)) {
    const local = ctes.get(upper(m[1]));
    if (local?.some(i => i < m.index && code.lastIndexOf(';', m.index) < i)) continue;
    if (/_(?:TAB|CFV|CLV|PUB|VRT|VIEW|MV)$/i.test(m[1]) || /^(?:FROM|JOIN)\b/i.test(m[0])) {
      if (!/^(?:DUAL|SELECT|TABLE|THE|JSON_TABLE|XMLTABLE|ONLY|SET|INDICATOR|IDENTITY|NULL)$/i.test(m[1])) {
        add(/^(?:UPDATE|INSERT|MERGE)/i.test(m[0]) || /\bDELETE\s*$/i.test(code.slice(Math.max(0, m.index - 28), m.index)) ? 'write' : 'read', m[1], m.index);
      }
    }
  }
  for (const m of code.matchAll(/^\s*(?:(?:CREATE\s+(?:OR\s+REPLACE\s+)?)?(?:MATERIALIZED\s+)?VIEW|(?:CREATE\s+(?:GLOBAL\s+TEMPORARY\s+)?)?TABLE)\s+(?:(?:&\w+|\w+)\.\.?)?([A-Za-z][\w$#]*)/gim)) {
    const at = m.index + m[0].search(/\S/);
    const annotation = /@(Override|Overtake)\b/i.exec(annotations(code, at));
    const end = m.index + m[0].length;
    const terminator = code.indexOf(';', end);
    members.push({ kind: 'relation', name: m[1], offset: at, end, blockEnd: terminator < 0 ? code.length : terminator + 1,
      ...(annotation ? { annotation: annotation[1].toLowerCase() } : {}) });
  }
  return packages;
}

function readMarble(code, kind, add, members, raw) {
  for (const m of code.matchAll(/\binclude\s+fragment\s+([A-Za-z]\w*)\s*;/gi)) {
    const context = annotations(code, m.index);
    const guards = [...context.matchAll(/@DynamicComponentDependency[ \t]+([A-Za-z]\w*)/gi)].map(v => upper(v[1]));
    add('include', m[1], m.index, guards[0], guards);
  }
  if (kind === 'client') {
    const target = /^\s*projection\s+([A-Za-z]\w*)\s*;/im.exec(code);
    if (target) add('projection', target[1], target.index + target[0].toLowerCase().indexOf('projection'));
  }
  if (kind === 'app') for (const m of code.matchAll(/^\s*clientmodel\s+([A-Za-z]\w*)\s*;/gim)) {
    add('client', m[1], m.index + m[0].toLowerCase().indexOf('clientmodel'));
  }
  for (const m of code.matchAll(/^[ \t]*(entityset|singleton|entity|query|virtual|structure|action|function|parameter|enumeration|page|list|group|selector|command|initcontext|reference|array|aggregate|attribute|dialog|assistant|method)\s+([A-Za-z]\w*)([^;{\r\n]*)/gim)) {
    const [type, name] = [m[1].toLowerCase(), m[2]];
    if (type === 'method' && kind !== 'outbound') continue;
    const binding = /\b(for|using)\s+([A-Za-z]\w*)/i.exec(m[3]);
    const context = annotations(code, m.index);
    const annotation = /@(Override|Overtake)\b/i.exec(context);
    const guards = [...context.matchAll(/@DynamicComponentDependency[ \t]+([A-Za-z]\w*)/gi)].map(v => upper(v[1]));
    const qualifier = guards[0];
    members.push({ kind: type, name, offset: m.index, end: m.index + m[0].length,
      signature: upper(m[3].trim().replace(/\s+/g, ' ')), ...(annotation ? { annotation: annotation[1].toLowerCase() } : {}) });
    if (binding && /^(entityset|singleton)$/.test(type) && kind !== 'client') add('entity', binding[2], m.index, qualifier, guards);
    if (binding && /^(page|list|group|selector|command|dialog|assistant)$/.test(type)) add('binding', binding[2], m.index);
    if (type === 'entity' && kind !== 'client') {
      const using = /\busing\s+(?:(?:entity|query|virtual|structure)\s+)?([A-Za-z]\w*)/i.exec(m[3]);
      add('entity', using?.[1] ?? name, m.index, qualifier, guards);
    }
    if (type === 'reference' || type === 'array' || type === 'aggregate') {
      const target = /\bto\s+([A-Za-z]\w*)/i.exec(m[3]) || /\)\s+([A-Za-z]\w*)/i.exec(m[3]);
      if (target) add('entity', target[1], m.index, qualifier, guards);
    }
  }
  for (const m of code.matchAll(/\b(?:call|bulkcall)\s+([A-Za-z]\w*)\s*\(/gi)) add('action', m[1], m.index);
  for (const m of code.matchAll(/\b(?:Enumeration|EnumerationRef)\s*\(\s*([A-Za-z]\w*)\s*\)/gi)) add('enumeration', m[1], m.index);
  for (const m of code.matchAll(/\bmainentity\s+([A-Za-z]\w*)\b/gi)) add('entity', m[1], m.index);
  marbleScopes(code, raw, members);
  const operationParameters = new Map();
  for (const member of members) {
    if (member.kind === 'parameter' && ['action', 'function'].includes(member.parent?.kind)) {
      if (!operationParameters.has(member.parent)) operationParameters.set(member.parent, []);
      const mandatory = /^\s*\{\s*mandatory\s*=\s*true\s*;\s*\}/i.test(code.slice(member.end, member.blockEnd));
      operationParameters.get(member.parent).push([upper(member.name), normalizeType(member.signature), mandatory]);
    }
    if (member.depth && !member.blockEnd && ['command', 'group', 'list', 'selector', 'dialog', 'assistant'].includes(member.kind) &&
        code[member.end] === ';') {
      member.reference = true;
      add('ui-use', member.name, member.offset);
    }
  }
  for (const operation of members) {
    if (operation.kind === 'action' || operation.kind === 'function') {
      operation.contractSignature = JSON.stringify([normalizeType(operation.signature), operationParameters.get(operation) ?? []]);
    }
  }
}

const normalizeType = type => type.replace(/\s*([()<>,.])\s*/g, '$1');

function xmlModel(code, kind, logicalName, add, members) {
  for (const m of code.matchAll(/<(ATTRIBUTE|VALUE|ASSOCIATION)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi)) {
    const name = tag(m[0], 'NAME');
    if (!name) continue;
    const type = m[1].toUpperCase();
    members.push({ kind: type.toLowerCase(), name, offset: m.index, end: m.index + m[0].length,
      ...(type === 'ATTRIBUTE' ? { blockEnd: m.index + m[0].length } : {}),
      signature: [tag(m[0], 'DATATYPE'), tag(m[0], 'LENGTH')].filter(Boolean).map(upper).join(' '),
      fingerprint: digest(m[0].replace(/\r\n/g, '\n')) });
    if (type === 'ASSOCIATION') {
      const target = tag(m[0], 'TO_ENTITY') || tag(m[0], 'REF_ENTITY');
      if (target) add('entity', target, m.index);
    }
    const enumeration = tag(m[0], 'ENUMERATION_NAME') || tag(m[0], 'ENUMERATION');
    if (enumeration) add('enumeration', enumeration, m.index);
    const expression = /<DB_SQL_IMPLEMENTATION>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/DB_SQL_IMPLEMENTATION>/i.exec(m[0]);
    if (expression) {
      const offset = m.index + expression.index + expression[0].indexOf(expression[1]);
      readSql(mask(expression[1], true), (kind, name, local, ...target) => add(kind, name, offset + local, ...target), [], expression[1]);
    }
  }
  if (kind !== 'entity') return [];
  if (/<(?:ABSTRACT|IS_ABSTRACT)>\s*(?:TRUE|YES|1)\s*</i.test(code)) return [];
  return [tag(code, 'DB_TABLE_NAME') || dbName(logicalName) + '_TAB', tag(code, 'DB_VIEW_NAME') || dbName(logicalName)];
}

function tag(code, name) {
  return new RegExp('<' + name + '>\\s*(' + xmlName + ')\\s*</' + name + '>', 'i').exec(code)?.[1];
}

function projectionApi(code) {
  const api = {};
  let depth = 0;
  for (const token of code.matchAll(/^[ \t]*(category|apiclass|deprecated|businessobject)\s+([A-Za-z]\w*(?:\s*,\s*[A-Za-z]\w*)*)\s*(?=[;{])|[{}]/gim)) {
    if (token[0] === '{') depth++;
    else if (token[0] === '}') depth = Math.max(0, depth - 1);
    else if (!depth) {
      const value = token[2];
      switch (token[1].toLowerCase()) {
        case 'category': api.categories = value.split(/\s*,\s*/).map(owned); break;
        case 'apiclass': api.apiClass = owned(value); break;
        case 'deprecated': if (/^(true|false)$/i.test(value)) api.deprecated = /^true$/i.test(value); break;
        case 'businessobject': api.businessObject = owned(value); break;
      }
    }
  }
  return Object.keys(api).length ? api : undefined;
}

export function parseArtifact(relative, kind, layer, bytes) {
  const raw = decode(bytes);
  const loc = locations(raw);
  const refs = [];
  const members = [];
  const file = path.posix.basename(relative);
  const fileName = file.replace(/\.[^.]+$/, '').replace(/-(Core|Cust|Base|Ext)$/i, '');
  const segments = relative.split('/');
  const marker = segments.findIndex((s) => /^(?:model|source)$/i.test(s));
  const folderComponent = marker >= 0 && marker + 2 < segments.length ? segments[marker + 1] : segments[0];
  const fallback = /^[A-Za-z][\w$#]*$/.test(folderComponent) && segments.length > 1 ? upper(folderComponent) : 'UNASSIGNED';
  const add = (kind, name, offset, qualifier, guards, arity, metadata) => {
    refs.push({ kind, name, offset, ...(qualifier ? { qualifier: upper(qualifier) } : {}),
      ...(guards?.length ? { guards } : {}), ...(Number.isInteger(arity) ? { arity } : {}), ...metadata });
  };
  let component;
  let declaredLayer;
  let name;
  let api;
  let packages = [];
  let nullLines;
  let relations = [];
  let sourceGuards;
  let declaration = 1;
  if (kind === 'component') {
    name = fallback;
    let connections = false;
    for (const m of raw.matchAll(/^[ \t]*(?:\[([^\]\r\n]+)\]|([A-Za-z]\w*)[ \t]*=[ \t]*(STATIC|DYNAMIC)\b)/gim)) {
      if (m[1]) connections = upper(m[1].trim()) === 'CONNECTIONS';
      else if (connections) add('component', m[2], m.index, m[3]);
    }
  } else if (kind === 'mkd') {
    for (const m of raw.matchAll(/^[ \t]*(?:Get|Post|Patch|Put|Delete|Head)\s+(?:ExpectFail\s+)?([A-Za-z]\w*)\.svc(?:\/|\b)/gim)) {
      add('rest-test', m[1], m.index);
    }
  } else if (modelKinds.has(kind) && /^\s*</.test(raw) && !marbleKinds.has(kind)) {
    const cleaned = raw.replace(/<!--[\s\S]*?-->/g, (value) => value.replace(/[^\r\n]/g, ' '));
    // The owning NAME comes after nested designer metadata in some XML models.
    const header = cleaned.replace(/<(DIAGRAMS|COMMENTS|CODE_GENERATION_PROPERTIES)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi,
      (value) => value.replace(/[^\r\n]/g, ' '));
    name = tag(header, 'NAME');
    component = tag(header, 'COMPONENT');
    declaredLayer = tag(header, 'LAYER');
    declaration = loc.at(Math.max(0, header.indexOf('<NAME>')));
    relations = xmlModel(cleaned, kind, name || fileName, add, members);
  } else if (marbleKinds.has(kind) || sqlKinds.has(kind)) {
    const sql = sqlKinds.has(kind);
    const code = mask(raw, sql, sql ? undefined : (start, value) => {
      const property = /\b(from|where|fetch|implementation|sql)\s*=\s*$/i.exec(raw.slice(Math.max(0, start - 70), start));
      if (!property) return;
      const local = (kind, name, offset, ...target) => add(kind, name, start + 1 + offset, ...target);
      if (/^from$/i.test(property[1]) && /^[A-Za-z][\w$#]*$/.test(value)) local('read', value, 0);
      readSql(mask(value, true), local, [], value);
    });
    component = /^\s*component\s+([A-Za-z]\w*)\s*;/im.exec(code)?.[1];
    declaredLayer = /^\s*layer\s+([A-Za-z]\w*)\s*;/im.exec(code)?.[1];
    if (sql) {
      if (['plsql', 'plsvc', 'apy', 'pltst'].includes(kind)) nullLines = nullComparisons(code, loc.at);
      sourceGuards = guardsFor(code, raw);
      packages = readSql(code, add, members, raw, sourceGuards);
    } else {
      const keyword = kind === 'bo' ? 'businessobject' : kind === 'app' ? 'appname' : kind;
      const definition = new RegExp('^[ \\t]*' + keyword + '\\s+([A-Za-z]\\w*)\\s*;', 'im').exec(code);
      name = definition?.[1];
      if (definition) declaration = loc.at(definition.index);
      if (kind === 'projection' && definition) api = projectionApi(code);
      readMarble(code, kind, add, members, raw);
    }
  }
  for (const member of members) {
    member.name = owned(member.name);
    if (member.signature) member.signature = owned(member.signature);
    member.line = loc.at(member.offset);
    if (member.blockEnd > member.end && !member.declaration) {
      member.endLine = loc.at(member.blockEnd - 1);
      const body = raw.slice(member.end, member.blockEnd);
      const text = semanticText(body, sqlKinds.has(kind));
      member.fingerprint = digest(text);
      if (/\$(?:TEXT)?SEARCH\b/i.test(text)) member.searchPatch = true;
    }
  }
  const record = { path: relative, kind, layer, component: component ? upper(component) : fallback,
    declaredLayer: owned(declaredLayer), name: owned(name) || fileName, line: declaration, bytes: bytes.length,
    lines: loc.lines, hash: digest(bytes), members, packages: packages.map(owned), relations: relations.map(owned) };
  if (api) record.api = api;
  const model = extractOracleModel(raw, record);
  if (nullLines?.length) record.nullComparisons = nullLines;
  if (model) {
    for (const source of model.relationRefs ?? []) add('read', source.name, source.offset, undefined, sourceGuards?.(source.offset));
    delete model.relationRefs;
    if (Object.keys(model).length) record.oracle = model;
  }
  attributeOrigins(members, refs, loc.at);
  const references = new Map();
  for (const { offset, origin: nearest, ...ref } of refs) {
    const origin = ref.kind === 'ui-use' && nearest?.reference ? nearest.parent : nearest;
    const sourceMember = origin ? keyForMember(origin) : undefined;
    if (origin?.guards?.length) ref.guards = [...new Set([...(ref.guards ?? []), ...origin.guards])].sort();
    const callLine = kind === 'entity' && origin?.kind === 'attribute' && ref.kind === 'call' ? loc.at(offset) : undefined;
    const key = [ref.kind, upper(ref.name), ref.qualifier, ref.guards?.join(','), sourceMember, ref.arity, callLine].join(':');
    if (!references.has(key)) references.set(key, { ...ref, name: owned(ref.name), line: loc.at(offset), ...(sourceMember ? { sourceMember } : {}) });
  }
  for (const member of members) {
    delete member.parent;
    delete member.offset;
    delete member.end;
    delete member.blockEnd;
  }
  record.refs = [...references.values()];
  return record;
}

export const keyForMember = ({ name, kind, line }) => [line, kind, upper(name)].join(':');
export const semanticText = (text, sql = true) => mask(text, sql, undefined, true).replace(/\s+/g, ' ').trim();
