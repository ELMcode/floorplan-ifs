// Bound the quadratic alignment to a review window around the first change or the supplied evidence.
const WINDOW = 150;
const CONTEXT = 10;

function lines(text) {
  return text === '' ? [] : text.split(/\r?\n/);
}

export function sourceDiff(oldText, newText, beforeLine, afterLine) {
  const before = lines(oldText), after = lines(newText);
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  if (prefix === before.length && prefix === after.length) return { changed: false, rows: [], clipped: false };

  const window = (all, line) => {
    const anchor = line ? Math.max(0, line - 1) : prefix;
    const start = Math.min(Math.max(0, anchor - CONTEXT), Math.max(0, all.length - CONTEXT));
    return { start, values: all.slice(start, start + WINDOW) };
  };
  const old = window(before, beforeLine), next = window(after, afterLine);
  const m = old.values.length, n = next.values.length;
  const matrix = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) {
    matrix[i][j] = old.values[i] === next.values[j] ? 1 + matrix[i + 1][j + 1] : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
  }

  const rows = [];
  const display = text => text.length > 1600 ? text.slice(0, 1600) + '…' : text;
  for (let i = 0, j = 0; i < m || j < n;) {
    if (i < m && j < n && old.values[i] === next.values[j]) {
      rows.push({ kind: 'same', before: old.start + i + 1, after: next.start + j + 1, text: display(old.values[i]) });
      i++;
      j++;
    } else if (j === n || (i < m && matrix[i + 1][j] >= matrix[i][j + 1])) {
      rows.push({ kind: 'remove', before: old.start + i + 1, text: display(old.values[i++]) });
    } else rows.push({ kind: 'add', after: next.start + j + 1, text: display(next.values[j++]) });
  }
  return { changed: true, rows,
    clipped: old.start > 0 || next.start > 0 || old.start + m < before.length || next.start + n < after.length };
}
