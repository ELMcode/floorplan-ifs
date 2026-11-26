'use strict';

function oracleEvidencePanel(targets) {
  const panel = el('details', undefined, 'tool-disclosure');
  panel.append(el('summary', 'Check the deployed Oracle object'));
  const select = choose('Database object', targets.map((target, i) => [String(i), target.name + ' · ' + target.family]), '0');
  const owner = el('input');
  owner.value = 'IFSAPP';
  owner.maxLength = 128;
  const ownerLabel = el('label', 'Object owner');
  ownerLabel.append(owner);
  const fields = el('div', undefined, 'tool-fields');
  fields.append(select.label, ownerLabel);
  const prompt = el('p', 'Confirm the suggested object name. Run the SELECT in your existing read-only session and copy the METADATA_JSON value. Your database session determines the environment.');
  const query = el('textarea');
  query.readOnly = true;
  query.rows = 6;
  query.setAttribute('aria-label', 'Read-only Oracle query');
  const queryLabel = el('label', 'Read-only Oracle query');
  queryLabel.append(query);
  const input = el('textarea');
  input.rows = 4;
  input.maxLength = 131072;
  const inputLabel = el('label', 'METADATA_JSON result');
  inputLabel.append(input);
  const result = el('section', undefined, 'tool-result');
  result.setAttribute('aria-live', 'polite');
  function target() { return { ...targets[Number(select.input.value)], owner: owner.value.trim().toUpperCase() }; }
  const generate = async () => {
    result.replaceChildren();
    input.value = '';
    try {
      const { dictionaryQuery } = await import('/oracle-evidence.mjs');
      query.value = dictionaryQuery(target());
    } catch (error) { query.value = ''; result.textContent = error.message; }
  };
  select.input.addEventListener('change', generate);
  owner.addEventListener('input', generate);
  panel.addEventListener('toggle', () => { if (panel.open && !query.value) generate(); });
  const copy = button('Copy SELECT', async () => {
    if (!query.value) return;
    try { await navigator.clipboard.writeText(query.value); result.textContent = 'Query copied.'; }
    catch { query.focus(); query.select(); result.textContent = 'Press Ctrl+C to copy the selected query.'; }
  });
  function list(heading, rows) {
    const items = el('ul');
    rows.forEach(text => items.append(el('li', text)));
    result.append(el('h4', heading), items);
  }
  const inspect = button('Read result locally', async () => {
    result.replaceChildren();
    try {
      const { readDictionaryEvidence } = await import('/oracle-evidence.mjs');
      const current = target();
      const evidence = readDictionaryEvidence(input.value, current);
      result.append(el('h4', current.owner + '.' + current.name), el('p', 'Database observation · ' + evidence.observed));
      if (evidence.objects.length) list('Visible objects', evidence.objects.map(o => o.type + ' · ' + o.status));
      else result.append(el('p', 'No matching object is visible to this account. Check the owner, environment and dictionary access.'));
      if (evidence.diagnostics.length) list('Compiler diagnostics' + (evidence.moreDiagnostics ? ' · first 20' : ''),
        evidence.diagnostics.map(d => d.severity + ' ' + d.number + ' · ' + d.type + ' · compiled line ' + d.line + ', column ' + d.column));
      else result.append(el('p', 'No compiler diagnostics were returned for this object.'));
      if (evidence.dependencies.length) list('Direct dependencies visible to this account' + (evidence.moreDependencies ? ' · first 50' : ''),
        evidence.dependencies.map(d => d.sourceType + ' → ' + d.owner + '.' + d.name + ' · ' + d.type + (d.remote ? ' · database link' : '')));
      else result.append(el('p', 'No direct dependencies were returned for this account and object.'));
      result.append(el('p', 'Compiled lines refer to deployed Oracle code. Confirm the environment and release before comparing with local Core or Cust sources.'));
    } catch (error) { result.textContent = error.message; }
  });
  const form = el('div', undefined, 'tool-form');
  form.append(prompt, fields, queryLabel, copy, inputLabel, inspect, result);
  panel.append(form);
  return panel;
}
