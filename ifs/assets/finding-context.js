'use strict';

function focusedGraph(title, links, independent, drawNode, pivot) {
  const section = el('section', undefined, 'focused-graph');
  section.setAttribute('aria-label', title);
  section.append(el('h3', title));
  if (pivot) section.append(pivot);
  if (links.length) {
    const list = el('ol', undefined, 'focused-links');
    for (const { from, to, label, evidence, inferred } of links) {
      const row = el('li', undefined, 'focused-link');
      if (inferred) row.classList.add('inferred');
      const connector = el('div', undefined, 'focused-connector');
      const arrow = el('span', '→', 'focused-arrow');
      arrow.setAttribute('aria-hidden', 'true');
      connector.append(arrow, el('span', label));
      if (evidence) connector.append(evidence);
      row.append(drawNode(from), connector, drawNode(to));
      list.append(row);
    }
    section.append(list);
  }
  if (independent.length) {
    section.append(el('h4', 'Independent source locations'));
    const list = el('ul', undefined, 'focused-independent');
    for (const node of independent) {
      const item = el('li');
      item.append(drawNode(node));
      list.append(item);
    }
    section.append(list);
  }
  return section;
}

function findingEntry(caption, kind, finding, release, id) {
  if (!Number.isSafeInteger(finding) || finding < 0) return el('span', caption);
  const view = { diagnostic: 'issues', upgrade: 'changes', forecast: 'replay' }[kind];
  const href = url('/', { view, id, finding, findingType: kind === 'diagnostic' ? undefined : kind }, release);
  const link = anchor(caption, href, 'link');
  link.addEventListener('click', event => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    openFinding(kind, finding, release, id);
  });
  return link;
}

function openFinding(findingType, finding, release, id) {
  const frame = beginInspection({ kind: 'finding', findingType, finding, release, id });
  return loadFindingContext(frame, true);
}

function findingMapUrl(id, findingType, finding, fileRelease, reviewRelease = fileRelease) {
  return url('/map', { id, depth: 1, direction: 'both', findingType, finding, reviewRelease }, fileRelease) +
    '#s=' + encodeURIComponent('n:artifact-' + id);
}

function findingNode(file) {
  const card = el('div', undefined, 'focused-node');
  const name = button(file.path.split('/').at(-1), () => selectArtifact(file.id, file.release), 'link');
  name.title = file.path;
  card.append(name, el('small', state.info.releases[file.release].label + ' · ' + file.layer));
  return card;
}

function findingGraph(data, files) {
  const connected = new Set();
  const links = data.relationships.map(link => {
    connected.add(link.from);
    connected.add(link.to);
    const title = (link.inferred ? 'Inferred ' : 'Indexed ') + link.kind.replaceAll('-', ' ');
    const origin = link.source;
    return { from: files.get(link.from), to: files.get(link.to), label: title, inferred: link.inferred,
      evidence: button('L' + origin.line, () => showSource(origin.id, origin.line, origin.release), 'link') };
  });
  const primary = files.get(data.primary.artifact);
  const pivot = el('div', undefined, 'focused-pivot');
  pivot.append(el('p', data.primary.label + ' · L' + data.primary.line), findingNode(primary));
  const section = focusedGraph('Graph context', links,
    data.artifacts.filter(file => file.key !== primary.key && !connected.has(file.key)), findingNode, pivot);
  if (data.truncated) section.append(el('p', 'Showing a bounded selection of the finding’s sources and relationships.', 'inspection-empty'));
  return section;
}

function anchoredExcerpt(primary, current) {
  const panel = el('div', undefined, 'finding-excerpt');
  panel.setAttribute('aria-busy', 'true');
  const status = el('p', 'Loading anchored source…', 'inspection-empty');
  status.setAttribute('role', 'status');
  panel.append(status);
  request(url('/api/source', { id: primary.id, line: primary.line }, primary.release)).then(data => {
    if (!current()) return;
    if (data.line !== primary.line) throw new Error('The indexed line is unavailable in the source excerpt.');
    const first = Math.max(data.start, primary.line - 2);
    const lines = data.lines.slice(first - data.start, primary.line + 3 - data.start);
    const excerpt = el('div', undefined, 'finding-excerpt-lines');
    excerpt.setAttribute('aria-label', 'Source around line ' + primary.line);
    for (const [offset, text] of lines.entries()) {
      const number = first + offset;
      const line = el('div', undefined, 'finding-excerpt-line');
      if (number === primary.line) {
        line.classList.add('active');
        line.setAttribute('aria-current', 'true');
      }
      line.append(el('span', number), el('code', text));
      excerpt.append(line);
    }
    panel.replaceChildren(excerpt);
  }).catch(error => {
    if (!current()) return;
    const problem = el('p', error.message, 'inspection-empty');
    problem.setAttribute('role', 'alert');
    panel.replaceChildren(problem);
  }).finally(() => { if (current()) panel.removeAttribute('aria-busy'); });
  return panel;
}

