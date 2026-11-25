const quoteEnds = { '[': ']', '{': '}', '(': ')', '<': '>' };
const routineKinds = new Set(['PROCEDURE', 'FUNCTION']);
const sqlKinds = new Set(['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'MERGE']);
const branchStops = new Set(['ELSIF', 'ELSE', 'END']);
const compileStops = new Set(['$ELSIF', '$ELSE', '$END']);
const caseStops = new Set(['WHEN', 'ELSE', 'END']);
const blockStops = new Set(['END', 'EXCEPTION']);
const endOnly = new Set(['END']);
const handlers = new Set(['WHEN', 'END']);
const errorMethods = new Set(['APPL_GENERAL', 'CHECK_NOT_NULL', 'ITEM_FORMAT', 'ITEM_INSERT', 'ITEM_NOT_EXIST',
  'ITEM_UPDATE', 'RECORD_EXIST', 'RECORD_GENERAL', 'RECORD_LOCKED', 'RECORD_NOT_EXIST', 'RECORD_REMOVED']);
const unconditionalErrors = new Set([...errorMethods].filter((name) => name !== 'CHECK_NOT_NULL'));
const upper = (value) => value.toUpperCase();

// Position and value are kept separately so strings can never become language keywords.
function tokenize(source) {
  const pattern = /\s+|--[^\r\n]*|\/\*[^]*?(?:\*\/|$)|n?q'|n?'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|[A-Za-z_$#][\w$#]*|\d+(?:\.\d+)?|:=|=>|<<|>>|\.\.|[^]/gi;
  const tokens = [];
  let line = 1;
  for (let match; (match = pattern.exec(source));) {
    const start = match.index;
    let raw = match[0];
    let quoted = /^(?:n?q|n)?'/i.test(raw);
    if (/^n?q'$/i.test(raw)) {
      const delimiter = source[pattern.lastIndex];
      const closer = (quoteEnds[delimiter] ?? delimiter) + "'";
      const found = source.indexOf(closer, pattern.lastIndex + 1);
      pattern.lastIndex = found === -1 ? source.length : found + closer.length;
      raw = source.slice(start, pattern.lastIndex);
      quoted = true;
    }
    const end = pattern.lastIndex;
    const lastLine = line + (raw.match(/\r\n|\r|\n/g)?.length ?? 0);
    if (!/^\s|^--|^\/\*/.test(raw)) {
      const identifier = !quoted && (/^[A-Za-z_#]/.test(raw) || raw.startsWith('"'));
      tokens.push({ raw, value: quoted || raw.startsWith('"') ? '' : upper(raw),
        name: identifier ? (raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw) : null,
        start, end, line, lastLine });
    }
    line = lastLine;
  }
  return tokens;
}

function textOf(source, tokens) {
  return tokens.length ? source.slice(tokens[0].start, tokens.at(-1).end).trim() : '';
}

function qualifier(tokens, offset) {
  let next = offset;
  const parts = [];
  while (tokens[next]?.name) {
    parts.push(tokens[next++].name);
    if (!['.', '..'].includes(tokens[next]?.value) || !tokens[next + 1]?.name) break;
    next++;
  }
  return { parts, next };
}

function findBoundary(tokens, start, stops) {
  let depth = 0;
  let expressions = 0;
  for (let index = start; index < tokens.length; index++) {
    const value = tokens[index].value;
    if (!depth && !expressions && stops.has(value)) return index;
    if (value === '(') depth++;
    if (value === ')') depth = Math.max(0, depth - 1);
    if (value === 'CASE') expressions++;
    if (value === 'END' && expressions) expressions--;
  }
  return tokens.length;
}

function stepAt(kind, token, label, metadata = {}) {
  return { id: `${kind}:${token.start}`, kind, label, line: token.line, ...metadata };
}

function annotationsBefore(source, token) {
  const prefix = source.slice(Math.max(0, token.start - 2000), token.start);
  const previous = prefix.split(/\r\n|\r|\n/);
  if (previous.pop().trim()) return {};
  const annotations = [];
  while (/^\s*@[A-Za-z_]\w*/.test(previous.at(-1) ?? '')) annotations.unshift(previous.pop());
  if (!annotations.length) return {};
  const annotation = /@(Override|Overtake)\b/i.exec(annotations.join('\n'))?.[1]?.toLowerCase();
  const startLine = token.line - annotations.length;
  return { startLine, ...(annotation && { annotation }) };
}

function routineCandidate(tokens, index) {
  const start = tokens[index];
  if (!routineKinds.has(start?.value) || !tokens[index + 1]?.name) return null;
  const previous = tokens[index - 1]?.value;
  if (['.', '..', 'END', 'TYPE'].includes(previous)) return null;
  const { parts, next } = qualifier(tokens, index + 1);
  if (!['(', 'IS', 'AS', 'RETURN', 'AUTHID', ';'].includes(tokens[next]?.value)) return null;
  const headerEnd = findBoundary(tokens, next, new Set(['IS', 'AS', ';', 'BEGIN', 'END']));
  if (!['IS', 'AS', ';'].includes(tokens[headerEnd]?.value)) return null;
  return { start, name: parts.at(-1), parts, headerEnd };
}

function packageOf(tokens) {
  const packageIndex = tokens.findIndex((token) => token.value === 'PACKAGE');
  if (packageIndex < 0) return null;
  const firstName = packageIndex + (tokens[packageIndex + 1]?.value === 'BODY' ? 2 : 1);
  return qualifier(tokens, firstName).parts.at(-1) ?? null;
}

function sqlStart(tokens) {
  if (sqlKinds.has(tokens[0]?.value)) return 0;
  if (tokens[0]?.value === 'FORALL') return findBoundary(tokens, 1, sqlKinds);
  if (tokens[0]?.value === 'OPEN') return findBoundary(tokens, 1, new Set(['WITH', 'SELECT']));
  return tokens.findIndex((token, index) => token.value === 'SELECT' && tokens[index - 1]?.value === '(');
}

const relationFunctions = new Set(['DUAL', 'TABLE', 'THE', 'JSON_TABLE', 'XMLTABLE', 'ONLY', 'SELECT', 'SET', 'VALUES']);
const clauseEnds = new Set(['WHERE', 'GROUP', 'ORDER', 'HAVING', 'CONNECT', 'START', 'MODEL', 'MATCH_RECOGNIZE',
  'UNION', 'MINUS', 'INTERSECT', 'FETCH', 'OFFSET', 'FOR', 'RETURNING', 'SET', 'VALUES', 'INTO', 'WHEN']);

function cteAliases(tokens, start, parens) {
  const names = new Set();
  for (let current = start; tokens[current]?.name;) {
    let after = current + 1;
    if (tokens[after]?.value === '(') after = (parens.get(after) ?? tokens.length) + 1;
    if (tokens[after]?.value !== 'AS' || tokens[after + 1]?.value !== '(') break;
    const end = parens.get(after + 1);
    if (end === undefined) break;
    names.add(upper(tokens[current].name));
    if (tokens[end + 1]?.value !== ',') break;
    current = end + 2;
  }
  return names;
}

function sqlEffects(tokens, start, parens) {
  if (start < 0 || start >= tokens.length) return [];
  const effects = [];
  const aliases = new Map();
  const operation = tokens[start].value;
  let targetIndex = -1;
  if (operation === 'UPDATE') targetIndex = start + 1;
  if (operation === 'INSERT' || operation === 'MERGE') targetIndex = start + 2;
  if (operation === 'DELETE') targetIndex = start + (tokens[start + 1]?.value === 'FROM' ? 2 : 1);
  const targets = new Set();
  const queries = new Set();
  let depth = 0;
  const from = new Set();
  const addRelation = (index, kind, verb) => {
    if (tokens[index]?.value === '&') index++;
    const { parts, next } = qualifier(tokens, index);
    if (!parts.length || relationFunctions.has(upper(parts[0]))) return;
    const remote = tokens[next]?.value === '@';
    const databaseLink = remote ? qualifier(tokens, next + 1).parts.join('.') : '';
    if (remote && !databaseLink) return;
    if (kind === 'read' && !remote && parts.length === 1 && aliases.size && [...aliases.values()].some(scope => scope.has(upper(parts[0])))) return;
    const target = parts.join('.') + (remote ? '@' + databaseLink : '');
    if (kind === 'write') targets.add(index);
    effects.push({ index, order: tokens[index].start, step: stepAt(kind, tokens[index], target, { target, operation: verb }) });
  };
  if (targetIndex >= 0) addRelation(targetIndex, 'write', operation);
  for (let index = start; index < tokens.length; index++) {
    const value = tokens[index].value;
    if (value === '(') depth++;
    if (value === ')') { from.delete(depth); aliases.delete(depth); queries.delete(depth--); }
    if (value === 'SELECT' || (index === start && operation === 'MERGE')) queries.add(depth);
    if (value === 'WITH') {
      const names = cteAliases(tokens, index + 1, parens);
      if (names.size) aliases.set(depth, names);
    }
    if (clauseEnds.has(value)) from.delete(depth);
    if (queries.has(depth) && (value === 'FROM' || value === 'JOIN' || (value === 'USING' && operation === 'MERGE'))) {
      const relation = index + 1;
      if (targets.has(relation)) continue;
      addRelation(relation, 'read', value === 'USING' ? 'MERGE' : 'SELECT');
      from.add(depth);
    }
    if (value === ',' && from.has(depth)) addRelation(index + 1, 'read', 'SELECT');
  }
  return effects;
}

function sqlLiteral(token) {
  if (!token) return null;
  const alternate = /^n?q'/i.exec(token.raw);
  if (alternate) {
    const delimiter = token.raw[alternate[0].length];
    const closing = (quoteEnds[delimiter] ?? delimiter) + "'";
    return delimiter && token.raw.endsWith(closing) ? token.raw.slice(alternate[0].length + 1, -closing.length) : null;
  }
  if (!/^n?'(?:''|[^'])*'$/i.test(token.raw)) return null;
  return token.raw.slice(token.raw.indexOf("'") + 1, -1).replaceAll("''", "'");
}

const executeClauses = new Set(['INTO', 'BULK', 'USING', 'RETURNING', 'RETURN']);
const openClauses = new Set(['USING']);

function dynamicSource(tokens, start, end) {
  if (tokens[start]?.value === '(') {
    const parens = parentheses(tokens);
    while (tokens[start]?.value === '(' && parens.get(start) === end - 1) { start++; end--; }
  }
  let text = '';
  for (let i = start; i < end; i++) {
    const part = sqlLiteral(tokens[i]);
    if (part === null || part.length + text.length > 65536) return null;
    text += part;
    if (i + 1 === end) return text;
    if (tokens[i + 1]?.value !== '|' || tokens[i + 2]?.value !== '|' || i + 3 >= end) return null;
    i += 2;
  }
  return null;
}

function dynamicEffects(tokens) {
  const first = tokens[0];
  const execute = first.value === 'EXECUTE' && tokens[1]?.value === 'IMMEDIATE';
  const cursorEnd = first.value === 'OPEN' ? qualifier(tokens, 1).next : -1;
  const open = tokens[cursorEnd]?.value === 'FOR';
  if (!execute && !open) return [];
  const start = execute ? 2 : cursorEnd + 1;
  if (open && ['SELECT', 'WITH'].includes(tokens[start]?.value)) return [];
  const verb = execute ? 'EXECUTE IMMEDIATE' : 'OPEN FOR';
  const end = findBoundary(tokens, start, execute ? executeClauses : openClauses);
  const source = dynamicSource(tokens, start, end);
  const unknown = (reason, textKnown) => [stepAt('dynamic-sql', first, `${verb} (${reason})`, { dynamic: true, textKnown })];
  if (source === null) return unknown('SQL resolved at runtime', false);
  const sql = tokenize(source);
  const operation = sql[0]?.value;
  if (!sqlKinds.has(operation) || sql.some((token, i) => token.value === ';' && i < sql.length - 1)) {
    return unknown('SQL effects unclassified', true);
  }
  const readsRows = operation === 'SELECT' || operation === 'WITH';
  if (execute && readsRows && !['INTO', 'BULK'].includes(tokens[end]?.value)) return unknown('SELECT requires INTO', true);
  if (open && !readsRows) return unknown('SQL text does not start with a query', true);
  const effects = sqlEffects(sql, 0, parentheses(sql));
  if (!effects.length) return unknown('SQL text has no identified relation', true);
  return effects.map(({ step }) => ({ ...step, id: `${step.id}:dynamic:${first.start}`, line: first.line, dynamic: true }));
}

function parentheses(tokens) {
  const opened = [];
  const closed = new Map();
  for (const [index, { value }] of tokens.entries()) {
    if (value === '(') opened.push(index);
    if (value === ')' && opened.length) closed.set(opened.pop(), index);
  }
  return closed;
}

function argumentCount(tokens, open, close, parens) {
  if (close === undefined) return undefined;
  if (open + 1 === close) return 0;
  let argumentsSeen = 0;
  let hasExpression = false;
  for (let i = open + 1; i < close; i++) {
    const value = tokens[i].value;
    if (value === ',' || value === '(' || value.startsWith('$')) {
      if (value === ',') {
        if (!hasExpression) return undefined;
        argumentsSeen++;
        hasExpression = false;
        continue;
      }
      if (value === '(') i = parens.get(i) ?? close;
      else if (value === '$IF' || compileStops.has(value)) return undefined;
    }
    hasExpression = true;
  }
  return hasExpression ? argumentsSeen + 1 : undefined;
}

function callEffects(tokens, localNames, packageName, type, parens, relations) {
  const effects = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token.name || relations.has(index) || ['.', '..', '%'].includes(tokens[index - 1]?.value)) continue;
    const { parts, next } = qualifier(tokens, index);
    const method = parts.at(-1);
    const packagePart = parts.at(-2);
    const parenthesized = tokens[next]?.value === '(';
    const qualified = parts.length > 1;
    const local = !qualified && (localNames.has(upper(method)) || upper(method) === 'SUPER');
    const oracleError = !qualified && upper(method) === 'RAISE_APPLICATION_ERROR';
    const ownerMacro = tokens[index - 1]?.value === '&';
    if (ownerMacro && parts.length < 3) continue;
    const bareStatement = type === 'body' && (index === 0 || (index === 1 && ownerMacro)) && next === tokens.length;
    if (parenthesized && tokens[next + 1]?.value === '+') continue; // SQL outer-join operator.
    if (!(qualified || local || oracleError) || !(parenthesized || bareStatement)) continue;
    const packageTarget = packagePart ?? (local ? packageName : null);
    const base = local && upper(method) === 'SUPER';
    const close = parenthesized ? parens.get(next) : undefined;
    const arity = parenthesized ? argumentCount(tokens, next, close, parens) : 0;
    const target = qualified ? parts.join('.') : [packageTarget, method].filter(Boolean).join('.');
    const ifsError = upper(packagePart ?? '') === 'ERROR_SYS' && errorMethods.has(upper(method));
    const isError = oracleError || ifsError;
    const step = stepAt(isError ? 'error' : 'call', token, target, {
      package: packageTarget, method, target,
      ...(arity !== undefined && { arity }),
      ...(parts.length > 2 && { schema: parts.slice(0, -2).join('.') }),
      ...(local && { local: true }), ...(base && { base: true }),
      ...(isError && { terminal: oracleError || unconditionalErrors.has(upper(method)) }),
    });
    const end = parenthesized ? tokens[close ?? next] : token;
    effects.push({ order: end.end, step });
  }
  return effects;
}

class TraceParser {
  constructor(source, packageName) {
    this.source = source;
    this.tokens = tokenize(source);
    this.packageName = packageName || packageOf(this.tokens);
    this.cursor = 0;
    this.depth = 0;
    this.routines = [];
    this.candidates = new Map();
    for (let index = 0; index < this.tokens.length; index++) {
      const candidate = routineCandidate(this.tokens, index);
      if (candidate) this.candidates.set(index, candidate);
    }
    this.localNames = new Set([...this.candidates.values()].map(({ name }) => upper(name)));
  }

  get token() { return this.tokens[this.cursor]; }

  get value() { return this.token?.value; }

  take(value) {
    if (this.value === value) return this.tokens[this.cursor++];
    return null;
  }

  until(...values) {
    const start = this.cursor;
    this.cursor = findBoundary(this.tokens, start, new Set(values));
    return this.tokens.slice(start, this.cursor);
  }

  text(tokens) { return textOf(this.source, tokens); }

  effects(tokens, context, type = 'expression') {
    const parens = parentheses(tokens);
    const relations = sqlEffects(tokens, sqlStart(tokens), parens);
    const effects = callEffects(tokens, this.localNames, context.package, type, parens, new Set(relations.map(({ index }) => index)));
    return [...effects, ...relations].sort((first, second) => first.order - second.order).map(({ step }) => {
      if (!step.base) return step;
      return { ...step, method: context.name, target: [context.package, context.name].filter(Boolean).join('.') };
    });
  }

  parse() {
    const cursors = new Map();
    while (this.token) {
      if (this.candidates.has(this.cursor)) this.routine(this.candidates.get(this.cursor), cursors);
      else if (this.value === 'CURSOR') this.rememberCursor(this.statementTokens(), cursors);
      else this.cursor++;
    }
    return this.routines.sort((first, second) => first.start - second.start);
  }

  routine(candidate, parentCursors) {
    const { start, name, parts, headerEnd } = candidate;
    const begin = this.cursor;
    const header = this.tokens[headerEnd];
    const signature = this.text(this.tokens.slice(qualifier(this.tokens, begin + 1).next, headerEnd));
    this.cursor = headerEnd + 1;
    if (header.value === ';') return;
    if (this.depth >= 128) { this.skipDeep(); return; }
    const pkg = parts.at(-2) ?? this.packageName;
    const context = { name, package: pkg, cursors: new Map(parentCursors) };
    this.depth++;
    const declarations = this.declarations(context);
    if (!this.take('BEGIN')) { this.depth--; return; }
    const steps = [...declarations, ...this.blockBody(context)];
    const end = this.finish('END', [';'], name);
    this.depth--;
    if (!end) return;
    this.routines.push({ start: start.start, steps, routine: {
      name, package: pkg, label: [pkg, name].filter(Boolean).join('.'), kind: start.value.toLowerCase(),
      line: start.line, endLine: end.lastLine, signature, ...annotationsBefore(this.source, start),
    } });
  }

  declarations(context) {
    const steps = [];
    while (this.token && !['BEGIN', 'END', 'EXCEPTION'].includes(this.value)) {
      const candidate = this.candidates.get(this.cursor);
      if (candidate) { this.routine(candidate, context.cursors); continue; }
      if (this.value === '@') { this.skipAnnotation(); continue; }
      if (this.take('$IF') || this.take('$ELSIF')) { this.until('$THEN'); this.take('$THEN'); continue; }
      if (this.take('$ELSE') || this.take('$END')) { this.take(';'); continue; }
      if (['LANGUAGE', 'EXTERNAL'].includes(this.value)) { this.statementTokens(); break; }
      const tokens = this.statementTokens();
      if (tokens[0]?.value === 'CURSOR') this.rememberCursor(tokens, context.cursors);
      else steps.push(...this.effects(tokens, context));
    }
    return steps;
  }

  rememberCursor(tokens, cursors) {
    const name = tokens[1]?.name;
    if (!name) return;
    const delimiter = findBoundary(tokens, 2, new Set(['IS']));
    if (delimiter < tokens.length) cursors.set(upper(name), tokens.slice(delimiter + 1));
  }

  cursorEffects(name, use, context) {
    const tokens = context.cursors.get(upper(name ?? ''));
    if (!tokens) return [];
    return this.effects(tokens, context).map((step) => ({ ...step, id: `${step.id}:${use.start}`, executionLine: use.line }));
  }

  statementTokens() {
    const start = this.cursor;
    const tokens = this.until(';', 'END', 'EXCEPTION', '$ELSE', '$ELSIF', '$END');
    this.take(';');
    if (start === this.cursor) this.cursor++;
    return tokens;
  }

  finish(word, suffixes, name) {
    const closing = this.take(word);
    if (!closing) return null;
    for (const suffix of suffixes) {
      if (suffix === ';' && name && this.token?.name && upper(this.token.name) === upper(name)) this.cursor++;
      this.take(suffix);
    }
    return this.tokens[this.cursor - 1] ?? closing;
  }

  sequence(stops, context) {
    const steps = [];
    while (this.token && !stops.has(this.value)) steps.push(...this.statement(context));
    return steps;
  }

  blockBody(context) {
    const steps = this.sequence(blockStops, context);
    const start = this.take('EXCEPTION');
    if (!start) return steps;
    const branches = [{ label: 'No exception', line: start.line, steps: [] }];
    while (this.value === 'WHEN') {
      const marker = this.take('WHEN');
      const names = this.text(this.until('THEN', 'END'));
      this.take('THEN');
      branches.push({ label: `WHEN ${names}`, line: marker.line, steps: this.sequence(handlers, context) });
    }
    steps.push(stepAt('branch', start, 'EXCEPTION', { construct: 'exception', branches }));
    return steps;
  }

  statement(context) {
    const start = this.token;
    if (start.value === '@') { this.skipAnnotation(); return []; }
    let label;
    if (this.take('<<')) {
      label = this.text(this.until('>>'));
      this.take('>>');
      if (!this.token) return [];
    }
    if (this.depth >= 128) { this.skipDeep(); return []; }
    this.depth++;
    let steps;
    switch (this.value) {
      case 'IF': steps = this.conditional(context, false); break;
      case '$IF': steps = this.conditional(context, true); break;
      case 'CASE': steps = this.choose(context); break;
      case 'LOOP': case 'WHILE': case 'FOR': steps = this.loop(context, label); break;
      case 'BEGIN': case 'DECLARE': steps = this.nestedBlock(context, label); break;
      default: steps = this.simple(context);
    }
    this.depth--;
    if (this.token === start) this.cursor++;
    return steps;
  }

  skipAnnotation() {
    const line = this.token.line;
    while (this.token?.line === line && !this.candidates.has(this.cursor)) this.cursor++;
  }

  skipDeep() {
    this.incomplete = true;
    this.cursor++;
  }

  conditional(context, compile) {
    const start = this.token;
    const [otherwise, elseif, close, then] = compile ? ['$ELSE', '$ELSIF', '$END', '$THEN'] : ['ELSE', 'ELSIF', 'END', 'THEN'];
    const stops = compile ? compileStops : branchStops;
    this.cursor++;
    const condition = this.until(then, close);
    const initialText = this.text(condition);
    this.take(then);
    const branches = [{ label: `${start.value} ${initialText}`, line: start.line, steps: this.sequence(stops, context) }];
    while (this.value === elseif) {
      const marker = this.take(elseif);
      const alternative = this.until(then, close);
      this.take(then);
      const conditionSteps = compile ? [] : this.effects(alternative, context);
      branches.push({ label: `${elseif} ${this.text(alternative)}`, line: marker.line,
        ...(conditionSteps.length && { conditionSteps }), steps: this.sequence(stops, context) });
    }
    const ended = this.take(otherwise);
    if (ended) branches.push({ label: otherwise, line: ended.line, steps: this.sequence(compile ? new Set(['$END']) : endOnly, context) });
    const closeToken = this.token;
    this.finish(close, compile ? [';'] : ['IF', ';']);
    if (compile && branches.length === 1 && /^Component_[\w$#]+_SYS\s*\.\s*INSTALLED$/i.test(initialText)) return branches[0].steps;
    if (!ended) branches.push({ label: 'No ELSE', line: closeToken?.line ?? start.line, steps: [] });
    const branch = stepAt('branch', start, `${start.value} ${initialText}`, { construct: compile ? 'compile' : 'if', branches });
    return compile ? [branch] : [...this.effects(condition, context), branch];
  }

  choose(context) {
    const start = this.take('CASE');
    const subject = this.until('WHEN', 'END');
    const branches = [];
    while (this.value === 'WHEN') {
      const marker = this.take('WHEN');
      const condition = this.until('THEN', 'ELSE', 'END');
      this.take('THEN');
      const conditionSteps = this.effects(condition, context);
      branches.push({ label: `WHEN ${this.text(condition)}`, line: marker.line,
        ...(conditionSteps.length && { conditionSteps }), steps: this.sequence(caseStops, context) });
    }
    const otherwise = this.take('ELSE');
    if (otherwise) branches.push({ label: 'ELSE', line: otherwise.line, steps: this.sequence(endOnly, context) });
    else if (this.token) branches.push({ label: 'No matching WHEN', line: this.token.line,
      steps: [stepAt('error', this.token, 'CASE_NOT_FOUND', { expression: 'CASE_NOT_FOUND', terminal: true })] });
    this.finish('END', ['CASE', ';']);
    const label = ['CASE', this.text(subject)].filter(Boolean).join(' ');
    return [...this.effects(subject, context), stepAt('branch', start, label, { construct: 'case', branches })];
  }

  loop(context, loopLabel) {
    const start = this.token;
    const construct = start.value.toLowerCase();
    if (construct !== 'loop') this.cursor++;
    const header = this.until('LOOP', 'END');
    this.take('LOOP');
    const index = construct === 'for' ? header.findIndex(({ value }) => value === 'IN') : -1;
    const cursorName = index >= 0 ? header[index + 1]?.name : null;
    const headerEffects = this.effects(header, context);
    const steps = [...headerEffects, ...this.cursorEffects(cursorName, start, context), ...this.sequence(endOnly, context)];
    this.finish('END', ['LOOP', ';'], loopLabel);
    const label = construct === 'loop' ? 'LOOP' : `${start.value} ${this.text(header)} LOOP`;
    return [stepAt('loop', start, label, { construct, steps, ...(loopLabel && { loopLabel }) })];
  }

  nestedBlock(context, blockLabel) {
    const start = this.token;
    const nested = { ...context, cursors: new Map(context.cursors) };
    const declarations = this.take('DECLARE') ? this.declarations(nested) : [];
    this.take('BEGIN');
    const steps = [...declarations, ...this.blockBody(nested)];
    this.finish('END', [';'], blockLabel);
    return steps.length ? [stepAt('block', start, blockLabel ?? start.value, { steps })] : [];
  }

  simple(context) {
    const tokens = this.statementTokens();
    const start = tokens[0];
    if (!start) return [];
    const steps = this.effects(tokens, context, 'body');
    if (start.value === 'EXECUTE' || start.value === 'OPEN') steps.push(...dynamicEffects(tokens));
    if (start.value === 'OPEN') steps.push(...this.cursorEffects(tokens[1]?.name, start, context));
    if (['RETURN', 'RAISE', 'EXIT', 'CONTINUE'].includes(start.value)) {
      const label = this.text(tokens);
      const kind = start.value === 'RAISE' ? 'error' : start.value.toLowerCase();
      const when = tokens.findIndex(({ value }) => value === 'WHEN');
      const conditionalLoop = ['exit', 'continue'].includes(kind) && when >= 1;
      const expression = this.text(tokens.slice(1, conditionalLoop ? when : undefined));
      const condition = conditionalLoop ? this.text(tokens.slice(when + 1)) : undefined;
      steps.push(stepAt(kind, start, label, { ...(expression && { expression }), ...(condition && { condition }), terminal: !conditionalLoop }));
    }
    return steps;
  }
}

function limitSteps(steps, budget) {
  const result = [];
  for (const step of steps) {
    if (budget.remaining <= 0) { budget.truncated = true; break; }
    budget.remaining--;
    if (step.steps) result.push({ ...step, steps: limitSteps(step.steps, budget) });
    else if (step.branches) result.push({ ...step, branches: step.branches.map((branch) => ({ ...branch,
      ...(branch.conditionSteps && { conditionSteps: limitSteps(branch.conditionSteps, budget) }),
      steps: limitSteps(branch.steps, budget),
    })) });
    else result.push(step);
  }
  return result;
}

export function listTraceRoutines(source, { packageName } = {}) {
  if (typeof source !== 'string' || !source.trim()) return [];
  return new TraceParser(source, packageName).parse().map(({ routine }) => routine);
}

export function traceRoutine(source, line, { packageName, methodName, maxSteps = 1500 } = {}) {
  if (typeof source !== 'string' || !source.trim()) return null;
  const parser = new TraceParser(source, packageName);
  let routines = parser.parse();
  if (typeof methodName === 'string' && methodName.trim()) {
    const wanted = upper(methodName.trim());
    routines = routines.filter(({ routine }) => [upper(routine.name), upper(routine.label)].includes(wanted));
  }
  const position = Number(line);
  if (Number.isInteger(position) && position > 0) {
    routines = routines.filter(({ routine }) => (routine.startLine ?? routine.line) <= position && routine.endLine >= position);
    routines.sort((first, second) => second.start - first.start);
  } else if (routines.length !== 1) return null;
  const match = routines[0];
  if (!match) return null;
  const budget = { remaining: Number.isFinite(maxSteps) ? Math.max(0, Math.trunc(maxSteps)) : 1500,
    truncated: Boolean(parser.incomplete) };
  return { routine: match.routine, steps: limitSteps(match.steps, budget), truncated: budget.truncated };
}

/** Flattens one scenario in execution order while retaining the source's nested structure as depth. */
export function projectTrace(steps, selections = {}) {
  const rows = [];
  const project = (sequence, depth, initialSignal, hidden, inLoop) => {
    let signal = initialSignal;
    for (const step of sequence) {
      let branchIndex;
      if (step.branches) {
        const requested = Object.hasOwn(selections, step.id) ? selections[step.id] : 0;
        branchIndex = Number.isInteger(requested) && requested >= 0 && requested < step.branches.length ? requested : 0;
      }
      // An exception handler can resume control following a raise in the surrounding block.
      const exception = step.construct === 'exception';
      const reachable = !hidden && (!signal || (exception && signal.kind === 'error'));
      rows.push({ ...step, depth, reachable, inLoop, ...(branchIndex !== undefined && { branchIndex }) });
      if (step.branches) {
        const selected = step.branches[branchIndex];
        if (!selected) continue;
        const predicates = step.branches.slice(0, branchIndex + 1).flatMap((branch) => branch.conditionSteps ?? []);
        const childSignal = project([...predicates, ...selected.steps], depth + 1, null, !reachable, inLoop);
        if (reachable && (!exception || branchIndex > 0)) signal = childSignal;
      } else if (step.steps) {
        const loop = step.kind === 'loop';
        const childSignal = project(step.steps, depth + 1, null, !reachable, loop || inLoop);
        if (!reachable || !childSignal) continue;
        const exitsLoop = ['exit', 'continue'].includes(childSignal.kind);
        const addressesLoop = !childSignal.expression || upper(childSignal.expression) === upper(step.loopLabel ?? '');
        if (!loop || (exitsLoop && !addressesLoop) || (!exitsLoop && step.construct === 'loop')) signal = childSignal;
      } else if (reachable && step.terminal) signal = step;
    }
    return signal;
  };
  project(steps, 0, null, false, false);
  return rows;
}
