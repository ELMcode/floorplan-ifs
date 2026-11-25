const declaration = /^[ \t]*-+[ \t]+(CLIENT|PROJECTION)[ \t]+FRAGMENTS[ \t]+-+/gim;

function intersection(left, right) {
  return new Set([...left].filter(value => right.has(value)));
}

function requiredComponents(expr) {
  const terms = expr.match(/[A-Za-z_][\w$#]*(?:\s*\.\s*(?:"[\w$#]+"|[\w$#]+))?|[()]|\S/g) ?? [];
  let position = 0, depth = 0;
  const sequence = () => {
    let result = conjunction();
    while (terms[position]?.toUpperCase() === 'OR') { position++; result = intersection(result, conjunction()); }
    return result;
  };
  const conjunction = () => {
    let result = term();
    while (terms[position]?.toUpperCase() === 'AND') { position++; result = new Set([...result, ...term()]); }
    return result;
  };
  const term = () => {
    if (++depth > 64) { position = terms.length; depth--; return new Set(); }
    const word = terms[position++]?.replace(/\s/g, '').toUpperCase();
    let result = new Set();
    if (word === 'NOT') term();
    else if (word === '(') {
      result = sequence();
      if (terms[position++] !== ')') result = new Set();
    } else {
      const match = /^COMPONENT_(\w+)_SYS\.INSTALLED$|^INSTALLED_COMPONENT_SYS\."?(\w+)"?$/.exec(word ?? '');
      if (match) result.add(match[1] ?? match[2]);
      // Unknown comparison or function call. Skip it as one conservative atomic predicate.
      if (position < terms.length && !/^(AND|OR|\))$/i.test(terms[position])) {
        result.clear();
        let parentheses = 0;
        while (position < terms.length) {
          const next = terms[position];
          if (!parentheses && /^(AND|OR|\))$/i.test(next)) break;
          if (next === '(') parentheses++;
          if (next === ')') parentheses--;
          position++;
        }
      }
    }
    depth--;
    return result;
  };
  return sequence();
}

export function compilerGuards(code, original = code) {
  const segments = [];
  const stack = [];
  for (const directive of code.matchAll(/\$(IF|ELSIF|ELSE|END)(?![A-Za-z_])/gi)) {
    const kind = directive[1].toUpperCase();
    let end = directive.index + directive[0].length;
    let current = new Set();
    if (kind === 'IF' || kind === 'ELSIF') {
      const condition = /^([^$]{0,4096})\$THEN\b/i.exec(code.slice(end, end + 4110));
      if (!condition) continue;
      current = requiredComponents(original.slice(end, end + condition[1].length));
      end += condition[0].length;
    }
    if (kind === 'IF') stack.push(current);
    else if (kind === 'END') {
      if (!stack.length) continue;
      stack.pop();
    } else if (stack.length) stack[stack.length - 1] = current;
    const guards = [...new Set(stack.flatMap(values => [...values]))].sort();
    segments.push({ offset: end, guards });
  }
  return offset => {
    let start = 0, end = segments.length;
    while (start < end) {
      const mid = (start + end) >>> 1;
      if (segments[mid].offset <= offset) start = mid + 1;
      else end = mid;
    }
    return segments[start - 1]?.guards ?? [];
  };
}

export function marbleScopes(code, raw, members) {
  const headings = [...raw.matchAll(declaration)].map(m => [m.index, m[1].toLowerCase()]);
  const stack = [];
  let next = 0, heading = 0, section;
  const capture = offset => {
    while (next < members.length && members[next].offset < offset) {
      const member = members[next++];
      while (heading < headings.length && headings[heading][0] < member.offset) section = headings[heading++][1];
      const owner = stack.at(-1);
      member.depth = stack.length;
      if (owner) {
        member.parent = owner;
        member.scope = owner.kind + ':' + owner.name;
      }
      if (section) member.section = section;
    }
  };
  for (const match of code.matchAll(/[{}]/g)) {
    capture(match.index);
    if (match[0] === '{') {
      const previous = members[next - 1];
      const owner = previous?.end <= match.index && !code.slice(previous.end, match.index).trim() ? previous : undefined;
      stack.push(owner ?? stack.at(-1));
      if (owner) owner.blockEnd = code.length;
    } else {
      const member = stack.pop();
      if (member && !stack.includes(member)) member.blockEnd = match.index + 1;
    }
  }
  capture(code.length + 1);
}

export function attributeOrigins(members, references, locate) {
  const ordered = members.slice().sort((a, b) => a.offset - b.offset);
  const intervals = ordered.filter(m => m.blockEnd > m.offset);
  const stack = [];
  let next = 0, near = 0;
  for (const item of references.sort((a, b) => a.offset - b.offset)) {
    while (next < intervals.length && intervals[next].offset <= item.offset) stack.push(intervals[next++]);
    while (stack.length && stack.at(-1).blockEnd <= item.offset) stack.pop();
    while (near + 1 < ordered.length && ordered[near + 1].offset <= item.offset) near++;
    const sameLine = ordered[near] && ordered[near].offset <= item.offset &&
      locate(ordered[near].offset) === locate(item.offset) ? ordered[near] : null;
    item.origin = sameLine ?? stack.at(-1);
  }
}
