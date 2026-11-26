'use strict';

function openChangeHistory(file, release = state.release, tab = 'Git commits') {
  if (state.release < 0) return;
  state.historyArtifact = { file, release, generation: state.generation, tab };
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
  async function get(endpoint, fields = {}) {
    const { signal } = controller;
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
  const active = () => main.isConnected && state.generation === generation;
  const label = state.info.releases[release].label;
  const remembered = state.contributorScope;
  const saved = remembered?.release === release && remembered.generation === generation ? remembered :
    { layer: state.info.releases[release].layers.includes('Cust') ? 'Cust' : 'Core', component: '' };
  const filters = file ? {} : { layer: saved.layer, component: saved.component };
  const frame = file ? selection : (state.contributorTabs ??= { tab: 'Comment authors' });
  function status(text) {
    const note = el('p', text); note.setAttribute('role', 'status'); return note;
  }
  const countLabel = (value, singular) => fmt(value) + ' ' + singular + (value === 1 ? '' : 's');
  function coverage(page, skipped, oversized) {
    return fmt(page.completedFiles) + '/' + fmt(page.totalFiles) + ' files checked' +
      (skipped ? ' · ' + fmt(skipped) + ' changed or unavailable' : '') +
      (oversized ? ' · ' + fmt(oversized) + ' exceeded the 2 MiB file limit' : '');
  }
  const scope = el('p', file ? [label, file.layer, file.path].join(' · ') : 'Release · ' + label);
  main.append(scope);
  if (file) main.append(button('Back to contributors', () => openChangeHistory(null, release), 'link'));
  else {
    const layer = choose('Contributor layer', [['all', 'All layers'], ...state.info.releases[release].layers.map(l => [l, l])], filters.layer);
    const component = choose('Contributor component', [['', 'All components']], '');
    const controls = el('div', undefined, 'controls contributor-scope');
    controls.append(layer.label, component.label); main.append(controls);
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
  const authors = el('section'), git = el('section'), comments = el('section');
  const groups = [...(file ? [] : [{ name: 'Comment authors', panel: authors }]), { name: 'Git commits', panel: git },
    { name: file ? 'File comments' : 'Find a comment', panel: comments }];
  main.append(inspectionTabs(groups, frame, 'Contributor evidence', 'contributor'));
  $('results').replaceChildren(main);

  const form = el('form', undefined, 'controls');
  const queryLabel = el('label', 'Ticket or author'), input = el('input');
  input.type = 'search'; input.minLength = 2; input.maxLength = 80; input.required = true;
  const submit = el('button', 'Search comments', 'btn primary'); submit.type = 'submit';
  queryLabel.append(input); form.append(queryLabel, submit);
  const results = el('ol'), resultStatus = status('Search by ticket or author, or select a name in Comment authors.');
  const nextResults = button('Continue comment search', () => scan());
  nextResults.hidden = true;
  comments.append(el('h2', file ? 'Change comments in this file' : 'Source comment evidence'));
  if (!file) comments.append(form);
  comments.append(resultStatus, results, nextResults);
  let number = 0, next, skipped, oversized, filter = {};
  function start(criteria) {
    filter = criteria; next = null; skipped = oversized = 0; results.replaceChildren(); scan();
  }
  async function scan() {
    const serial = ++number, before = results.childElementCount;
    nextResults.hidden = true; resultStatus.textContent = 'Reading indexed source comments…';
    try {
      for (let batch = 0; batch < 4; batch++) {
        const page = await get('/api/change-annotations', { id: file?.id, ...filters, ...filter, ...next });
        if (!active() || serial !== number) return;
        skipped += page.unavailable; oversized += page.oversized;
        for (const hit of page.hits) {
          const item = el('li'), where = (file ? '' : hit.layer + ' · ' + hit.component + ' · ' + hit.path + ' · ') + 'L' + hit.line;
          item.append(button(where, () => showSource(hit.id, hit.line, release, generation), 'link'), el('p', hit.text));
          const claims = [hit.ticket && 'Ticket ' + hit.ticket, hit.claimedAuthor && 'Author as written ' + hit.claimedAuthor,
            hit.claimedDate && 'Date as written ' + hit.claimedDate].filter(Boolean);
          if (claims.length) item.append(el('small', claims.join(' · ')));
          results.append(item);
        }
        next = page.next;
        resultStatus.textContent = countLabel(results.childElementCount, 'matching comment') + (filter.author ? ' by ' + filter.author : '') +
          ' · ' + coverage(page, skipped, oversized) + '.';
        if (!next || results.childElementCount - before >= 60) break;
      }
      nextResults.hidden = !next;
    } catch (error) { if (active() && serial === number) resultStatus.textContent = error.message; }
  }
  form.addEventListener('submit', event => { event.preventDefault(); start({ q: input.value.trim() }); });
  if (file) start({});
  else {
    authors.append(el('h2', 'Source comment authors'),
      el('p', 'Names as written in change comments. A Cust file may retain comments inherited from Core. Select a name to inspect the source lines.'));
    const authorStatus = status(), names = el('div', undefined, 'history-authors');
    const counts = new Map();
    const lookup = el('label', 'Find a listed author', 'author-lookup'), search = el('input');
    search.type = 'search'; lookup.append(search);
    const paging = el('div', undefined, 'row-actions'), range = el('span');
    let offset = 0;
    const previous = button('Previous authors', () => { offset -= 25; renderNames(); });
    const nextPage = button('Next authors', () => { offset += 25; renderNames(); });
    paging.append(previous, range, nextPage);
    function renderNames() {
      const needle = search.value.trim().toLowerCase();
      const matching = [...counts.values()].filter(row => row.name.toLowerCase().includes(needle))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      lookup.hidden = !counts.size; paging.hidden = matching.length <= 25;
      previous.disabled = !offset; nextPage.disabled = offset + 25 >= matching.length;
      range.textContent = fmt(offset + 1) + '–' + fmt(Math.min(offset + 25, matching.length)) + ' of ' + fmt(matching.length);
      if (!matching.length) { names.textContent = needle ? 'No matching name in the scanned files.' : ''; return; }
      names.replaceChildren(fillTable(['Author', 'Layer', 'Components', 'Files', 'Comments'],
        matching.slice(offset, offset + 25).map(row => ({
          cells: [button(row.name, () => {
            $(comments.getAttribute('aria-labelledby')).click();
            input.value = row.name; start({ author: row.name }); input.focus();
          }, 'link'), [...row.layers].sort().join(', '), [...row.components].sort().join(', '), fmt(row.files.size), fmt(row.count)]
        }))));
    }
    search.addEventListener('input', () => { offset = 0; renderNames(); });
    renderNames();
    let cursor, unavailable = 0, overLimit = 0, unnamed = 0, continuous = false, started = false;
    const more = button('Scan remaining files', () => {
      if (continuous) {
        continuous = false; more.disabled = true; more.textContent = 'Pausing after this batch…';
      } else {
        started = continuous = true; more.textContent = 'Pause scan'; loadAuthors();
      }
    });
    authors.append(authorStatus, more, lookup, names, paging);
    async function loadAuthors() {
      more.disabled = !continuous;
      if (!cursor) authorStatus.textContent = 'Reading source comments…';
      try {
        do {
          const page = await get('/api/contributors', { ...filters, ...cursor });
          if (!active()) return;
          for (const row of page.authors) {
            const entry = counts.get(row.author) ?? { name: row.author, count: 0, files: new Set(), components: new Set(), layers: new Set() };
            entry.count += row.count;
            for (const key of ['files', 'components', 'layers']) for (const value of row[key]) entry[key].add(value);
            counts.set(row.author, entry);
          }
          unavailable += page.unavailable; overLimit += page.oversized; unnamed += page.unattributed;
          cursor = page.next; more.hidden = !cursor;
          authorStatus.textContent = countLabel(counts.size, 'distinct name') + ' · ' + coverage(page, unavailable, overLimit) +
            (unnamed ? ' · ' + countLabel(unnamed, 'comment') + ' without a named author' : '') +
            (cursor ? continuous ? ' · Scanning…' : ' · Partial results.' : '.');
          renderNames();
        } while (continuous && cursor && active());
      } catch (error) { if (active()) authorStatus.textContent = error.message; }
      finally { more.disabled = false; more.textContent = started ? 'Resume scan' : 'Scan remaining files'; continuous = false; }
    }
    loadAuthors();
  }

  const gitStatus = status('Reading local Git history…');
  git.append(el('h2', file ? 'Git commits for this file' : 'Git authors and commits'), gitStatus);
  if (!file) git.append(el('p', 'Up to 100 commits on local HEAD per repository at a source root. Component filters match current indexed paths. Deleted or renamed paths may only appear under All components. Use file lookup for nested repositories.'));
  const endpoint = file ? get('/api/file-history', { id: file.id }) : get('/api/release-history', filters);
  endpoint.then(data => {
    if (!active()) return;
    gitStatus.remove();
    for (const repo of file ? [data] : data.roots) {
      const section = el('div', undefined, 'history-repo');
      if (repo.layer) section.append(el('h3', repo.layer + ' source root'));
      const states = { 'no-repository': file ? 'No self-contained Git repository found within this source root.' :
          'No self-contained Git repository at this source root.', unavailable: 'Local Git or its metadata is unavailable.',
        unreadable: 'Local HEAD could not be read. It may be empty, inaccessible, or exceed the read limit.' };
      const scope = file ? ' for this path on local HEAD. Earlier names of this path are outside this view.' : ' on local HEAD.';
      section.append(el('p', states[repo.status] || (filters.component ? countLabel(repo.commits.length, 'matching commit') +
        ' in a sample of ' + repo.sampled : (repo.more ? 'Latest ' : '') + countLabel(repo.commits.length, 'commit')) + scope));
      if (repo.pathCoverage === false) section.append(el('p', 'Changed paths exceeded the time or output limit. Component coverage is unavailable for this sample.'));
      git.append(section);
      if (!repo.commits.length) continue;
      const commits = el('ol');
      const distinct = [...new Set(repo.commits.map(c => c.author).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      const author = choose('Git author', [['', 'All authors (' + distinct.length + ')'], ...distinct.map(name => [name, name])], '');
      const disclosure = el('details');
      const summary = el('summary');
      function list() {
        const matching = repo.commits.filter(c => !author.input.value || c.author === author.input.value);
        summary.textContent = 'Show commits (' + matching.length + ')';
        if (!disclosure.open) { commits.replaceChildren(); return; }
        commits.replaceChildren(...matching.map(commit => {
          const row = el('li'), hash = el('code', commit.commit.slice(0, 12));
          hash.title = commit.commit;
          row.append(hash, ' · ' + commit.subject, el('small', 'Git author ' + (commit.author || 'unavailable') + ' · ' + commit.authorDate));
          if (repo.pathCoverage) {
            const details = el('details'), paths = el('ul');
            details.append(el('summary', 'Changed paths (' + commit.paths + ')'));
            const description = commit.indexedCount + ' indexed' + (filters.component ? ' · ' + commit.matched + ' in ' + filters.component : '') +
              (commit.components.length ? ' · ' + commit.components.join(', ') : '');
            details.append(el('p', description + '. Up to 25 paths shown.'));
            details.addEventListener('toggle', () => {
              if (!details.open || paths.childElementCount) return;
              for (const entry of commit.files) {
                const item = el('li');
                if (entry.id === undefined) item.append(entry.path + ' · outside current index');
                else item.append(entry.component + ' · ', button(entry.path,
                  () => openChangeHistory({ ...entry, layer: repo.layer || file.layer }, release), 'link'),
                  ' · ', button('View current source', () => showSource(entry.id, 1, release, generation), 'link'));
                paths.append(item);
              }
            });
            details.append(paths); row.append(details);
          }
          return row;
        }));
      }
      disclosure.addEventListener('toggle', list);
      author.input.addEventListener('change', () => { disclosure.open = true; list(); });
      list(); disclosure.append(summary, commits); section.append(author.label, disclosure);
    }
  }).catch(error => { if (active()) gitStatus.textContent = error.message; });
}
