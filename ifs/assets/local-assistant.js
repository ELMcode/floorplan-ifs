'use strict';

function openArtifactAssistant(file, release) {
  state.assistantArtifact = { file, release, generation: state.generation };
  setView('assistant');
}

function modelSettings() {
  const active = state.info.localModel;
  const group = el('details', undefined, 'tool-disclosure');
  group.append(el('summary', active ? 'Change local model' : 'Connect a local model'));
  const form = el('div', undefined, 'tool-form');
  const port = el('input');
  port.type = 'number'; port.min = '1'; port.max = '65535'; port.value = String(active?.port || 8080);
  const label = el('label', 'Local inference server port'); label.append(port);
  const model = choose('Available local models', [], '');
  model.label.hidden = true;
  const feedback = el('p'); feedback.setAttribute('role', 'status');
  let serial = 0;
  const send = (action, params = {}) => request('/api/local-model?' + new URLSearchParams({ action, ...params }), {
    method: 'POST', headers: { 'x-ifs-token': state.info.token }
  });
  const apply = button('Use selected model', async () => {
    if (!model.input.value) return;
    apply.disabled = true;
    try { refresh(await send('connect', { port: port.value, model: model.input.value })); }
    catch (error) { feedback.textContent = error.message; }
    finally { apply.disabled = false; }
  }, 'primary');
  apply.hidden = true;
  function reset() { serial++; model.label.hidden = true; apply.hidden = true; feedback.textContent = ''; }
  port.addEventListener('input', reset);
  const list = button('Find local models', async () => {
    reset();
    if (!port.value || !port.reportValidity()) return;
    const n = serial;
    list.disabled = true;
    feedback.textContent = 'Reading models from 127.0.0.1…';
    try {
      const { models } = await send('list', { port: port.value });
      if (n !== serial) return;
      model.input.replaceChildren(...models.map(name => option(name)));
      if (models.includes(active?.model)) model.input.value = active.model;
      feedback.textContent = models.length ? '' : 'The service has no available models. Load a model and try again.';
      model.label.hidden = apply.hidden = !models.length;
      if (models.length) model.input.focus();
    } catch (error) { if (n === serial) feedback.textContent = error.message; }
    finally { list.disabled = false; }
  });
  function refresh({ localModel }) {
    state.info.localModel = localModel;
    state.info.localAi = Boolean(localModel);
    if (group.isConnected && state.view === 'assistant') renderAssistant();
  }
  form.append(el('p', 'Start a local inference server such as llama-server with a loaded model. This session uses its /v1/models and /v1/chat/completions endpoints on 127.0.0.1.'),
    label, list, model.label, apply, feedback);
  if (active) form.append(button('Disconnect model', async () => {
    try { refresh(await send('disconnect')); } catch (error) { feedback.textContent = error.message; }
  }));
  group.append(form); return group;
}

function renderAssistant() {
  const box = el('div', undefined, 'trace assistant-view');
  const current = state.assistantArtifact;
  const selection = current?.generation === state.generation ? current : undefined;
  const release = selection?.release ?? state.release;
  const active = state.info.localModel;
  box.append(el('p', active ? 'Local model · ' + active.model + ' · 127.0.0.1:' + active.port :
    'Index evidence is available. Connect a local model to ask questions about a file.'),
    modelSettings(), indexPicker({ title: 'Source artifact', release,
      selected: selection && [state.info.releases[release]?.label, selection.file.layer, selection.file.path].join(' · '),
      pick: openArtifactAssistant }));
  $('results').replaceChildren(box);
  if (!selection) return;
  const output = el('div'); box.append(output);
  const { file } = selection;
  const revision = state.generation;
  request(url('/api/artifact-evidence', { id: file.id }, release)).then(({ evidence }) => {
    if (!box.isConnected || revision !== state.generation) return;
    const group = el('details', undefined, 'tool-disclosure'); group.open = !active;
    group.append(el('summary', 'Indexed evidence · ' + evidence.length));
    const rows = el('ul', undefined, 'detail-list');
    for (const e of evidence) rows.append(detailRow(el('span', '[' + e.ref + ']'), e.text,
      button('L' + e.line, () => showSource(e.artifact, e.line, release, revision), 'link')));
    group.append(rows);
    if (active) output.append(el('p', 'Asking sends your question and these indexed facts to the selected local model.'), askPanel(file.id, release, true));
    output.append(group, anchor('Open impact map', url('/map', { id: file.id }, release)));
  }).catch(error => { if (box.isConnected) output.textContent = error.message; });
}