function findingSources(data, files, current) {
  const section = el('section', undefined, 'finding-sources');
  section.setAttribute('aria-label', 'Source evidence');
  section.append(el('h3', 'Source evidence'), anchoredExcerpt(data.primary, current));
  const list = el('ul', undefined, 'finding-source-list');
  for (const source of data.sources) {
    const file = files.get(source.artifact);
    const row = el('li');
    const link = button(source.label + ' · L' + source.line, () => showSource(source.id, source.line, source.release), 'link');
    link.setAttribute('aria-label', source.label + ' in ' + file.path + ' line ' + source.line);
    row.append(link, el('small', state.info.releases[source.release].label + ' · ' + file.layer + ' · ' + file.path));
    if (source.detail) row.append(el('small', source.detail));
    list.append(row);
  }
  const actions = el('div', undefined, 'row-actions');
  for (const change of data.diffs) actions.append(button(change.label, () => showDiff(change)));
  if (data.kind === 'diagnostic') {
    const pair = findingEvidencePair({ ...data.finding, evidence: data.sources.map(source => ({
      id: source.id, line: source.line, added: source.label === 'Added Cust declaration',
    })) }, data.primary.id);
    if (pair) actions.append(button('Compare evidence', () => showEvidenceComparison(pair, data.primary.release)));
  }
  if (actions.childElementCount) section.append(actions);
  section.append(list);
  return section;
}

async function loadFindingContext(frame, focusHeading = false) {
  const root = $('detail');
  const current = ++state.detailRequest;
  root.setAttribute('aria-busy', 'true');
  try {
    const data = await request(url('/api/finding-context', { id: frame.id, finding: frame.finding, kind: frame.findingType }, frame.release));
    if (state.focus !== frame || state.detailRequest !== current) return;
    const files = new Map(data.artifacts.map(file => [file.key, file]));
    const file = files.get(data.primary.artifact);
    const item = data.finding;
    const label = labels[item.code] ?? item.code;
    const heading = inspectorHeading(label, file, file.release, item.severity);
    const name = heading.querySelector('h2');
    name.tabIndex = -1;
    heading.append(el('p', item.name, 'finding-subject'));
    if (item.reason) heading.append(el('p', item.reason));
    if (item.observed) heading.append(el('p', item.observed, 'finding-observed'));
    const actions = el('div', undefined, 'controls');
    const map = findingMapUrl(file.id, frame.findingType, frame.finding, file.release, frame.release);
    const locations = [data.primary, ...data.sources];
    const selections = [...new Map(locations.map(source => [JSON.stringify([source.release, source.id, source.line]), {
      release: source.release, id: source.id, line: source.line, label: source.label
    }])).values()];
    actions.append(button('Inspect artifact', () => selectArtifact(file.id, file.release)),
      anchor('Open impact graph', map, 'btn soft'),
      copyContextButton({ label: label + ' · ' + item.name, selections }));
    if (data.kind === 'diagnostic') {
      const toggle = button(item.dismissed ? 'Restore finding' : 'Dismiss finding', async () => {
        toggle.disabled = true;
        try {
          await saveReview(file.id, file.release, item.dismissed ? null : '', { code: item.code, name: item.name, line: item.line });
          if (state.focus === frame) loadFindingContext(frame, true);
          if (state.view === 'issues') renderResults();
        } catch (error) {
          toggle.disabled = false;
          actions.append(el('p', error.message, 'error'));
        }
      }, 'link');
      actions.append(toggle);
    }
    const grid = el('div', undefined, 'finding-context-grid');
    grid.append(findingSources(data, files, () => state.focus === frame && state.detailRequest === current), findingGraph(data, files));
    const guide = findingReviewBlock(item, file, false);
    root.replaceChildren(inspectorNavigation(), heading, actions, grid, ...(guide ? [guide] : []));
    if (focusHeading) name.focus({ preventScroll: true });
  } catch (error) {
    if (state.focus === frame && state.detailRequest === current) root.replaceChildren(inspectorNavigation(), el('p', error.message, 'empty'));
  } finally {
    if (state.detailRequest === current) root.removeAttribute('aria-busy');
  }
}
