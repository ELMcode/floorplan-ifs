'use strict';

// The Workbench and served maps mount the same drawer over their current selection.
(() => {
  const keys = ['release', 'generation', 'id', 'ref', 'execution', 'ticket', 'locations', 'component', 'layer', 'files', 'folder'];
  let current;

  function api(route, scope, question) {
    const params = new URLSearchParams();
    for (const key of keys) if (scope[key] != null && scope[key] !== '') params.set(key, scope[key]);
    if (question) params.set('q', question);
    return route + '?' + params;
  }

  async function json(url, options) {
    const response = await fetch(url, { cache: 'no-store', ...options });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Request failed (' + response.status + ').');
    return data;
  }

  function node(tag, text, className) {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function relativePath(item) {
    const value = String(item.path || item.file || '').replaceAll('\\', '/');
    return /^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:\/|$)/i.test(value) ? '' : value;
  }

  function sourceLink(row, scope) {
    const link = node('a', '[' + row.ref + '] ' + [row.layer, relativePath(row), 'L' + row.line].filter(Boolean).join(' · '));
    link.href = '/?' + new URLSearchParams({ release: scope.release, generation: scope.generation,
      view: 'explore', id: row.artifact, line: row.line });
    link.target = '_blank';
    link.rel = 'noopener';
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const show = new CustomEvent('ifs-investigation-source', { cancelable: true, detail: {
        id: row.artifact, line: row.line, release: scope.release, generation: scope.generation
      } });
      if (!document.dispatchEvent(show)) event.preventDefault();
    });
    return link;
  }

  function evidenceList(rows, scope) {
    const list = document.createElement('ul');
    list.className = 'inv-facts';
    for (const row of rows) {
      const item = document.createElement('li');
      item.append(sourceLink(row, scope), node('p', row.text));
      list.append(item);
    }
    return list;
  }

  function coverageText(coverage) {
    if (!coverage) return '';
    return [coverage.matchedFiles + ' matching files', coverage.inspectedSources + ' files read', ...(coverage.notes || [])].join(' · ');
  }

  function open(scope) {
    if (!scope || scope.release == null || scope.generation == null) return;
    if (current?.release === scope.release && current.generation === scope.generation && !current.stale()) {
      current.reveal(scope);
      return;
    }
    current?.destroy();
    let opener = document.activeElement;
    const attachments = new Map();
    let context;
    scope = { ...scope };
    const dialog = document.createElement('dialog');
    dialog.id = 'ifs-investigation';
    dialog.setAttribute('aria-labelledby', 'ifs-investigation-title');
    dialog.innerHTML = `
      <header class="inv-head"><div><h2 id="ifs-investigation-title">Ask AI</h2><p data-inv="scope"></p></div>
        <div class="inv-head-actions">
          <button type="button" class="btn soft" data-inv="reset" hidden>New chat</button>
          <button type="button" class="btn soft" data-inv="close" aria-label="Close investigation">Close</button>
        </div>
      </header>
      <div class="inv-body">
        <div class="inv-setup">
          <div class="inv-provider"><strong data-inv="provider"></strong>
            <a data-inv="settings" target="_blank" rel="noopener">Change provider</a></div>
          <p data-inv="disclosure"></p>
        </div>
        <section data-inv="picker" class="inv-picker" hidden>
          <label>Find a file or folder<input type="search" data-inv="find" placeholder="File name or folder path" maxlength="300"></label>
          <p data-inv="findStatus" role="status" aria-live="polite"></p>
          <ul data-inv="matches"></ul>
        </section>
        <p class="inv-empty" data-inv="empty">Ask about this repository, or add a file or folder to start from.</p>
        <div data-inv="turns" class="inv-turns" aria-label="Conversation"></div>
        <details data-inv="handoff" class="inv-handoff"><summary>Continue in Codex or Claude</summary>
          <p>Review what you want to take into your own coding session.</p>
          <p data-inv="bridge"></p>
          <button type="button" class="btn soft" data-inv="prepare">Prepare context</button>
          <div data-inv="review" hidden><label>Handoff context<textarea rows="7" spellcheck="false" data-inv="context"></textarea></label>
            <button type="button" class="btn soft" data-inv="copy">Copy reviewed context</button></div>
        </details>
      </div>
      <form class="inv-compose">
        <div class="inv-attachments" data-inv="attachments" aria-label="Chat context"></div>
        <label><span class="inv-visually-hidden">Your question</span>
          <textarea rows="3" maxlength="1200" required data-inv="question" placeholder="Ask about this repository…"></textarea>
        </label>
        <div class="inv-actions">
          <button type="button" class="btn soft" data-inv="attach" aria-expanded="false">+ Add context</button>
          <button type="submit" class="btn primary" data-inv="send" disabled>Ask</button>
          <button type="button" class="btn soft" data-inv="cancel" hidden>Cancel</button>
          <button type="button" class="btn soft" data-inv="retry" hidden>Retry</button>
        </div>
        <p role="status" data-inv="status"></p>
      </form>`;
    document.body.append(dialog);
    const ui = Object.fromEntries([...dialog.querySelectorAll('[data-inv]')].map(el => [el.dataset.inv, el]));
    const history = [];
    const tickets = new Set();
    const session = { release: scope.release, generation: scope.generation, reveal, hide, destroy, stale: () => stale };
    const lifetime = new AbortController();
    const narrow = matchMedia('(max-width: 600px)');
    let pending, info, lastQuestion = '', stale = false, searchRequest, searchTimer, folder, reviewRevision = 0;
    current = session;

    function hide() {
      if (!dialog.open) return;
      dialog.close();
      document.body.classList.remove('ifs-chat-open');
      if (opener?.isConnected && !dialog.contains(opener)) opener.focus({ preventScroll: true });
    }
    function destroy() {
      lifetime.abort();
      pending?.abort();
      stopSearch();
      hide();
      if (current === session) current = null;
      dialog.remove();
    }
    function reveal(selection) {
      if (!dialog.contains(document.activeElement)) opener = document.activeElement;
      if (keys.slice(2).some(key => selection[key] != null && selection[key] !== '')) {
        context = { ...selection };
        renderAttachments();
        clearReview();
      }
      if (selection.question && !ui.question.value.trim()) ui.question.value = selection.question.slice(0, 1200);
      if (!dialog.open) {
        showDialog();
        document.body.classList.add('ifs-chat-open');
      }
      ui.question.focus({ preventScroll: true });
    }
    function showDialog() {
      if (narrow.matches) dialog.showModal();
      else dialog.show();
    }
    function clearReview() {
      reviewRevision++;
      ui.review.hidden = true;
      ui.context.value = '';
    }
    function selectedScope() {
      const result = { release: scope.release, generation: scope.generation, ...context };
      if (attachments.size) result.files = [...attachments.keys()].join(',');
      if (folder) result.folder = folder;
      return result;
    }
    function renderAttachments() {
      ui.attachments.replaceChildren();
      function chip(label, remove, title) {
        const entry = node('span', '', 'inv-chip');
        const text = node('span', label);
        text.title = title || label;
        const button = node('button', '×');
        button.type = 'button';
        button.setAttribute('aria-label', 'Remove ' + label);
        button.onclick = () => { remove(); renderAttachments(); clearReview(); ui.question.focus(); };
        entry.append(text, button);
        ui.attachments.append(entry);
      }
      if (context?.label) chip(context.label, () => { context = undefined; }, context.path);
      if (folder) chip(folder + '/', () => { folder = undefined; });
      for (const [id, file] of attachments) chip(file.path.split('/').at(-1), () => attachments.delete(id), file.layer + ' · ' + file.path);
      ui.question.placeholder = history.length ? 'Ask a follow-up…' : context || attachments.size || folder
        ? 'Ask about your selection…' : 'Ask about this repository…';
    }
    function stopSearch() {
      clearTimeout(searchTimer);
      searchRequest?.abort();
    }
    function showPicker(show) {
      stopSearch();
      ui.picker.hidden = !show;
      ui.attach.setAttribute('aria-expanded', String(show));
      if (show) ui.find.focus();
    }
    function search() {
      stopSearch();
      ui.matches.replaceChildren();
      const q = ui.find.value.trim().replaceAll('\\', '/').replace(/\/$/, '');
      if (q.length < 2) {
        ui.findStatus.textContent = 'Type at least two characters.';
        return;
      }
      const controller = new AbortController();
      searchRequest = controller;
      ui.findStatus.textContent = 'Looking for files…';
      searchTimer = setTimeout(async () => {
        try {
          const data = await json('/api/search?' + new URLSearchParams({ release: scope.release, q, limit: 8, folders: '1' }), { signal: controller.signal });
          if (controller.signal.aborted || ui.picker.hidden) return;
          function option(label, meta, pick) {
            const li = node('li', '');
            const button = node('button', label, 'btn soft');
            button.type = 'button';
            button.append(node('small', meta));
            button.onclick = () => {
              if (pick() === false) return;
              renderAttachments(); clearReview(); showPicker(false); ui.find.value = ''; ui.matches.replaceChildren(); ui.findStatus.textContent = '';
              ui.question.focus();
            };
            li.append(button);
            ui.matches.append(li);
          }
          for (const match of data.folders) option(match, 'Folder', () => {
            folder = match;
          });
          for (const file of data.items) option(file.path.split('/').at(-1), file.layer + ' · ' + file.path, () => {
            if (file.id === context?.id) {
              ui.findStatus.textContent = 'This file is already in the chat.';
              return false;
            }
            if (attachments.size >= 4 && !attachments.has(file.id)) {
              ui.findStatus.textContent = 'Remove a file before adding another.';
              return false;
            }
            attachments.set(file.id, file);
          });
          ui.findStatus.textContent = data.items.length ? 'Choose what to add to this chat.' : 'No matching files or folders.';
        } catch (error) {
          if (!controller.signal.aborted) ui.findStatus.textContent = error.message;
        }
      }, 180);
    }
    function renderControls() {
      ui.send.disabled = !info || Boolean(pending) || stale;
      ui.prepare.disabled = ui.send.disabled;
      ui.cancel.hidden = !pending;
      ui.attach.disabled = !info || Boolean(pending) || stale;
      ui.reset.disabled = Boolean(pending) || stale;
      ui.question.readOnly = Boolean(pending) || stale;
    }
    function invalidate() {
      stale = true;
      pending?.abort();
      history.length = 0; tickets.clear();
      ui.turns.replaceChildren();
      attachments.clear();
      context = undefined;
      folder = undefined;
      showPicker(false);
      renderAttachments();
      clearReview();
      ui.status.textContent = 'The repository changed. Reopen Ask AI to start a new chat.';
      renderControls();
    }
    function updateInfo(data) {
      if (Number(scope.generation) !== data.generation || !data.releases[scope.release]) { invalidate(); return false; }
      const changed = info && info.aiRevision !== data.aiRevision;
      info = data;
      const release = data.releases[scope.release];
      ui.scope.textContent = release.label + ' · ' + release.layers.join(' + ');
      ui.bridge.textContent = data.aiLocalOnly ? 'Copy into your own session.' :
        'For live repository lookups, connect ifs/assistant-mcp.mjs using --port ' + location.port + '.';
      ui.provider.textContent = data.aiProvider ? aiDestination(data.aiProvider) : 'No AI provider selected';
      ui.settings.textContent = data.aiProvider ? 'Change provider' : 'Choose provider';
      ui.disclosure.textContent = data.aiProvider?.kind === 'local' ? 'Your questions and code excerpts go to this model on your PC.' :
        data.aiProvider ? 'Your questions and repository references go to this provider.' : 'Choose a provider for AI answers.';
      if (changed) {
        resetChat(false);
        ui.status.textContent = 'Provider changed. Your draft is ready to send.';
      }
      renderControls();
      return !changed;
    }
    function resetChat(clearDraft = true) {
      history.length = 0;
      tickets.clear();
      lastQuestion = '';
      ui.turns.replaceChildren();
      ui.empty.hidden = false;
      ui.reset.hidden = true;
      if (clearDraft) {
        ui.question.value = '';
        attachments.clear();
        context = folder = undefined;
        showPicker(false);
      }
      clearReview();
      renderAttachments();
    }
    async function initialize() {
      ui.retry.hidden = true;
      try {
        const data = await json('/api/state', { signal: lifetime.signal });
        if (current !== session || !updateInfo(data)) return;
        ui.status.textContent = '';
      } catch (error) {
        if (current !== session) return;
        ui.status.textContent = error.message;
        ui.retry.hidden = false;
      }
    }
    function addTurn(question, result, selection) {
      if (result.scope?.ticket) tickets.add(result.scope.ticket);
      const turn = document.createElement('section');
      turn.className = 'inv-turn';
      turn.append(node('h3', question), node('p', result.responseKind === 'model' ? aiDestination(info.aiProvider) : 'Repository results', 'inv-byline'),
        node('p', result.answer, 'inv-answer'));
      for (const key of result.citations?.cited || []) {
        const row = result.evidence?.find(item => item.ref === key);
        if (row) turn.append(sourceLink(row, selection));
      }
      if (result.citations?.note) turn.append(node('p', result.citations.note, 'inv-note'));
      if (result.evidence?.length > (result.citations?.cited?.length ?? 0)) {
        const details = document.createElement('details');
        details.append(node('summary', 'More sources'), evidenceList(result.evidence, selection));
        turn.append(details);
      }
      if (result.research?.queries?.length) {
        const details = document.createElement('details');
        details.append(node('summary', 'Repository searches'));
        for (const search of result.research.searches) {
          details.append(node('p', (search.mode === 'literal' ? 'Source text' : 'Repository') + ' · ' + search.query),
            node('p', coverageText(search), 'inv-note'));
        }
        turn.append(details);
      }
      ui.empty.hidden = true;
      ui.reset.hidden = false;
      ui.turns.append(turn);
      turn.scrollIntoView({ block: 'nearest' });
    }
    function handoff(question, selection) {
      const discussed = new Set([...tickets, selection.ticket].filter(Boolean));
      const earlier = [];
      for (let i = 0; i < history.length; i += 2) {
        if (i === history.length - 2 && history[i].content === question) continue;
        earlier.push('- ' + history[i].content, ...history[i + 1].locations);
      }
      const refs = new Set(history.at(-1)?.locations.map(line => '- ' + line.trim()) ?? []);
      for (const file of attachments.values()) refs.add('- ' + file.layer + ' · ' + file.path);
      if (selection.path) refs.add('- ' + selection.path + (selection.line ? ':' + selection.line : ''));
      for (const ref of selection.references ?? []) refs.add('- ' + ref);
      return ['Investigate this IFS repository.', 'Release: ' + info.releases[scope.release].label,
        'Selection: ' + (selection.label || 'Entire repository'), discussed.size ? 'Tickets: ' + [...discussed].join(', ') : undefined,
        selection.ref && 'Object reference: ' + selection.ref,
        selection.folder && 'Folder: ' + selection.folder,
        ...(earlier.length ? ['', 'Previously investigated', ...earlier] : []),
        ...(question ? ['', 'Question: ' + question] : []), ...(refs.size ? ['', 'File references', ...refs] : [])]
        .filter(line => line !== undefined).join('\n');
    }
    async function run() {
      if (pending || stale || !info) return;
      const question = ui.question.value.trim();
      if (!question) { ui.status.textContent = 'Enter a question.'; ui.question.focus(); return; }
      const selection = selectedScope();
      const action = new AbortController();
      pending = action;
      clearReview();
      renderControls();
      ui.status.textContent = 'Searching the repository…';
      try {
        const data = await json('/api/state', { signal: action.signal });
        if (current !== session || !updateInfo(data)) return;
        const result = await json(api('/api/investigate', selection), { method: 'POST', signal: action.signal,
          headers: { 'Content-Type': 'application/json', 'x-ifs-token': info.token },
          body: JSON.stringify({ question, history: history.map(({ role, content }) => ({ role, content })), providerRevision: info.aiRevision }) });
        if (current !== session || action.signal.aborted) return;
        const locations = result.evidence.filter(row => result.citations.cited.includes(row.ref) && relativePath(row))
          .slice(0, 8).map(row => '  ' + row.layer + ' · ' + relativePath(row) + ':' + row.line);
        history.push({ role: 'user', content: question }, { role: 'assistant', content: result.answer.slice(0, 4000), locations });
        if (history.length > 8) history.splice(0, 2);
        lastQuestion = question;
        addTurn(question, result, selection);
        ui.question.value = '';
        renderAttachments();
        ui.status.textContent = 'Answer ready.';
      } catch (error) {
        if (current === session && !action.signal.aborted) ui.status.textContent = error.message;
      } finally {
        if (pending === action) {
          pending = undefined;
          renderControls();
        }
      }
    }
    ui.settings.href = '/?' + new URLSearchParams({ view: 'assistant', settings: 'provider', release: scope.release });
    ui.close.addEventListener('click', hide);
    ui.reset.addEventListener('click', () => { resetChat(); ui.question.focus(); });
    ui.attach.addEventListener('click', () => showPicker(ui.picker.hidden));
    ui.find.addEventListener('input', search);
    dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (!ui.picker.hidden) { showPicker(false); ui.attach.focus(); }
      else hide();
    });
    narrow.addEventListener('change', () => {
      if (!dialog.open) return;
      const focus = dialog.contains(document.activeElement) ? document.activeElement : ui.question;
      dialog.close();
      showDialog();
      focus.focus({ preventScroll: true });
    }, { signal: lifetime.signal });
    dialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); run(); });
    ui.question.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); run(); }
    });
    ui.question.addEventListener('input', clearReview);
    ui.cancel.addEventListener('click', () => {
      pending?.abort();
      ui.status.textContent = 'Request cancelled.';
    });
    ui.retry.addEventListener('click', initialize);
    ui.prepare.addEventListener('click', async () => {
      const selection = selectedScope();
      const question = ui.question.value.trim() || lastQuestion;
      const revision = ++reviewRevision;
      if (!selection.path && selection.id !== undefined) {
        try {
          const query = new URLSearchParams({ release: scope.release, generation: scope.generation, id: selection.id, limit: 1 });
          const { file } = await json('/api/artifact?' + query, { signal: lifetime.signal });
          selection.path = file.layer + ' · ' + relativePath(file);
          selection.line = file.line;
        } catch { /* The selection label and existing citations are still available. */ }
      }
      if (current !== session || !dialog.open || stale || reviewRevision !== revision) return;
      ui.context.value = handoff(question, selection);
      ui.review.hidden = false;
      ui.context.focus();
      ui.status.textContent = 'Ready to review and copy.';
    });
    ui.copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(ui.context.value);
        ui.status.textContent = 'Context copied.';
      } catch {
        ui.context.focus(); ui.context.select();
        ui.status.textContent = 'Context selected. Use your clipboard shortcut to copy.';
      }
    });
    async function refreshProvider() {
      if (!info || stale || pending) return;
      try {
        const data = await json('/api/state', { signal: lifetime.signal });
        if (current === session && !pending) updateInfo(data);
      } catch { /* A submit always rechecks the destination before it sends the question. */ }
    }
    window.addEventListener('focus', refreshProvider, { signal: lifetime.signal });
    if (typeof BroadcastChannel === 'function') {
      const changes = new BroadcastChannel('ifs-ai-provider');
      changes.addEventListener('message', refreshProvider);
      lifetime.signal.addEventListener('abort', () => changes.close(), { once: true });
    }
    reveal(scope);
    initialize();
  }
  window.ifsInvestigation = { open, close: () => current?.destroy(), isOpen: () => document.getElementById('ifs-investigation')?.open === true };
})();
