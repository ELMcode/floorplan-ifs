'use strict';

function beginSourceView(title, loading) {
  const serial = ++state.sourceRequest;
  const dialog = $('source'), list = $('source-lines'), tools = $('source-tools');
  $('source-title').textContent = title;
  $('source-path').textContent = '';
  $('editor').hidden = true;
  tools.hidden = true;
  tools.replaceChildren();
  list.replaceChildren(el('p', loading, 'empty'));
  if (!dialog.open) dialog.showModal();
  list.scrollTop = 0;
  list.scrollLeft = 0;
  return { list, tools, current: () => serial === state.sourceRequest && dialog.open };
}

function sourceExcerptRows(data) {
  return data.lines.map((value, offset) => {
    const number = data.start + offset;
    const active = number === data.line;
    const row = el('div', undefined, 'source-line' + (active ? ' active' : ''));
    if (active) row.setAttribute('aria-current', 'location');
    row.append(el('span', number), el('code', value));
    return row;
  });
}

function findingEvidencePair(issue, fileId) {
  const validId = id => Number.isSafeInteger(id) && id >= 0;
  const validLine = line => Number.isSafeInteger(line) && line > 0;
  if (!validId(fileId) || !validLine(issue.line)) return null;
  // A source excerpt already includes up to twelve surrounding lines.
  const distinct = (issue.evidence ?? []).filter(evidence => {
    const id = evidence.id ?? fileId;
    return validId(id) && validLine(evidence.line) &&
      (id !== fileId || Math.abs(evidence.line - issue.line) > 12);
  });
  const related = distinct.find(evidence => evidence.added) ??
    distinct.find(evidence => (evidence.id ?? fileId) !== fileId) ?? distinct[0];
  return related ? [{ id: fileId, line: issue.line, label: 'Finding' },
    { id: related.id ?? fileId, line: related.line, label: related.added ? 'Added Cust column' : 'Related evidence' }] : null;
}

async function showEvidenceComparison(anchors, release) {
  const { list, tools, current } = beginSourceView('Finding evidence comparison', 'Loading evidence…');
  const results = await Promise.allSettled(anchors.map(({ id, line }) => request(url('/api/source', { id, line }, release))));
  if (!current()) return;
  const columns = el('div', undefined, 'evidence-columns');
  results.forEach((result, index) => {
    const section = el('section', undefined, 'evidence-excerpt');
    const heading = el('h3', anchors[index].label);
    heading.id = 'source-evidence-' + index;
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading);
    if (result.status === 'fulfilled') {
      const data = result.value;
      const path = el('p', data.path + ' · L' + data.line, 'evidence-path');
      if (data.editor?.startsWith('vscode://file/')) {
        const editor = anchor('Open in VS Code', data.editor, 'link');
        editor.setAttribute('aria-label', 'Open ' + anchors[index].label.toLowerCase() + ' in VS Code');
        path.append(' · ', editor);
      }
      section.append(path, ...sourceExcerptRows(data));
    } else section.append(el('p', result.reason.message, 'empty'));
    columns.append(section);
  });
  tools.append(copyContextButton({ label: 'Finding evidence comparison', selections: anchors.map(({ id, line, label }) => ({
    id, line, release, label
  })) }));
  tools.hidden = false;
  list.replaceChildren(columns);
}

function pairedDiffRows(rows) {
  const result = [];
  let removed = [], added = [];
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, added.length); index++) {
      result.push({ before: removed[index], after: added[index] });
    }
    removed = [];
    added = [];
  };
  for (const { kind, before, after, text } of rows) {
    if (kind === 'remove') removed.push({ line: before, text, kind });
    else if (kind === 'add') added.push({ line: after, text, kind });
    else {
      flush();
      result.push({ before: { line: before, text, kind }, after: { line: after, text, kind } });
    }
  }
  flush();
  return result;
}

function splitDiffTable(rows) {
  const table = el('table', undefined, 'split-diff');
  table.setAttribute('aria-label', 'Source diff');
  const header = el('thead'), heading = el('tr'), body = el('tbody');
  for (const title of ['Before', 'After']) {
    const column = el('th', title);
    column.scope = 'col';
    heading.append(column);
  }
  header.append(heading);
  for (const { before, after } of pairedDiffRows(rows)) {
    const row = el('tr');
    for (const side of [before, after]) {
      const cell = el('td', undefined, side ? 'diff-' + side.kind : 'diff-gap');
      if (side) {
        const content = el('div', undefined, 'split-diff-line');
        const mark = el('span', side.kind === 'add' ? '+' : side.kind === 'remove' ? '−' : ' ');
        mark.setAttribute('aria-hidden', 'true');
        const action = side.kind === 'add' ? 'Added' : side.kind === 'remove' ? 'Removed' : 'Unchanged';
        content.append(el('span', action + ' line ', 'sr-only'), el('span', side.line), mark, el('code', side.text));
        cell.append(content);
      }
      row.append(cell);
    }
    body.append(row);
  }
  table.append(header, body);
  return table;
}

function unifiedDiffRows(rows) {
  return rows.map(item => {
    const row = el('div', undefined, 'source-line diff-' + item.kind);
    row.append(el('span', item.before ?? ' '), el('span', item.after ?? ' '),
      el('span', item.kind === 'add' ? '+' : item.kind === 'remove' ? '−' : ' '), el('code', item.text));
    return row;
  });
}

async function showDiff(item) {
  const { list, tools, current } = beginSourceView('Source comparison', 'Loading comparison…');
  try {
    const data = await request(url('/api/diff', { before: item.before, after: item.after,
      beforeLine: item.beforeLine, afterLine: item.afterLine }));
    if (!current()) return;
    $('source-path').textContent = (data.before ?? 'Added') + ' → ' + (data.after ?? 'Removed');
    const selections = [
      item.before == null ? null : { release: 0, id: item.before, line: item.beforeLine, label: 'Before' },
      item.after == null ? null : { release: 1, id: item.after, line: item.afterLine, label: 'After' }
    ].filter(Boolean);
    tools.append(copyContextButton({ label: 'Source comparison', selections }));
    tools.hidden = false;
    if (!data.changed) { list.replaceChildren(el('p', 'The displayed text is identical.', 'empty')); return; }
    const { label, input } = choose('Layout', [['unified', 'Unified'], ['split', 'Side by side']], 'unified');
    const render = () => {
      const rows = input.value === 'split' ? [splitDiffTable(data.rows)] : unifiedDiffRows(data.rows);
      if (data.clipped) rows.unshift(el('p', 'Showing a bounded window around the first change or selected declaration.', 'empty'));
      list.replaceChildren(...rows);
    };
    input.addEventListener('change', () => { render(); list.scrollTop = 0; list.scrollLeft = 0; });
    tools.prepend(label);
    render();
    list.querySelector('.diff-add, .diff-remove')?.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (current()) list.replaceChildren(el('p', error.message, 'empty'));
  }
}
