'use strict';

(() => {
  const scopeKeys = ['release', 'generation', 'id', 'ref', 'execution', 'component', 'ticket', 'locations', 'layer', 'line'];
  const indexNotice = 'Floorplan’s index can omit dependencies or callers. Verify the locations against the source.';
  const countFormat = new Intl.NumberFormat('en-US');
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
    const { selection, anchors, references, coverage } = group.data;
    const lines = [heading(group)];
    const details = [selection.label, selection.component, selection.ticket]
      .filter(value => value && value !== group.scope.label && value !== selection.releaseLabel);
    if (details.length) lines.push('Selection: ' + [...new Set(details)].join(' · '));
    if (selection.artifactCount != null) lines.push('Indexed scope: ' + quantity(selection.artifactCount, 'artifact') +
      ' across ' + quantity(selection.componentCount, 'component') + '.');
    const roots = group.roots.filter(root => root.input.checked);
    if (roots.length) lines.push('', 'Git repository paths', ...roots.map(root => '- ' + layerName(root.layer) + ': ' + root.path));
    if (anchors.length) lines.push('', 'Selected locations (relative to the layer root)', ...anchors.map(anchor => '- ' + locationText(anchor)));
    if (selection.kind === 'ticket' && anchors.length < coverage.total) lines.push('', coverageText(group, directions));
    for (const direction of directions) {
      const matches = references.filter(reference => reference.direction === direction);
      if (!matches.length) continue;
      const label = direction === 'incoming' ? 'Indexed incoming references (callers)' : 'Indexed outgoing references (dependencies)';
      const total = coverage.byDirection[direction];
      lines.push('', label + (matches.length < total ? ' · ' + countFormat.format(matches.length) + ' of ' + countFormat.format(total) + ' included' : ''));
      for (const reference of matches) {
        lines.push('- ' + locationText(reference) + (reference.related ? ' → ' + locationText(reference.related) : ''));
      }
    }
    if (coverage.note) lines.push('', coverage.note);
    return lines.join('\n');
  }

  function buildText(groups, question, directions, widerSearch, comparisonLabel) {
    const hasRoots = groups.some(group => group.roots.some(root => root.input.checked));
    const hasLocations = groups.some(group => group.data.anchors.length ||
      group.data.references.some(reference => directions.includes(reference.direction)));
    const start = hasLocations ? 'Start with the Floorplan file and line references below.' : 'Use the Floorplan selection below.';
    const instruction = widerSearch && hasRoots
      ? start + ' Explore the listed Git repositories for relevant files, dependencies, and callers.'
      : start + ' Keep the review focused on the listed references. If a source is needed, ask for its location.';
    const sections = ['IFS Cloud source context from Floorplan', instruction + ' ' + indexNotice];
    if (comparisonLabel) sections.splice(1, 0, comparisonLabel);
    if (question.trim()) sections.splice(1, 0, 'Question\n' + question.trim());
    return sections.concat(groups.map(group => contextLines(group, directions))).join('\n\n');
  }

  function endpoint(scope) {
    const params = new URLSearchParams({ brief: '1' });
    for (const key of scopeKeys) {
      const value = scope[key];
      if (value == null || value === '') continue;
      params.set(key, Array.isArray(value) ? value.join(',') : value);
    }
    return '/api/assistant-context?' + params;
  }

  async function getContext(scope, signal) {
    const response = await fetch(endpoint(scope), { cache: 'no-store', signal });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(data?.error || 'Context could not be loaded (HTTP ' + response.status + ').'), { status: response.status });
    if (!data?.selection) throw new Error('The response did not contain selection context.');
    return data;
  }

  function quantity(count, word) {
    return countFormat.format(count) + ' ' + word + (count === 1 ? '' : 's');
  }

  function coverageText(group, directions) {
    const { selection, anchors, references, coverage } = group.data;
    const ticket = selection.kind === 'ticket';
    const included = ticket ? anchors.length : references.filter(reference => directions.includes(reference.direction)).length;
    const total = ticket ? coverage.total : directions.reduce((sum, direction) => sum + coverage.byDirection[direction], 0);
    if (!total) return '';
    const word = ticket ? 'ticket location' : 'indexed reference';
    return (included < total ? countFormat.format(included) + ' of ' : '') + quantity(total, word) + ' in the preview.';
  }

  function createGroup(scope, index) {
    const root = node('section', '', 'ac-group');
    const title = node('h3', heading({ scope }));
    title.tabIndex = -1;
    const selection = node('p', '', 'ac-selection');
    const paths = node('div', '', 'ac-paths');
    const coverage = node('p', '', 'ac-coverage');
    coverage.setAttribute('role', 'status');
    coverage.tabIndex = -1;
    const retry = node('button', 'Retry', 'btn soft');
    retry.type = 'button';
    coverage.id = 'ac-coverage-' + index;
    retry.setAttribute('aria-describedby', coverage.id);
    retry.hidden = true;
    root.append(title, selection, paths, coverage, retry);
    return {
      scope, index, root, title, selection, paths, coverage, retry, roots: [],
      data: null, loading: false, stale: false, error: ''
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

  function showGroup(group, directions) {
    group.title.textContent = heading(group);
    const { selection, anchors } = group.data || {};
    if (selection) {
      const count = anchors.length;
      const locations = count ? count + (count === 1 ? ' location' : ' locations') : '';
      const scope = selection.label === group.scope.label ? '' : selection.label;
      group.selection.textContent = [scope, locations].filter(Boolean).join(' · ');
    }
    const { error, loading, data, coverage, retry } = group;
    const status = loading ? 'Loading selection…' : error || (data ?
      [coverageText(group, directions), data.coverage.note].filter(Boolean).join(' ') : '');
    if (coverage.textContent !== status) coverage.textContent = status;
    coverage.classList.toggle('ac-error', Boolean(error));
    const hideRetry = group.stale || !error && !(loading && !retry.hidden);
    if (hideRetry && document.activeElement === retry) (status ? coverage : group.title).focus();
    retry.hidden = hideRetry;
    retry.setAttribute('aria-disabled', String(loading));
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
        <div><h2 id="ac-title">Copy context for AI</h2><p data-ac="subject">Paste the copied references into your preferred AI assistant.</p></div>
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
            <p class="ac-hint">Include a few indexed links to help your assistant get started.</p>
          </fieldset>
        </div>
        <div class="ac-preview">
          <label for="ac-text" class="ac-field-label">Clipboard preview</label>
          <textarea id="ac-text" data-ac="preview" readonly spellcheck="false" placeholder="Loading selection context…"></textarea>
        </div>
      </div>
      <footer class="ac-footer">
        <p class="ac-feedback" data-ac="feedback" role="status"></p>
        <button type="button" class="btn primary" data-ac="copy" disabled>Copy to clipboard</button>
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
      for (const group of groups) showGroup(group, directions);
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
      if (group.loading || group.data || group.stale) return;
      group.loading = true;
      group.error = '';
      refresh();
      try {
        const data = await getContext(group.scope, controller.signal);
        if (!controller.signal.aborted) group.data = data;
      } catch (error) {
        if (!controller.signal.aborted) {
          group.error = error.message;
          group.stale = error.status === 409;
        }
      } finally {
        if (!controller.signal.aborted) {
          group.loading = false;
          refresh();
        }
      }
    }

    if (scope.label && scopes.length > 1) find('subject').textContent = scope.label;
    question.value = scope.question ?? '';
    question.addEventListener('input', refresh);
    for (const option of ['incoming', 'outgoing', 'wider']) find(option).addEventListener('change', refresh);
    for (const group of groups) group.retry.addEventListener('click', () => load(group));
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
