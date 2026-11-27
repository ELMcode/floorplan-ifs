'use strict';

const historyCount = (value, noun) => fmt(value) + ' ' + noun + (value === 1 ? '' : 's');
const historyNames = values => [...values].sort((a, b) => a.localeCompare(b)).join(', ') || '—';

function historyTable(label, plural, columns, cells) {
  const element = el('div', undefined, 'history-directory');
  const lookup = el('label', label), search = el('input');
  search.type = 'search'; lookup.append(search);
  const listing = el('div'), paging = el('div', undefined, 'row-actions history-paging'), range = el('span');
  let rows = [], offset = 0;
  const limit = 25;
  const previous = button('Previous ' + plural, () => { offset -= limit; render(); });
  const next = button('Next ' + plural, () => { offset += limit; render(); });
  paging.append(previous, range, next);
  element.append(lookup, listing, paging);
  function render() {
    const needle = search.value.trim().toLowerCase();
    const matching = rows.filter(row => row.name.toLowerCase().includes(needle));
    const lastOffset = Math.max(0, Math.floor((matching.length - 1) / limit) * limit);
    offset = Math.min(offset, lastOffset);
    lookup.hidden = !rows.length;
    paging.hidden = matching.length <= limit;
    previous.disabled = offset === 0; next.disabled = offset + limit >= matching.length;
    range.textContent = fmt(offset + 1) + '–' + fmt(Math.min(offset + limit, matching.length)) + ' of ' + fmt(matching.length);
    if (!matching.length) {
      listing.textContent = needle ? 'No matching ' + plural + '.' : '';
      return;
    }
    const focused = listing.contains(document.activeElement) ? document.activeElement.closest('tr')?.dataset.historyName : undefined;
    const visible = matching.slice(offset, offset + limit);
    const table = fillTable(columns, visible.map(cells));
    const displayed = table.querySelectorAll('tbody tr');
    for (const [index, row] of visible.entries()) displayed[index].dataset.historyName = row.name;
    listing.replaceChildren(table);
    if (focused) (displayed[visible.findIndex(row => row.name === focused)]?.querySelector('button') ?? search).focus({ preventScroll: true });
  }
  search.addEventListener('input', () => { offset = 0; render(); });
  render();
  return { element, update(entries) {
    rows = [...entries].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    render();
  } };
}

function openChangeHistory(file, release = state.release, tab = 'Git commits', ticket) {
  if (state.release < 0) return;
  state.historyArtifact = { file, release, generation: state.generation, tab, ticket };
  setView('contributors');
}

