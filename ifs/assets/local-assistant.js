'use strict';

function openAssistantSelection(selection, release) {
  state.assistantArtifact = { ...selection, originView: state.view, release, generation: state.generation };
  setView('assistant');
}

function openArtifactAssistant(file, release) {
  openAssistantSelection({ id: file.id, label: file.layer + ' · ' + file.path, scope: {} }, release);
}

function openObjectAssistant(item, release, execution = 'source') {
  if (!item.ref || item.ref.endsWith('/')) return openArtifactAssistant(item, release);
  openAssistantSelection({ id: item.id, label: item.kind + ' ' + item.name + ' · ' + item.layer + ' · ' + item.path + ' · L' + item.line,
    scope: { ref: item.ref, execution } }, release);
}

function openHistoryAssistant({ ticket, hits, total, release, generation, filters }) {
  if (generation !== state.generation || !hits.length) return;
  const locations = [...new Set(hits.slice(0, 12).map(hit => hit.id + ':' + hit.line))].join(',');
  openAssistantSelection({ id: hits[0].id, historyScope: { ...filters }, total, label: ticket ? 'Ticket ' + ticket : 'Selected change comments',
    scope: { locations, ticket } }, release);
}

async function restoreAssistant(id, release, generation) {
  const ref = initial.get('ref'), execution = initial.get('execution') || 'source', locations = initial.get('locations');
  const current = () => state.view === 'assistant' && state.generation === generation && state.release === release;
  if (locations) {
    const ticket = initial.get('ticket') || undefined;
    if (current()) openAssistantSelection({ id, label: ticket ? 'Ticket ' + ticket : 'Selected change comments', scope: { locations, ticket } }, release);
  } else if (ref) {
    const { item } = await request(url('/api/object', { ref, execution, limit: 0 }, release));
    if (current() && item.id === id) openObjectAssistant(item, release, execution);
  } else {
    const { file } = await request(url('/api/artifact', { id, limit: 1 }, release));
    if (current()) openArtifactAssistant(file, release);
  }
}

