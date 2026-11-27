'use strict';

function openArtifactAssistant(file, release) {
  state.assistantArtifact = { file, release, generation: state.generation };
  setView('assistant');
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
      if (group.isConnected && state.view === 'assistant') renderAssistant();
    } catch (error) {
      const selection = state.assistantArtifact;
      feedback.replaceChildren(error.message + ' ', anchor('Reopen provider settings', url('/', {
        view: 'assistant', settings: 'provider', id: selection?.generation === state.generation ? selection.file.id : undefined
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
  box.append(el('p', 'Choose any indexed artifact in this release to inspect its evidence or ask a question about it. In the map, Ask starts from the graph you are viewing.'),
    el('p', info.aiProvider ? 'Session provider · ' + aiDestination(info.aiProvider) :
      'Using the local index. Choose a provider to generate an answer.'),
    modelSettings(info), indexPicker({ title: 'Source artifact', release,
      selected: selection && [info.releases[release]?.label, selection.file.layer, selection.file.path].join(' · '),
      pick: openArtifactAssistant }));
  $('results').replaceChildren(box);
  if (!selection) return;
  const output = el('div'); box.append(output);
  const { file } = selection;
  const revision = state.generation;
  request(url('/api/artifact-evidence', { id: file.id }, release)).then(({ evidence }) => {
    if (!box.isConnected || revision !== state.generation) return;
    const group = el('details', undefined, 'tool-disclosure'); group.open = !info.aiProvider;
    group.append(el('summary', 'Indexed evidence · ' + evidence.length));
    const rows = el('ul', undefined, 'detail-list');
    for (const e of evidence) rows.append(detailRow(el('span', '[' + e.ref + ']'), e.text,
      button('L' + e.line, () => showSource(e.artifact, e.line, release, revision), 'link')));
    group.append(rows);
    if (info.aiProvider) output.append(askPanel(file.id, release, true, info));
    output.append(group, anchor('Open impact map', url('/map', { id: file.id }, release)));
  }).catch(error => { if (box.isConnected) output.textContent = error.message; });
}