function renderChangeHistory() {
  const generation = state.generation;
  const selection = state.historyArtifact?.generation === generation ? state.historyArtifact : null;
  const file = selection?.file, release = selection?.release ?? state.release;
  const main = el('div', undefined, 'trace change-history');
  state.contributorController?.abort();
  const controller = new AbortController();
  state.contributorController = controller;
  async function get(endpoint, fields = {}, signal = controller.signal) {
    const address = url(endpoint, { ...fields, generation }, release);
    for (let attempt = 0; ; attempt++) {
      try { return await request(address, { signal }); }
      catch (error) {
        if (error.status !== 429 || attempt >= 7) throw error;
        signal.throwIfAborted();
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, Math.min(2000, 150 * 2 ** attempt));
          function stop() { clearTimeout(timer); reject(signal.reason); }
          signal.addEventListener('abort', stop, { once: true });
        });
      }
    }
  }
  const active = () => !controller.signal.aborted && main.isConnected && state.generation === generation;
  const label = state.info.releases[release].label;
  const remembered = state.contributorScope;
  const saved = remembered?.release === release && remembered.generation === generation ? remembered :
    { layer: state.info.releases[release].layers.includes('Cust') ? 'Cust' : 'Core', component: '' };
  const filters = file ? { layer: file.layer === 'Cust' && saved.layer === 'all' ? 'all' : file.layer } :
    { layer: saved.layer, component: saved.component };
  const frame = file ? selection : (state.contributorTabs ??= { tab: 'Tickets' });
  if (selection?.ticket) frame.tab = 'Find a comment';
  if (state.changeDirectory?.generation !== generation) state.changeDirectory = { generation, scopes: new Map() };
  const scopeKey = JSON.stringify([release, saved.layer, saved.component]);
  const scopes = state.changeDirectory.scopes;
  const directory = file ? null : scopes.get(scopeKey) ?? { authors: new Map(), tickets: new Map(), cursor: {}, pages: 0,
    unavailable: 0, oversized: 0, comparisonUnavailable: 0, unattributed: 0, withoutTicket: 0, paused: false };
  if (directory) {
    scopes.delete(scopeKey);
    scopes.set(scopeKey, directory);
    if (scopes.size > 8) scopes.delete(scopes.keys().next().value);
  }
  function status(text) {
    const note = el('p', text, 'history-status'); note.setAttribute('role', 'status'); return note;
  }
  function coverage(page, { unavailable, oversized, comparisonUnavailable }) {
    return fmt(page.completedFiles) + ' of ' + fmt(page.totalFiles) + ' files checked' +
      (unavailable ? ' · ' + fmt(unavailable) + ' changed or unavailable' : '') +
      (oversized ? ' · ' + fmt(oversized) + ' exceeded 2 MiB' : '') +
      (comparisonUnavailable ? ' · ' + fmt(comparisonUnavailable) + ' skipped because the Core comparison was unavailable' : '');
  }
  main.append(el('p', file ? [label, file.layer, file.path].join(' · ') : 'Release · ' + label, 'history-scope-summary'));
  if (file) main.append(button('Back to change history', () => openChangeHistory(null, release), 'link'));
  else {
    const layer = choose('History layer', [['all', 'All layers'], ...state.info.releases[release].layers.map(l => [l, l])], filters.layer);
    const component = choose('History component', [['', 'All components']], '');
    const controls = el('div', undefined, 'controls history-scope');
    controls.append(layer.label, component.label); main.append(controls);
    if (filters.layer === 'Cust') main.append(el('p',
      'Cust excludes comments copied unchanged from the matching Core artifact in this release. Choose All layers to see both file copies.', 'history-intro'));
    function populate(names) {
      component.input.replaceChildren(option('', 'All components'), ...names.map(name => option(name)));
      component.input.value = filters.component;
    }
    if (release === state.release) populate([...$('component').options].map(o => o.value).filter(Boolean));
    else get('/api/components').then(items => { if (active()) populate(items.map(c => c.name)); }).catch(() => {});
    for (const input of [layer.input, component.input]) input.addEventListener('change', () => {
      state.contributorScope = { release, generation, layer: layer.input.value, component: component.input.value };
      renderChangeHistory();
    });
  }
  const picker = el('details', undefined, 'tool-disclosure');
  picker.append(el('summary', 'Look up a file'), indexPicker({ title: 'File history', release, selected: file?.path,
    pick: (item, release) => openChangeHistory(item, release, ['Find a comment', 'File comments'].includes(frame.tab) ? 'File comments' : 'Git commits') }));
  main.append(picker);
  const tickets = el('section'), authors = el('section'), git = el('section'), comments = el('section');
  let gitStarted = false, gitCount, matchingComments;
  function selectedTab() {
    if (!active()) return;
    let count, noun;
    switch (frame.tab) {
      case 'Tickets': count = directory.page ? directory.tickets.size : undefined; noun = 'ticket'; break;
      case 'Comment authors': count = directory.page ? directory.authors.size : undefined; noun = 'comment author'; break;
      case 'Git commits':
        count = gitCount; noun = 'commit';
        if (!gitStarted) { gitStarted = true; loadGit(); }
        break;
      default: count = matchingComments; noun = 'matching comment';
    }
    const partial = (frame.tab === 'Tickets' || frame.tab === 'Comment authors') ? directory.cursor :
      (frame.tab === 'Find a comment' || frame.tab === 'File comments') && nextComment;
    updateViewCount(count, noun + (count === 1 ? '' : 's') + (partial ? ' so far' : ''));
  }
  const groups = [...(file ? [] : [{ name: 'Tickets', panel: tickets }, { name: 'Comment authors', panel: authors }]),
    { name: 'Git commits', panel: git }, { name: file ? 'File comments' : 'Find a comment', panel: comments }];
  let showDirectory, loadDirectory;
  main.append(inspectionTabs(groups.map(group => ({ ...group, load: () => {
    selectedTab(); showDirectory?.();
    if (directory && !directory.paused && (!tickets.hidden || !authors.hidden)) loadDirectory?.();
  } })), frame, 'Change history views', 'contributor'));

  const form = el('form', undefined, 'history-search');
  const queryLabel = el('label', 'Ticket or author'), input = el('input');
  input.type = 'search'; input.minLength = 2; input.maxLength = 80; input.required = true;
  const submit = el('button', 'Search comments', 'btn primary'); submit.type = 'submit';
  queryLabel.append(input); form.append(queryLabel, submit);
  const results = el('ol', undefined, 'history-matches'), resultStatus = status('Search by ticket or author.');
  const retry = button('Retry interrupted search', () => scanComments());
  const range = el('span'), paging = el('div', undefined, 'row-actions history-paging');
  const previous = button('Previous matches', () => showMatches(offset - pageSize));
  const next = button('Next matches', () => showMatches(offset + pageSize));
  const ask = button('Ask about this ticket', () => openHistoryAssistant({ ticket: filter.ticket,
    hits: [...firstInFile.values(), ...additional].slice(0, 12), total: nextComment ? undefined : matchingComments, release, generation, filters }));
  retry.hidden = ask.hidden = paging.hidden = true;
  paging.append(previous, range, next);
  comments.append(el('h2', file ? 'Change comments in this file' : 'Source comment matches'));
  if (!file) comments.append(form);
  if (file?.layer === 'Cust') {
    const includeCore = el('input'), choice = el('label', undefined, 'check');
    includeCore.type = 'checkbox'; includeCore.checked = filters.layer === 'all';
    choice.append(includeCore, 'Include comments also found in the matching Core file');
    includeCore.addEventListener('change', () => { filters.layer = includeCore.checked ? 'all' : 'Cust'; start({}); });
    comments.append(choice);
  }
  comments.append(resultStatus, retry, ask, results, paging);
  const pageSize = 25;
  let number = 0, offset = 0, display = 0, nextComment, totals, filter = {};
  const firstInFile = new Map(), additional = [];
  let chunks = [], cache = new Map(), visible = new Map(), searchController;
  controller.signal.addEventListener('abort', () => searchController?.abort(), { once: true });
  function start(criteria) {
    searchController?.abort(); searchController = new AbortController();
    number++; display++; filter = criteria; nextComment = {};
    totals = { unavailable: 0, oversized: 0, comparisonUnavailable: 0 };
    matchingComments = 0; offset = 0; chunks = []; cache = new Map(); visible = new Map();
    firstInFile.clear(); additional.length = 0;
    retry.hidden = paging.hidden = true; ask.hidden = !criteria.ticket;
    results.replaceChildren(); selectedTab(); scanComments();
  }
  function chooseComment(criteria, value) {
    $(comments.getAttribute('aria-labelledby')).click();
    input.value = value; start(criteria); input.focus();
  }
  function commentRow(hit) {
    const item = el('li', undefined, 'history-match');
    const evidence = el('p', hit.text, 'history-comment-text');
    const facts = el('dl', undefined, 'history-facts');
    function fact(name, value, className) {
      const field = el('div', undefined, className), detail = el('dd');
      detail.append(value); field.append(el('dt', name), detail); facts.append(field);
    }
    const ticketValues = el('div', undefined, 'history-ticket-list');
    for (const ticket of hit.tickets) {
      if (file || filter.ticket?.toUpperCase() === ticket.toUpperCase()) ticketValues.append(el('code', ticket, 'history-ticket'));
      else {
        const link = button(ticket, () => chooseComment({ ticket }, ticket), 'link');
        link.classList.add('history-ticket'); link.setAttribute('aria-label', 'Open ticket ' + ticket);
        ticketValues.append(link);
      }
    }
    if (!hit.tickets.length) ticketValues.append('—');
    fact(hit.tickets.length > 1 ? 'Tickets' : 'Ticket', ticketValues);
    fact('Author as written', hit.claimedAuthor || '—');
    fact('Date as written', hit.claimedDate || '—');
    fact('Layer', statusLayer(hit.layer));
    if (hit.origin === 'cust-file') fact('Core comparison', 'No indexed counterpart');
    if (!file && hit.component) fact('Component', hit.component);
    fact('File and line', button(hit.path + ' · L' + hit.line, () => showSource(hit.id, hit.line, release, generation), 'link'), 'history-source-location');
    item.append(evidence, facts);
    return item;
  }
  function remember(chunk, hits) {
    cache.set(chunk, hits);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
  }
  function appendVisible(chunk, hits) {
    for (let i = Math.max(0, offset - chunk.start); i < Math.min(hits.length, offset + pageSize - chunk.start); i++) {
      visible.set(chunk.start + i, hits[i]);
    }
    results.start = offset + 1;
    results.replaceChildren(...[...visible].sort(([a], [b]) => a - b).map(([, hit]) => commentRow(hit)));
  }
  function updatePaging() {
    paging.hidden = matchingComments <= pageSize;
    previous.disabled = offset === 0;
    next.disabled = offset + pageSize >= matchingComments;
    range.textContent = fmt(offset + 1) + '–' + fmt(Math.min(matchingComments, offset + pageSize)) + ' of ' + fmt(matchingComments);
  }
  function readMatches(cursor) {
    return get('/api/change-annotations', { id: file?.id, ...filters, ...filter, ...cursor }, searchController.signal);
  }
  const locations = hits => hits.map(hit => hit.id + ':' + hit.line).join(',');
  async function showMatches(start) {
    const serial = ++display;
    offset = start; visible.clear(); results.replaceChildren(); updatePaging();
    // Retain source locations and a small batch cache so broad searches keep a bounded amount of comment text.
    const window = chunks.filter(chunk => chunk.start < start + pageSize && chunk.start + chunk.count > start);
    try {
      for (const chunk of window) {
        const hits = cache.get(chunk) ?? (await readMatches(chunk.cursor)).hits;
        if (!active() || serial !== display) return;
        if (locations(hits) !== chunk.locations) throw new Error('The indexed source changed. Run the search again.');
        remember(chunk, hits); appendVisible(chunk, hits);
      }
    } catch (error) {
      if (active() && serial === display) results.append(el('li', error.message));
    }
  }
  async function scanComments() {
    const serial = number;
    retry.hidden = true; resultStatus.textContent = 'Reading indexed source comments…';
    try {
      while (nextComment) {
        const cursor = nextComment;
        const page = await readMatches(cursor);
        if (!active() || serial !== number) return;
        for (const key of Object.keys(totals)) totals[key] += page[key] ?? 0;
        if (page.hits.length) {
          const chunk = { cursor, start: matchingComments, count: page.hits.length, locations: locations(page.hits) };
          chunks.push(chunk); remember(chunk, page.hits); matchingComments += chunk.count;
          if (chunk.start < offset + pageSize && matchingComments > offset) appendVisible(chunk, page.hits);
          if (filter.ticket) for (const hit of page.hits) {
            if (firstInFile.size === 12) break;
            const location = { id: hit.id, line: hit.line };
            if (!firstInFile.has(hit.id)) firstInFile.set(hit.id, location);
            else if (additional.length < 12) additional.push(location);
          }
          updatePaging();
        }
        nextComment = page.next;
        ask.hidden = !filter.ticket;
        const criteria = filter.author ? ' by ' + filter.author : filter.ticket ? ' for ' + filter.ticket : '';
        resultStatus.textContent = historyCount(matchingComments, 'matching comment') + criteria +
          ' · ' + coverage(page, totals) + (nextComment ? ' · Searching…' : ' · Scan complete.');
        selectedTab();
      }
    } catch (error) {
      if (!active() || serial !== number) return;
      resultStatus.textContent = 'Search interrupted · ' + historyCount(matchingComments, 'matching comment') + '. ' + error.message;
      retry.hidden = false;
    }
  }
  input.addEventListener('input', () => input.setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const query = input.value.trim();
    input.setCustomValidity(query.length < 2 ? 'Enter at least two characters.' : '');
    if (input.reportValidity()) start({ q: query });
  });

  const gitStatus = status('Reading local Git history…');
  git.append(el('h2', file ? 'Git commits for this file' : 'Git authors and commits'), gitStatus);
  if (!file) git.append(el('p', 'The latest 100 commits reachable from local HEAD are sampled at each selected source root. A component filter matches changed paths in the current index. Use All components to see other paths, or file lookup for nested repositories.', 'history-intro'));
  async function loadGit() {
    try {
      const data = file ? await get('/api/file-history', { id: file.id }) : await get('/api/release-history', filters);
      if (!active()) return;
      const repos = file ? [data] : data.roots;
      const ready = repos.filter(repo => repo.status === 'ready' && (!filters.component || repo.pathCoverage));
      gitCount = ready.length ? ready.reduce((total, repo) => total + repo.commits.length, 0) : undefined;
      gitStatus.remove();
      for (const repo of repos) renderGitRepository(repo);
      selectedTab();
    } catch (error) { if (active()) gitStatus.textContent = error.message; }
  }
  function renderGitRepository(repo) {
    const section = el('div', undefined, 'history-repo');
    if (repo.layer) section.append(el('h3', repo.layer + ' source root'));
    const states = { 'no-repository': file ? 'No self-contained Git repository found within this source root.' :
        'No self-contained Git repository at this source root.', unavailable: 'Local Git or its metadata is unavailable.',
      unreadable: 'Local HEAD could not be read. It may be empty, inaccessible, or exceed the read limit.' };
    const summary = el('p', states[repo.status] || (filters.component && repo.pathCoverage ? historyCount(repo.commits.length, 'matching commit') +
      ' · ' : '') + historyCount(repo.sampled, 'commit') + ' sampled on local HEAD.', 'history-status');
    section.append(summary);
    if (file && repo.status === 'ready') section.append(el('p', 'This view follows the current path only, with up to 25 commits from local HEAD.', 'history-intro'));
    if (repo.pathCoverage === false) section.append(el('p', 'Changed paths exceeded the time or output limit.' +
      (filters.component ? ' Matching commits for this component could not be determined.' : ' Folder and path details are unavailable.'), 'history-intro'));
    git.append(section);
    if (!repo.commits.length) return;
    const grouped = new Map();
    for (const commit of repo.commits) {
      const name = commit.author;
      if (!grouped.has(name)) grouped.set(name, { id: name, name: name || 'Unavailable author', commits: [], count: 0, components: new Set(), folders: new Map() });
      const entry = grouped.get(name);
      entry.commits.push(commit); entry.count++;
      for (const component of commit.components) entry.components.add(component);
      for (const folder of commit.folders) entry.folders.set(folder, (entry.folders.get(folder) ?? 0) + 1);
    }
    const details = el('section', undefined, 'history-git-author');
    const authorTable = historyTable('Find a Git author', 'authors', ['Git author', 'Commits', 'Components', 'Folders'], row => ({
      cells: [button(row.name, () => showGitDetails(row), 'link'), fmt(row.count), historyNames(row.components),
        repo.pathCoverage ? fmt(row.folders.size) : '—']
    }));
    authorTable.update(grouped.values());
    section.append(authorTable.element, button('View all commits', () => showGitDetails(), 'link'), details);
    function showGitDetails(row) {
      const title = el('h4', row ? row.name : 'All commits');
      title.tabIndex = -1;
      const items = el('ol', undefined, 'history-commits');
      items.append(...(row?.commits ?? repo.commits).map(commitRow));
      details.replaceChildren(title);
      if (row && repo.pathCoverage && row.folders.size) {
        const folders = el('details'), folderList = el('div', undefined, 'history-folder-list');
        folders.append(el('summary', 'Changed folders (' + fmt(row.folders.size) + ')'), folderList);
        folders.addEventListener('toggle', () => {
          if (!folders.open || folderList.childElementCount) return;
          const table = historyTable('Find a changed folder', 'folders', ['Folder', 'Commits'], folder => ({ cells: [folder.name, fmt(folder.count)] }));
          table.update([...row.folders].map(([name, count]) => ({ name: name === '.' ? '(Source root)' : name, count })));
          folderList.append(table.element);
        });
        details.append(folders);
      }
      details.append(items);
      title.focus();
    }
    function commitRow(commit) {
      const row = el('li'), hash = el('code', commit.commit.slice(0, 12)), title = el('p', commit.subject || 'Untitled commit', 'history-commit-title');
      hash.title = commit.commit;
      row.append(title, el('small', [commit.author || 'Unavailable author', commit.authorDate].join(' · ')), hash);
      if (!repo.pathCoverage || !commit.paths) return row;
      const paths = el('details'), list = el('ul');
      const displayed = commit.files.length, candidates = filters.component ? commit.matched : commit.paths;
      paths.append(el('summary', 'Changed paths (' + fmt(candidates) + ')'));
      paths.append(el('p', (filters.component ? filters.component + ' · ' + historyCount(commit.paths, 'path') + ' in this commit' :
        fmt(commit.indexedCount) + ' indexed') + (displayed < candidates ? ' · Showing ' + fmt(displayed) + ' of ' + fmt(candidates) : '') + '.'));
      paths.addEventListener('toggle', () => {
        if (!paths.open || list.childElementCount) return;
        for (const entry of commit.files) {
          const item = el('li');
          if (entry.id === undefined) item.append(entry.path + ' · outside current index');
          else item.append(entry.component + ' · ', button(entry.path,
            () => openChangeHistory({ ...entry, layer: repo.layer || file.layer }, release), 'link'),
            ' · ', button('View current source', () => showSource(entry.id, 1, release, generation), 'link'));
          list.append(item);
        }
      });
      paths.append(list); row.append(paths);
      return row;
    }
  }

  if (directory) {
    let directoryRunning = false, directoryError;
    const definitions = [
      { panel: tickets, key: 'ticket', name: 'tickets', title: 'Tickets in source comments', label: 'Ticket',
        hint: 'Select a ticket to see the indexed comments that reference it.' },
      { panel: authors, key: 'author', name: 'authors', title: 'Source comment authors', label: 'Author as written',
        hint: 'Select an author to see their recorded comments and source lines.' },
    ];
    const panels = definitions.map(({ panel, key, name, title, label, hint }) => {
      const summary = status(), details = el('p', undefined, 'history-directory-note');
      const scanAction = button('Pause scan', () => {
        if (directoryRunning) { directory.paused = true; showDirectory(); }
        else loadDirectory();
      });
      const table = historyTable('Find a listed ' + key, name, [label, 'Layer', 'Components', 'Files', 'Comments'], row => ({
        cells: [button(row.name, () => chooseComment({ [key]: row.name }, row.name), 'link'),
          historyNames(row.layers), historyNames(row.components), fmt(row.files), fmt(row.count)]
      }));
      panel.append(el('h2', title), el('p', hint, 'history-intro'), summary, details, scanAction, table.element);
      return { panel, summary, details, scanAction, table, key, name, pages: -1 };
    });
    showDirectory = () => {
      const displayed = panels.find(({ panel }) => !panel.hidden);
      if (!active() || !displayed) return;
      const { summary, details, scanAction, table, key, name } = displayed;
      let stage = 'Scanning indexed source comments…';
      if (directoryError) stage = 'Scan interrupted.';
      else if (!directory.cursor) stage = 'Scan complete.';
      else if (directory.paused) stage = directoryRunning ? 'Pausing after this batch…' : 'Scan paused.';
      const progress = directory.page ? coverage(directory.page, directory) + ' · ' + stage : stage;
      if (summary.textContent !== progress) summary.textContent = progress;
      scanAction.hidden = !directory.cursor;
      scanAction.disabled = directoryRunning && directory.paused;
      scanAction.textContent = directoryRunning ? directory.paused ? 'Pausing after this batch…' : 'Pause scan' : 'Resume scan';
      const missing = key === 'author' ? directory.unattributed : directory.withoutTicket;
      details.textContent = directoryError ? directoryError.message : missing ? historyCount(missing, 'comment') + ' without a ' +
        (key === 'author' ? 'named author.' : 'detected ticket.') : !directory.cursor && !directory[name].size ?
        'No ' + name + ' were detected in the checked files.' : '';
      if (displayed.pages !== directory.pages) {
        table.update(directory[name].values());
        displayed.pages = directory.pages;
      }
      selectedTab();
    };
    function merge(groups, key, rows) {
      for (const row of rows) {
        const name = row[key];
        if (!groups.has(name)) groups.set(name, { name, count: 0, files: 0, layers: new Set(), components: new Set() });
        const entry = groups.get(name);
        entry.count += row.count; entry.files += row.files.length;
        for (const field of ['layers', 'components']) for (const value of row[field]) entry[field].add(value);
      }
    }
    loadDirectory = async function () {
      if (directoryRunning || !directory.cursor) { showDirectory(); return; }
      directoryRunning = true; directory.paused = false; directoryError = undefined;
      showDirectory();
      let lastDraw = performance.now();
      try {
        while (directory.cursor && !directory.paused && active() && (!tickets.hidden || !authors.hidden)) {
          const page = await get('/api/change-directory', { ...filters, ...directory.cursor });
          if (!active()) return;
          merge(directory.tickets, 'ticket', page.tickets); merge(directory.authors, 'author', page.authors);
          directory.unavailable += page.unavailable; directory.oversized += page.oversized;
          directory.comparisonUnavailable += page.comparisonUnavailable ?? 0;
          directory.unattributed += page.unattributed; directory.withoutTicket += page.withoutTicket;
          directory.page = { completedFiles: page.completedFiles, totalFiles: page.totalFiles };
          directory.cursor = page.next;
          directory.pages++;
          if (performance.now() - lastDraw >= 200) { showDirectory(); lastDraw = performance.now(); }
        }
      } catch (error) { directoryError = error; }
      finally { directoryRunning = false; showDirectory(); }
    };
  }
  $('results').replaceChildren(main);
  selectedTab();
  if (file) start({});
  else if (selection?.ticket) {
    input.value = selection.ticket;
    delete selection.ticket;
    start({ ticket: input.value });
  }
  else if (directory.paused) showDirectory();
  else loadDirectory();
}