function modelSettings({ aiProvider: active, aiRevision: revision, aiLocalOnly, token }) {
  const group = el('details', undefined, 'tool-disclosure');
  group.open = initial.get('settings') === 'provider';
  group.append(el('summary', active ? 'Change AI provider' : 'Choose an AI provider'));
  const form = el('div', undefined, 'tool-form');
  const choices = Object.entries(aiProviderNames).filter(([kind]) => !aiLocalOnly || kind === 'local');
  const kind = choose('Provider', choices, active?.kind || 'local');
  function field(title, type, value = '') {
    const label = el('label', title), input = el('input');
    input.type = type; input.value = value; input.autocomplete = 'off'; label.append(input);
    return { label, input };
  }
  const globalPolicy = el('label', undefined, 'check'), allowGlobal = el('input');
  allowGlobal.type = 'checkbox';
  globalPolicy.append(allowGlobal, 'Include my global Codex instructions with questions sent to Codex.');
  const port = field('Local inference server port', 'number', active?.port || '8080');
  port.input.min = '1'; port.input.max = '65535'; port.input.required = true;
  const endpoint = field('API base URL', 'url', active?.baseUrl || '');
  endpoint.input.placeholder = 'https://inference.example/v1'; endpoint.input.required = true;
  const key = field('API key (optional, this session only)', 'password');
  const model = field('Model ID', 'text', active?.model || '');
  model.input.maxLength = 256; model.input.spellcheck = false;
  const available = choose('Discovered models', [], '');
  const hint = el('p'), feedback = el('p'); feedback.setAttribute('role', 'status');
  const actions = el('div', undefined, 'row-actions');
  let listSequence = 0, listing = false, busy = false, installed = {};
  const isCli = () => ['codex', 'claude'].includes(kind.input.value);
  const post = (action, params) => request('/api/ai-provider', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-ifs-token': token },
    body: JSON.stringify({ action, revision, kind: kind.input.value, ...params }) });
  function settings() {
    if (kind.input.value === 'local') return { port: Number(port.input.value) };
    if (kind.input.value === 'custom') return { baseUrl: endpoint.input.value.trim(), ...(key.input.value ? { apiKey: key.input.value } : {}) };
    if (kind.input.value === 'codex' && !globalPolicy.hidden && allowGlobal.checked) return { allowGlobalInstructions: true };
    return {};
  }
  function destinationValid() {
    if (kind.input.value === 'local') return port.input.reportValidity();
    if (kind.input.value === 'custom') return endpoint.input.reportValidity();
    return true;
  }
  function invalidateList() {
    listSequence++;
    listing = false;
    available.label.hidden = true; available.input.replaceChildren();
    list.disabled = busy; feedback.textContent = '';
  }
  const list = button('Find models', async () => {
    invalidateList();
    if (!destinationValid()) return;
    const sequence = listSequence;
    listing = true; renderControls(); feedback.textContent = 'Reading the model list…';
    try {
      const { models } = await post('list', settings());
      if (sequence !== listSequence) return;
      available.input.replaceChildren(...models.map(name => option(name)));
      available.label.hidden = !models.length;
      if (models.includes(model.input.value)) available.input.value = model.input.value;
      if (models.length && !model.input.value) model.input.value = available.input.value;
      feedback.textContent = models.length ? '' : 'No models were listed. Enter a model ID to continue.';
      if (models.length) available.input.focus();
    } catch (error) { if (sequence === listSequence) feedback.textContent = error.message; }
    finally { if (sequence === listSequence) { listing = false; renderControls(); } }
  });
  available.input.addEventListener('change', () => { model.input.value = available.input.value; });
  model.input.addEventListener('input', () => { available.input.value = model.input.value; });
  async function change(action) {
    if (busy) return;
    const id = model.input.value.trim();
    if (action === 'connect') {
      model.input.value = id;
      if (!destinationValid() || !model.input.reportValidity()) return;
    }
    busy = true; invalidateList(); renderControls();
    try {
      const update = await post(action, action === 'connect' ? { ...settings(), ...(id ? { model: id } : {}) } : {});
      key.input.value = '';
      Object.assign(state.info, update);
      if (typeof BroadcastChannel === 'function') {
        const changes = new BroadcastChannel('ifs-ai-provider');
        changes.postMessage('changed');
        changes.close();
      }
      if (group.isConnected && state.view === 'assistant') renderAssistant();
    } catch (error) {
      const selection = state.assistantArtifact;
      feedback.replaceChildren(error.message + ' ', anchor('Reopen provider settings', url('/', {
        view: 'assistant', settings: 'provider', ...(selection?.generation === state.generation && { id: selection.id, ...selection.scope })
      }, selection?.release ?? state.release), 'link'));
    }
    finally { busy = false; renderControls(); }
  }
  const connect = button('Use this provider', () => change('connect'), 'primary');
  const disconnect = button('Disconnect provider', () => change('disconnect'));
  function renderControls() {
    const selected = kind.input.value, cli = isCli();
    const missing = cli && installed[selected] === false;
    globalPolicy.hidden = selected !== 'codex' || installed.codexGlobalInstructions !== true;
    allowGlobal.disabled = busy;
    port.label.hidden = selected !== 'local'; endpoint.label.hidden = key.label.hidden = selected !== 'custom';
    list.hidden = cli; disconnect.hidden = !active;
    model.input.required = !cli; model.input.placeholder = cli ? 'Leave blank for the CLI default' : 'Enter or find a model ID';
    const stableHints = {
      local: 'Use the port of a running local server such as llama-server. Floorplan connects to 127.0.0.1.',
      custom: 'Use the base URL for chat completions. Find models sends the optional API key to that URL.',
      codex: 'Requests use the Codex CLI account and its configured service.',
      claude: 'Requests use your Claude Code CLI account. Administrator-enforced policies can still apply.'
    };
    hint.textContent = missing ? aiProviderNames[selected] + ' was not found. Install it and reopen these settings.' : stableHints[selected];
    for (const control of [kind.input, port.input, endpoint.input, key.input, model.input, available.input, disconnect]) control.disabled = busy;
    connect.disabled = busy || listing || (cli && !installed[selected]) || (!globalPolicy.hidden && !allowGlobal.checked);
    list.disabled = busy || listing;
  }
  allowGlobal.addEventListener('change', renderControls);
  kind.input.addEventListener('change', () => {
    allowGlobal.checked = false;
    invalidateList(); key.input.value = '';
    model.input.value = kind.input.value === active?.kind ? active.model || '' : '';
    renderControls();
  });
  for (const control of [port.input, endpoint.input, key.input]) control.addEventListener('input', () => {
    invalidateList();
    if (control === endpoint.input) key.input.value = '';
    renderControls();
  });
  group.addEventListener('toggle', async () => {
    if (!group.open || aiLocalOnly) return;
    try {
      installed = await request('/api/ai-providers', { headers: { 'x-ifs-token': token } });
      renderControls();
    } catch (error) { feedback.textContent = error.message; }
  });
  actions.append(connect, disconnect);
  form.append(kind.label, hint, globalPolicy, port.label, endpoint.label, key.label, list, available.label, model.label, actions, feedback);
  if (aiLocalOnly) form.prepend(el('p', 'This session is limited to a local inference server.'));
  group.append(form); invalidateList(); renderControls();
  return group;
}

