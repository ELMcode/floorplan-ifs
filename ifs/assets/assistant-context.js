'use strict';

(() => {
  const scopeKeys = ['release', 'generation', 'id', 'ref', 'execution', 'component', 'ticket', 'locations', 'layer', 'line'];
  const limit = 50;
  const indexNotice = 'Floorplan’s index can omit dependencies or callers. Verify the locations against the source.';
  let current;

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function layerName(layer) {
    const name = String(layer || '');
    return name ? name[0].toUpperCase() + name.slice(1).toLowerCase() : '';
  }

  function locationText(location) {
    const line = location.line > 0 ? ':' + location.line : '';
    return [layerName(location.layer), location.path + line, location.label].filter(Boolean).join(' · ');
  }

  function heading(group) {
    const selection = group.data?.selection;
    const release = selection?.releaseLabel || (group.scope.release == null ? '' : 'Release ' + group.scope.release);
    return [...new Set([group.scope.label, release].filter(Boolean))].join(' · ') || 'Active selection';
  }

  function contextLines(group, directions) {
    const { selection, anchors } = group.data;
    const lines = [heading(group)];
    const details = [selection.label, selection.component, selection.ticket]
      .filter(value => value && value !== group.scope.label && value !== selection.releaseLabel);
    if (details.length) lines.push('Selection: ' + [...new Set(details)].join(' · '));
    if (selection.artifactCount != null) lines.push('Indexed scope: ' + quantity(selection.artifactCount, 'artifact') +
      ' across ' + quantity(selection.componentCount, 'component') + '.');
    const roots = group.roots.filter(root => root.input.checked);
    if (roots.length) lines.push('', 'Git repository paths', ...roots.map(root => '- ' + layerName(root.layer) + ': ' + root.path));
    if (anchors.length) lines.push('', 'Selected locations (relative to the layer root)', ...anchors.map(anchor => '- ' + locationText(anchor)));
    for (const direction of selection.kind === 'ticket' || !group.total ? [] : directions) {
      const matches = group.references.filter(reference => reference.direction === direction);
      lines.push('', direction === 'incoming' ? 'Indexed incoming references (callers)' : 'Indexed outgoing references (dependencies)');
      if (!matches.length) lines.push('- ' + (group.partial ? 'None in the loaded pages.' : 'None found in the index.'));
      for (const reference of matches) {
        lines.push('- ' + locationText(reference) + (reference.related ? ' → ' + locationText(reference.related) : ''));
      }
    }
    if (group.loaded < group.total && (selection.kind === 'ticket' || directions.length)) lines.push('', coverageText(group));
    if (group.data.coverage?.note) lines.push('', group.data.coverage.note);
    return lines.join('\n');
  }

  function buildText(groups, question, directions, widerSearch, comparisonLabel) {
    const hasRoots = groups.some(group => group.roots.some(root => root.input.checked));
    const hasLocations = groups.some(group => group.data.anchors.length || group.references.some(reference => directions.includes(reference.direction)));
    const start = hasLocations ? 'Start with the Floorplan file and line references below.' : 'Use the Floorplan selection below.';
    const instruction = widerSearch && hasRoots
      ? start + ' Explore the listed Git repositories for relevant files, dependencies, and callers.'
      : start + ' Keep the review focused on the listed references. If a source is needed, ask for its location.';
    const sections = ['IFS Cloud source context from Floorplan', instruction + ' ' + indexNotice];
    if (comparisonLabel) sections.splice(1, 0, comparisonLabel);
    if (question.trim()) sections.splice(1, 0, 'Question\n' + question.trim());
    return sections.concat(groups.map(group => contextLines(group, directions))).join('\n\n');
  }

  function endpoint(scope, offset) {
    const params = new URLSearchParams({ offset, limit });
    for (const key of scopeKeys) {
      const value = scope[key];
      if (value == null || value === '') continue;
      params.set(key, Array.isArray(value) ? value.join(',') : value);
    }
    return '/api/assistant-context?' + params;
  }

  async function getPage(scope, offset, signal) {
    const response = await fetch(endpoint(scope, offset), { cache: 'no-store', signal });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(data?.error || 'Context could not be loaded (HTTP ' + response.status + ').'), { status: response.status });
    if (!data?.selection) throw new Error('The response did not contain selection context.');
    return data;
  }

  function quantity(count, word) {
    return count + ' ' + word + (count === 1 ? '' : 's');
  }

  function coverageText(group) {
    const ticket = group.data?.selection.kind === 'ticket';
    const word = ticket ? 'ticket location' : 'indexed reference';
    if (group.loaded < group.total) return group.loaded + ' of ' + quantity(group.total, word) + ' loaded' + (ticket ? '.' : ' across both directions.');
    return group.total ? quantity(group.total, word) + '.' : 'No ' + word + 's found in the index.';
  }

  function createGroup(scope, index) {
    const root = node('section', '', 'ac-group');
    const title = node('h3', heading({ scope }));
    const selection = node('p', '', 'ac-selection');
    const paths = node('div', '', 'ac-paths');
    const coverage = node('p', '', 'ac-coverage');
    coverage.setAttribute('role', 'status');
    coverage.tabIndex = -1;
    const more = node('button', 'Load more references', 'btn soft');
    more.type = 'button';
    coverage.id = 'ac-coverage-' + index;
    more.setAttribute('aria-describedby', coverage.id);
    more.hidden = true;
    root.append(title, selection, paths, coverage, more);
    return {
      scope, index, root, title, selection, paths, coverage, more, roots: [], references: [],
      data: null, loading: false, total: 0, loaded: 0, nextOffset: 0, partial: false, stale: false, error: ''
    };
  }

  function addRoots(group, seenRoots, refresh) {
    const roots = group.data.roots ?? [];
    const release = group.data.selection.release ?? group.scope.release ?? group.data.selection.releaseLabel;
    roots.forEach((root, index) => {
      const key = JSON.stringify([release, root.layer, root.path]);
      if (seenRoots.has(key)) return;
      seenRoots.add(key);
      const input = node('input');
      input.type = 'checkbox';
      input.checked = true;
      const layer = node('strong', layerName(root.layer));
      const path = node('code', root.path);
      const label = node('label', '', 'ac-path');
      layer.id = 'ac-layer-' + group.index + '-' + index;
      path.id = 'ac-path-' + group.index + '-' + index;
      input.setAttribute('aria-labelledby', layer.id);
      input.setAttribute('aria-describedby', path.id);
      input.addEventListener('change', refresh);
      label.append(input, layer, path);
      group.paths.append(label);
      group.roots.push({ ...root, input });
    });
    if (!roots.length) group.paths.append(node('p', 'No repository paths are configured for this selection.'));
  }

  function showGroup(group) {
    group.title.textContent = heading(group);
    const { selection, anchors } = group.data || {};
    if (selection) {
      const count = anchors.length;
      const locations = count ? count + (count === 1 ? ' location' : ' locations') : '';
      const scope = selection.label === group.scope.label ? '' : selection.label;
      group.selection.textContent = [scope, locations].filter(Boolean).join(' · ');
    }
    const { error, loading, data, coverage, more, nextOffset } = group;
    const items = data?.selection.kind === 'ticket' ? 'locations' : 'references';
    if (loading) coverage.textContent = data ? 'Loading more ' + items + '…' : 'Loading selection…';
    else if (error) coverage.textContent = error;
    else coverage.textContent = [coverageText(group), data?.coverage?.note].filter(Boolean).join(' ');
    coverage.classList.toggle('ac-error', Boolean(error));
    const hideMore = group.stale || (data ? nextOffset == null : !error);
    if (hideMore && document.activeElement === more) coverage.focus();
    more.hidden = hideMore;
    more.setAttribute('aria-disabled', String(loading));
    if (!data) more.textContent = 'Retry';
    else more.textContent = error ? 'Retry loading ' + items : 'Load more ' + items;
  }

  async function copyPreview(preview, button) {
    const value = preview.value;
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      if (!preview.isConnected || preview.value !== value) return false;
      preview.focus();
      preview.select();
      try {
        if (document.execCommand('copy')) {
          button.focus();
          return true;
        }
      } catch { /* Keep the preview selected for keyboard or touch copy. */ }
      return false;
    }
  }

  function close() {
    current?.dispose();
  }

  function open(scope) {
    if (!scope) return;
    const scopes = scope.selections?.length
      ? scope.selections.map(selection => ({ release: scope.release, generation: scope.generation, ...selection }))
      : [scope];
    const opener = current?.opener ?? document.activeElement;
    close();
    const controller = new AbortController();
    const dialog = node('dialog');
    dialog.id = 'ifs-assistant-context';
    dialog.setAttribute('aria-labelledby', 'ac-title');
    dialog.innerHTML = `
      <header class="ac-header">
        <div><h2 id="ac-title">Copy context for an assistant</h2><p data-ac="subject">Paste references into the assistant you use for this repository.</p></div>
        <button type="button" class="btn" data-ac="close" autofocus>Close</button>
      </header>
      <div class="ac-main">
        <div class="ac-options">
          <div><label class="ac-field-label" for="ac-question">Question <span>(optional)</span></label>
          <textarea id="ac-question" data-ac="question" rows="2" placeholder="What would you like the assistant to investigate?"></textarea></div>
          <section aria-label="Git repository paths">
            <h3 class="ac-field-label">Git repository paths</h3>
            <p class="ac-hint">Choose which absolute paths to include. File references are listed separately.</p>
            <div class="ac-groups" data-ac="groups"></div>
          </section>
          <fieldset class="ac-fieldset">
            <legend class="ac-field-label">Include in the context</legend>
            <label class="ac-option"><input type="checkbox" data-ac="incoming" checked>Incoming references</label>
            <label class="ac-option"><input type="checkbox" data-ac="outgoing" checked>Outgoing references</label>
            <label class="ac-option"><input type="checkbox" data-ac="wider" checked>Explore selected repositories</label>
            <p class="ac-hint">The Floorplan index can omit dependencies or callers. Verify references in Git.</p>
          </fieldset>
        </div>
        <div class="ac-preview">
          <label for="ac-text" class="ac-field-label">Clipboard preview</label>
          <textarea id="ac-text" data-ac="preview" readonly spellcheck="false" placeholder="Loading selection context…"></textarea>
        </div>
      </div>
      <footer class="ac-footer">
        <p class="ac-feedback" data-ac="feedback" role="status"></p>
        <button type="button" class="btn primary" data-ac="copy" disabled>Copy context</button>
      </footer>`;
    const find = name => dialog.querySelector('[data-ac="' + name + '"]');
    const preview = find('preview');
    const question = find('question');
    const copy = find('copy');
    const feedback = find('feedback');
    const groups = scopes.map(createGroup);
    let rootsReady = false;
    const session = { opener, dispose: () => {
      if (controller.signal.aborted) return;
      controller.abort();
      if (current === session) current = null;
      if (dialog.open) dialog.close();
      dialog.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    } };

    function refresh() {
      const directions = ['incoming', 'outgoing'].filter(direction => find(direction).checked);
      const ready = groups.every(group => group.data && !group.stale);
      if (ready && !rootsReady) {
        const seenRoots = new Set();
        for (const group of groups) addRoots(group, seenRoots, refresh);
        rootsReady = true;
      }
      const wider = find('wider');
      wider.disabled = ready && !groups.some(group => group.roots.some(root => root.input.checked));
      const value = ready ? buildText(groups, question.value, directions, wider.checked, groups.length > 1 && scope.label) : '';
      if (preview.value !== value) preview.value = value;
      preview.placeholder = groups.some(group => group.error && (!group.data || group.stale))
        ? 'Resolve the selection error to preview the full context.' : 'Loading selection context…';
      copy.disabled = !ready;
      feedback.textContent = '';
    }

    async function load(group) {
      if (group.loading || group.nextOffset == null) return;
      group.loading = true;
      group.error = '';
      showGroup(group);
      try {
        const offset = group.nextOffset;
        const data = await getPage(group.scope, offset, controller.signal);
        if (controller.signal.aborted) return;
        const ticket = data.selection.kind === 'ticket';
        if (!group.data) group.data = { ...data, anchors: ticket ? [] : data.anchors ?? [] };
        const entries = ticket ? group.data.anchors : group.references;
        const page = (ticket ? data.anchors : data.references) ?? [];
        entries.push(...page);
        const coverage = data.coverage ?? {};
        group.data.coverage = coverage;
        group.loaded = entries.length;
        group.total = coverage.total ?? group.loaded;
        group.partial = group.loaded < group.total || Boolean(coverage.truncated);
        const nextOffset = coverage.nextOffset ?? (group.loaded < group.total && page.length ? offset + page.length : null);
        group.nextOffset = nextOffset > offset ? nextOffset : null;
      } catch (error) {
        if (!controller.signal.aborted) {
          group.error = error.message;
          group.stale = error.status === 409;
        }
      } finally {
        if (!controller.signal.aborted) {
          group.loading = false;
          showGroup(group);
          refresh();
        }
      }
    }

    if (scope.label && scopes.length > 1) find('subject').textContent = scope.label;
    question.value = scope.question ?? '';
    question.addEventListener('input', refresh);
    for (const option of ['incoming', 'outgoing', 'wider']) find(option).addEventListener('change', refresh);
    for (const group of groups) group.more.addEventListener('click', () => load(group));
    find('groups').append(...groups.map(group => group.root));
    find('close').addEventListener('click', close);
    dialog.addEventListener('close', session.dispose);
    copy.addEventListener('click', async () => {
      const value = preview.value;
      const copied = await copyPreview(preview, copy);
      if (!controller.signal.aborted && preview.value === value) {
        feedback.textContent = copied ? 'Context copied.' : 'Select Copy from the menu or press Ctrl+C (⌘C on Mac).';
      }
    });
    current = session;
    document.body.append(dialog);
    dialog.showModal();
    for (const group of groups) load(group);
  }

  window.ifsAssistantContext = { open, close };
})();
