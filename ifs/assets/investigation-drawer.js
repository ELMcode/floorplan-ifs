'use strict';

// The Workbench and served maps mount the same drawer over their current selection.
(() => {
  const keys = ['release', 'generation', 'id', 'ref', 'execution', 'ticket', 'locations', 'component', 'layer'];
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
    return [coverage.indexedFiles + ' files indexed', coverage.matchedFiles + ' matched',
      coverage.inspectedSources + ' sources inspected', ...(coverage.notes || [])].join(' · ');
  }

  function open(scope) {
    if (!scope || scope.release == null || scope.generation == null) return;
    const opener = current?.opener || document.activeElement;
    current?.close(false);
    const dialog = document.createElement('dialog');
    dialog.id = 'ifs-investigation';
    dialog.setAttribute('aria-labelledby', 'ifs-investigation-title');
    dialog.innerHTML = `
      <div class="inv-head"><h2 id="ifs-investigation-title">Repository investigation</h2>
        <button type="button" class="btn soft" data-inv="close" aria-label="Close investigation">Close</button></div>
      <div class="inv-body">
        <section class="inv-context"><h3 data-inv="label"></h3><p data-inv="scope"></p>
          <p>Questions search the indexed repository for this release.</p><p data-inv="selection" hidden></p></section>
        <div class="inv-provider"><strong data-inv="provider"></strong>
          <a data-inv="settings" target="_blank" rel="noopener">Provider settings</a></div>
        <details class="inv-evidence" data-inv="preview" hidden><summary data-inv="summary"></summary>
          <p data-inv="coverage"></p><div data-inv="facts"></div></details>
        <div data-inv="turns" class="inv-turns" aria-label="Conversation"></div>
        <details data-inv="handoff" class="inv-handoff"><summary>Continue in Codex or Claude</summary>
          <p>The draft includes your selection, recent questions and cited file locations. Review it before copying it into your own session with this repository open.</p>
          <p data-inv="bridge"></p>
          <button type="button" class="btn soft" data-inv="prepare">Prepare context</button>
          <div data-inv="review" hidden><label>Handoff context<textarea rows="7" spellcheck="false" data-inv="context"></textarea></label>
            <button type="button" class="btn soft" data-inv="copy">Copy reviewed context</button></div>
        </details>
      </div>
      <form class="inv-compose"><label>Your question<textarea rows="2" maxlength="1200" required data-inv="question"
        placeholder="Ask about code, tickets or dependencies…"></textarea></label>
        <p data-inv="disclosure"></p>
        <div class="inv-actions"><button type="submit" class="btn primary" data-inv="send" disabled>Ask</button>
          <button type="button" class="btn soft" data-inv="cancel" hidden>Cancel</button>
          <button type="button" class="btn soft" data-inv="retry" hidden>Retry</button>
          <span role="status" data-inv="status"></span></div></form>`;
    document.body.append(dialog);
    const ui = Object.fromEntries([...dialog.querySelectorAll('[data-inv]')].map(el => [el.dataset.inv, el]));
    const history = [];
    const tickets = new Set();
    const session = { opener, close };
    const lifetime = new AbortController();
    let pending, info, latest, lastQuestion = '', stale = false;
    current = session;

    function close(restore = true) {
      lifetime.abort();
      pending?.abort();
      if (current === session) current = null;
      if (dialog.open) dialog.close();
      dialog.remove();
      if (restore && opener?.isConnected) opener.focus({ preventScroll: true });
    }
    function renderControls() {
      ui.send.disabled = !info || Boolean(pending) || stale;
      ui.prepare.disabled = ui.send.disabled;
      ui.cancel.hidden = !pending;
      ui.question.readOnly = Boolean(pending) || stale;
    }
    function invalidate() {
      stale = true;
      pending?.abort();
      history.length = 0; tickets.clear();
      latest = null;
      ui.turns.replaceChildren();
      ui.preview.hidden = ui.review.hidden = true;
      ui.context.value = '';
      ui.status.textContent = 'The release index changed. Reopen the investigation from the current selection.';
      renderControls();
    }
    function updateInfo(data) {
      if (Number(scope.generation) !== data.generation || !data.releases[scope.release]) { invalidate(); return false; }
      const changed = info && info.aiRevision !== data.aiRevision;
      info = data;
      ui.scope.textContent = [data.releases[scope.release].label, scope.component, scope.layer,
        scope.execution === 'effective' ? 'Effective with Cust' : scope.execution === 'source' ? 'Source layer' : ''].filter(Boolean).join(' · ');
      ui.bridge.textContent = data.aiLocalOnly ? 'This local-only session supports manual copy. Live MCP lookup is disabled.' :
        'For live indexed lookups, connect ifs/assistant-mcp.mjs to your Codex or Claude session with --port ' + location.port + '.';
      ui.provider.textContent = data.aiProvider ? 'Provider · ' + aiDestination(data.aiProvider) : 'Local index · No AI provider connected';
      const shared = data.aiProvider?.kind === 'local' ? 'recent conversation and matching evidence including source excerpts' :
        'recent questions and matching indexed facts';
      ui.disclosure.textContent = data.aiProvider ? 'Ask sends your question, ' + shared + ' to ' +
        aiDestination(data.aiProvider) + '.' : 'Answers use indexed evidence on this computer.';
      if (changed) {
        history.length = 0; tickets.clear();
        ui.turns.replaceChildren();
        lastQuestion = '';
        ui.review.hidden = true;
        ui.context.value = '';
        ui.status.textContent = 'The session provider changed. Review the destination before asking again.';
      }
      renderControls();
      return !changed;
    }
    function showFacts(data) {
      latest = data;
      const rows = data.evidence || [];
      ui.summary.textContent = 'Indexed evidence · ' + rows.length;
      ui.coverage.textContent = coverageText(data.coverage);
      ui.facts.replaceChildren(rows.length ? evidenceList(rows, scope) : node('p', 'No matching source references.'));
      ui.preview.hidden = false;
    }
    async function initialize() {
      ui.retry.hidden = true;
      ui.status.textContent = 'Reading the local index…';
      try {
        const [data, preview] = await Promise.all([json('/api/state', { signal: lifetime.signal }),
          json(api('/api/investigation', scope), { signal: lifetime.signal })]);
        if (current !== session || !updateInfo(data)) return;
        showFacts(preview);
        ui.status.textContent = '';
      } catch (error) {
        if (current !== session) return;
        ui.status.textContent = error.message;
        ui.retry.hidden = false;
      }
    }
    function addTurn(question, result) {
      if (result.scope?.ticket) tickets.add(result.scope.ticket);
      const turn = document.createElement('section');
      turn.className = 'inv-turn';
      turn.append(node('h3', question), node('p', result.responseKind === 'model' ? aiDestination(info.aiProvider) : 'Local index', 'inv-byline'),
        node('p', result.answer, 'inv-answer'));
      for (const key of result.citations?.cited || []) {
        const row = result.evidence?.find(item => item.ref === key);
        if (row) turn.append(sourceLink(row, scope));
      }
      if (result.citations?.note) turn.append(node('p', result.citations.note, 'inv-note'));
      if (result.research?.queries?.length) {
        const details = document.createElement('details');
        details.append(node('summary', 'Repository searches'));
        for (const search of result.research.searches) {
          details.append(node('p', (search.mode === 'literal' ? 'Source text' : 'Index') + ' · ' + search.query),
            node('p', coverageText(search), 'inv-note'));
        }
        turn.append(details);
      }
      ui.turns.append(turn);
      turn.scrollIntoView({ block: 'nearest' });
    }
    function handoff(question, packet) {
      const discussed = new Set([...tickets, scope.ticket, packet.scope?.ticket].filter(Boolean));
      const refs = new Set();
      for (const item of packet.evidence) {
        const path = relativePath(item);
        if (path) refs.add('- [' + item.ref + '] ' + item.layer + ' · ' + path + ':' + item.line);
      }
      const earlier = [];
      for (let i = 0; i < history.length; i += 2) {
        if (i === history.length - 2 && history[i].content === question) continue;
        earlier.push('- ' + history[i].content, ...history[i + 1].locations);
      }
      return ['Investigate this IFS repository.', 'Release: ' + info.releases[scope.release].label,
        'Selection: ' + ui.label.textContent, discussed.size ? 'Tickets: ' + [...discussed].join(', ') : undefined,
        scope.ref && 'Object reference: ' + scope.ref, scope.execution && 'Resolution: ' + scope.execution,
        scope.component && 'Component: ' + scope.component, scope.layer && 'Layer: ' + scope.layer,
        ...(earlier.length ? ['', 'Previously investigated', ...earlier] : []),
        '', question ? 'Question: ' + question : undefined, '', 'Indexed references', ...refs,
        refs.size ? '' : 'No matching references.', 'Check the referenced files in this release and cite paths and lines in your answer.']
        .filter(line => line !== undefined && line !== null && line !== false).join('\n');
    }
    async function run(prepareOnly) {
      if (pending || stale || !info) return;
      const question = ui.question.value.trim() || (prepareOnly ? lastQuestion : '');
      if (!prepareOnly && !question) { ui.status.textContent = 'Enter a question.'; ui.question.focus(); return; }
      const action = new AbortController();
      pending = action;
      ui.review.hidden = true;
      ui.context.value = '';
      renderControls();
      ui.status.textContent = prepareOnly ? 'Preparing local references…' : 'Investigating…';
      try {
        const data = await json('/api/state', { signal: action.signal });
        if (current !== session || !updateInfo(data)) return;
        if (prepareOnly) {
          const preview = question === lastQuestion && latest ? latest : await json(api('/api/investigation', scope, question), { signal: action.signal });
          if (current !== session || action.signal.aborted) return;
          ui.context.value = handoff(question, preview);
          ui.review.hidden = false;
          ui.context.focus();
          ui.status.textContent = 'Review the context before copying.';
          return;
        }
        const result = await json(api('/api/investigate', scope), { method: 'POST', signal: action.signal,
          headers: { 'Content-Type': 'application/json', 'x-ifs-token': info.token },
          body: JSON.stringify({ question, history: history.map(({ role, content }) => ({ role, content })), providerRevision: info.aiRevision }) });
        if (current !== session || action.signal.aborted) return;
        const locations = result.evidence.filter(row => result.citations.cited.includes(row.ref) && relativePath(row))
          .slice(0, 8).map(row => '  ' + row.layer + ' · ' + relativePath(row) + ':' + row.line);
        history.push({ role: 'user', content: question }, { role: 'assistant', content: result.answer.slice(0, 4000), locations });
        if (history.length > 8) history.splice(0, 2);
        lastQuestion = question;
        ui.preview.open = false;
        showFacts(result);
        addTurn(question, result);
        ui.question.value = '';
        ui.question.placeholder = 'Ask a follow-up question…';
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
    ui.label.textContent = scope.label || (scope.ticket && 'Ticket ' + scope.ticket) || scope.ref || scope.component || 'Entire repository';
    ui.selection.hidden = !scope.selectionNote;
    ui.selection.textContent = scope.selectionNote || '';
    ui.question.value = String(scope.question || '').slice(0, 1200);
    ui.settings.href = '/?' + new URLSearchParams({ view: 'assistant', settings: 'provider', release: scope.release });
    ui.preview.open = Boolean(scope.ticket);
    ui.close.addEventListener('click', () => close());
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); run(false); });
    ui.question.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); run(false); }
    });
    ui.question.addEventListener('input', () => { ui.review.hidden = true; ui.context.value = ''; });
    ui.cancel.addEventListener('click', () => {
      pending?.abort();
      ui.status.textContent = 'Request cancelled.';
    });
    ui.retry.addEventListener('click', initialize);
    ui.prepare.addEventListener('click', () => run(true));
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
    window.addEventListener('popstate', () => close(), { signal: lifetime.signal });
    if (typeof BroadcastChannel === 'function') {
      const changes = new BroadcastChannel('ifs-ai-provider');
      changes.addEventListener('message', refreshProvider);
      lifetime.signal.addEventListener('abort', () => changes.close(), { once: true });
    }
    dialog.showModal();
    ui.question.focus({ preventScroll: true });
    initialize();
  }
  window.ifsInvestigation = { open, close: () => current?.close(), isOpen: () => Boolean(current) };
})();