function renderAssistant() {
  const box = el('div', undefined, 'trace assistant-view');
  const current = state.assistantArtifact;
  const selection = current?.generation === state.generation ? current : undefined;
  const release = selection?.release ?? state.release;
  const info = state.info;
  const settings = el('section', undefined, 'assistant-settings');
  settings.append(el('p', 'All Workbench views and maps in this session share one AI provider.'),
    el('p', info.aiProvider ? 'Session provider · ' + aiDestination(info.aiProvider) :
      'Using the local index. Choose a provider to generate an answer.'),
    modelSettings(info));
  const picker = indexPicker({ title: 'Source artifact', release, pick: openArtifactAssistant });
  $('results').replaceChildren(box);
  if (!selection) {
    box.append(el('h2', 'Ask about an indexed artifact'), el('p', 'Choose a file below or open a question from a ticket, declaration or routine. Map Ask starts with the current graph.'),
      settings, picker);
    return;
  }
  const header = el('header', undefined, 'assistant-heading'), output = el('div');
  const other = el('details', undefined, 'tool-disclosure');
  other.append(el('summary', 'Choose another artifact'), picker);
  box.append(header, settings, output, other);
  const { id, scope } = selection;
  const revision = state.generation;
  const locations = scope.locations?.split(',').length;
  if (selection.historyScope && scope.ticket) {
    header.append(button('Back to ticket comments', () => {
      state.contributorScope = { ...selection.historyScope, generation: revision, release };
      openChangeHistory(null, release, 'Find a comment', scope.ticket);
    }, 'link'));
  } else if (selection.originView === 'routine') {
    header.append(button('Back to PL/SQL trace', () => setView('routine'), 'link'));
  } else if (scope.ref) {
    header.append(button('Back to object', () => {
      state.objectExecution = scope.execution;
      setView('objects'); selectObject({ id, ref: scope.ref }, release);
    }, 'link'));
  } else if (!scope.locations) {
    header.append(button('Inspect source artifact', () => { setView('explore'); selectArtifact(id, release); }, 'link'));
  }
  header.append(el('h2', selection.label), el('p', [
    info.releases[release]?.label,
    locations ? (selection.total > locations ? fmt(locations) + ' of ' + fmt(selection.total) + ' matching comment locations · Different files are sampled first' :
      fmt(locations) + ' selected comment location' + (locations === 1 ? '' : 's')) + ' · Ticket IDs, authors and dates as written' :
      scope.ref ? (scope.execution === 'effective' ? 'Effective with Cust' : 'Source layer') + ' · Declaration and up to 12 direct relationships' :
        'Indexed artifact and related evidence'
  ].join(' · ')));
  request(url('/api/artifact-evidence', { id, ...scope }, release)).then(({ evidence }) => {
    if (!box.isConnected || revision !== state.generation) return;
    const group = el('details', undefined, 'tool-disclosure'); group.open = !info.aiProvider || Boolean(scope.locations);
    group.append(el('summary', 'Indexed evidence · ' + evidence.length));
    const rows = el('ul', undefined, 'detail-list');
    for (const e of evidence) rows.append(detailRow(el('span', '[' + e.ref + ']'), e.text,
      button(e.file + ' · L' + e.line, () => showSource(e.artifact, e.line, release, revision), 'link')));
    group.append(rows);
    if (info.aiProvider) output.append(askPanel(id, release, true, info, scope));
    output.append(group);
    if (!scope.locations) output.append(anchor('Open impact map', url('/map', scope.ref ? scope : { id }, release)));
  }).catch(error => { if (box.isConnected) output.textContent = error.message; });
}
