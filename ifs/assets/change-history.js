'use strict';

function openChangeHistory(file, release = state.release) {
  const generation = state.generation;
  const dialog = el('dialog');
  dialog.id = 'change-history-dialog';
  dialog.setAttribute('aria-labelledby', 'history-heading');
  const header = el('header'), heading = el('h2', file ? 'File history and change comments' : 'Find Cust change comments');
  heading.id = 'history-heading';
  const close = button('Close', () => dialog.close());
  header.append(heading, close);
  const main = el('div', undefined, 'engine-details');
  dialog.append(header, main);
  document.body.append(dialog);
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  const active = () => dialog.open && state.generation === generation;
  const get = (endpoint, fields) => request(url(endpoint, { ...fields, generation }, release));
  const label = state.info?.releases[release]?.label;
  if (!label) {
    main.append(el('p', 'Open an indexed release to search its change comments.'));
    dialog.showModal();
    return;
  }
  main.append(el('p', file ? label + ' · ' + file.layer + ' · ' + file.path : label + ' · Indexed Cust sources'));
  const form = el('form', undefined, 'controls');
  const queryLabel = el('label', 'Ticket or author'), input = el('input');
  input.type = 'search';
  input.maxLength = 80;
  input.minLength = 2;
  input.required = true;
  queryLabel.append(input);
  const search = el('button', 'Search', 'btn primary');
  search.type = 'submit';
  form.append(queryLabel, search);
  if (!file) main.append(form);
  const comments = el('section'), results = el('ol'), status = el('p');
  status.setAttribute('role', 'status');
  const count = el('h3', 'Source comments');
  comments.append(count, status, results);
  if (file) {
    const history = el('section'), info = el('p', 'Reading local Git history…');
    info.setAttribute('role', 'status');
    history.append(el('h3', 'Git commits'), info);
    main.append(history);
    get('/api/file-history', { id: file.id }).then(result => {
      if (!active()) return;
      const states = { 'no-repository': 'No self-contained Git repository found in this source root.',
        unavailable: 'Local Git or its metadata is unavailable.', unreadable: 'Local Git history could not be read within the time or output limit.' };
      info.textContent = states[result.status] ?? (result.commits.length ?
        (result.more ? 'Latest 25 commits' : result.commits.length + ' commits') + ' for this path on local HEAD.' : 'No commits for this path on local HEAD.');
      if (!result.commits.length) return;
      const items = el('details'), list = el('ol');
      items.append(el('summary', 'Show commits'), list);
      for (const commit of result.commits) {
        const item = el('li'), hash = el('code', commit.commit.slice(0, 12));
        hash.title = commit.commit;
        item.append(hash, el('span', ' · ' + commit.subject),
          el('p', 'Git author ' + (commit.author || 'unavailable') + ' · Author date ' + commit.authorDate));
        list.append(item);
      }
      history.append(items);
    }).catch(error => { if (dialog.open) info.textContent = error.message; });
  }
  main.append(comments);
  let requestNumber = 0, next = null, skipped = 0, oversized = 0, needle = '';
  const more = button('Show more matches', () => scan());
  more.hidden = true;
  comments.append(more);

  async function scan(reset = false) {
    const serial = ++requestNumber;
    if (reset) {
      results.replaceChildren();
      needle = file ? '' : input.value.trim();
      next = null;
      skipped = oversized = 0;
    }
    more.hidden = true;
    const before = results.childElementCount;
    status.textContent = 'Reading indexed source comments…';
    try {
      do {
        const page = await get('/api/change-annotations', { id: file?.id, q: needle, ...next });
        if (!active() || serial !== requestNumber) return;
        skipped += page.unavailable;
        oversized += page.oversized;
        for (const hit of page.hits) {
          const item = el('li');
          const where = file ? 'L' + hit.line : hit.path + ' · L' + hit.line;
          item.append(button(where, () => {
            if (active()) showSource(hit.id, hit.line, release);
          }, 'link'), el('p', hit.text));
          const claims = [hit.ticket && 'Ticket ' + hit.ticket, hit.claimedAuthor && 'Author as written ' + hit.claimedAuthor,
            hit.claimedDate && 'Date as written ' + hit.claimedDate].filter(Boolean);
          if (claims.length) item.append(el('small', claims.join(' · ')));
          results.append(item);
        }
        next = page.next;
        status.textContent = results.childElementCount + ' matching comment' + (results.childElementCount === 1 ? '' : 's') +
          ' · ' + page.completedFiles + '/' + page.totalFiles + ' files checked' +
          (skipped ? ' · ' + skipped + ' changed or unavailable' : '') +
          (oversized ? ' · ' + oversized + ' exceeded the 2 MiB file limit' : '') + '.';
      } while (next && results.childElementCount - before < 60);
      more.hidden = !next;
    } catch (error) {
      if (dialog.open && requestNumber === serial) status.textContent = error.message;
    } finally {
      if (dialog.open && state.generation !== generation) status.textContent = 'The index changed. Reopen change history.';
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); scan(true); });
  dialog.showModal();
  if (file) scan(true);
  else {
    status.textContent = 'Enter at least two characters to search the text of change comments.';
    input.focus();
  }
}

document.getElementById('find-change-comments').addEventListener('click', () => openChangeHistory());
