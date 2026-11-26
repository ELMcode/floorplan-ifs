import { parseUpgradeReport } from './upgrade-import.mjs';
import { createConfigReportSection } from './config-reports.mjs';
import { guideRelease, toolsGuide } from './ifs-tools.mjs';

const types = {
  'build-place': ['Build Place impact', '.json', 'Choose the customization impact JSON exported by Release Update Studio.'],
  readiness: ['Studio readiness for Delivery Continuity', '.csv', 'Choose the CSV exported by the Developer Studio readiness test for the framework introduced in 25R2.'],
  api: ['API changes', '.xlsm,.xlsx', 'Choose an API Diff workbook from the IFS Developer Portal.']
};
let session;
const pages = new Map();

function node(tag, text, style) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (style) element.className = style;
  return element;
}
function action(text, callback, style = 'btn soft') {
  const button = node('button', text, style);
  button.type = 'button';
  button.addEventListener('click', callback);
  return button;
}
function label(text, input) {
  const wrapper = node('label', text);
  wrapper.append(input);
  return wrapper;
}
function disclosure(title) {
  const details = node('details');
  details.append(node('summary', title));
  return details;
}
function select(values) {
  const element = node('select');
  for (const [value, title] of values) element.add(new Option(title, value));
  return element;
}

function readText(bytes) {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
    bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error('The file must use UTF-8 or UTF-16 with a byte order mark.'); }
}

function localSourceButton(ctx, row) {
  const area = node('div', null, 'evidence-links');
  const locate = action('Find indexed source', async () => {
    locate.disabled = true;
    try {
      const query = new URLSearchParams({ generation: ctx.generation, release: ctx.release, path: row.file, component: row.component || '' });
      const response = await fetch('/api/report-source?' + query);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const choices = data.items.map(file => {
        const line = row.line && row.line <= file.lines ? row.line : 1;
        const title = file.layer + ' · ' + file.path + (line === row.line ? ' · L' + line : '');
        const group = node('div', null, 'evidence-sample');
        group.append(action(title, () => ctx.showSource(file.id, line, ctx.release), 'link'));
        if (row.line > file.lines) group.append(node('small', 'The reported line is beyond this indexed version. The link opens the file at its start.'));
        if (file.diagnosticCount) group.append(action('Inspect file · ' + file.diagnosticCount + ' local findings',
          () => ctx.selectArtifact(file.id, ctx.release), 'link'));
        if (file.riskCount) group.append(node('small', file.riskCount + ' local upgrade ' + (file.riskCount === 1 ? 'risk' : 'risks') + ' on this file'));
        for (const risk of file.upgradeRisks) group.append(action(risk.reason,
          () => ctx.openFinding('upgrade', risk.finding, ctx.release), 'link'));
        return group;
      });
      area.replaceChildren(node('small', !choices.length ? 'No matching indexed path in this release.' :
        data.total === 1 ? 'Indexed source' : 'Choose a source (' + data.total + ' paths, showing ' + choices.length + ').'), ...choices);
    } catch (error) { locate.disabled = false; area.append(node('span', error.message)); }
  }, 'link');
  area.append(locate);
  return area;
}

function rowList(rows, render, matches) {
  const section = node('div');
  const search = node('input');
  search.type = 'search';
  search.placeholder = 'Filter this report';
  search.setAttribute('aria-label', 'Filter this report');
  const list = node('div');
  const controls = node('div', null, 'evidence-links');
  const count = node('span');
  let offset = 0, filtered = rows;
  const prev = action('Previous', () => { offset -= 20; show(); });
  const next = action('Next', () => { offset += 20; show(); });
  function show() {
    list.replaceChildren(...filtered.slice(offset, offset + 20).map(render));
    count.textContent = filtered.length ? (offset + 1) + '–' + Math.min(offset + 20, filtered.length) + ' of ' + filtered.length : 'No matching entries';
    prev.disabled = offset === 0;
    next.disabled = offset + 20 >= filtered.length;
    prev.hidden = next.hidden = filtered.length <= 20;
  }
  search.addEventListener('input', () => {
    const term = search.value.trim().toLowerCase();
    filtered = term ? rows.filter(row => matches(row).toLowerCase().includes(term)) : rows;
    offset = 0;
    show();
  });
  controls.append(prev, count, next);
  section.append(search, controls, list);
  show();
  return section;
}

function impactEntry(ctx, row) {
  const entry = node('article', null, 'evidence-entry');
  entry.append(node('small', [row.severity, row.component, row.declaredType].filter(Boolean).join(' · ')),
    node('strong', row.title), node('p', row.detail));
  const identifiers = [row.identifier !== row.title && row.identifier, row.externalId].filter(Boolean);
  if (identifiers.length) entry.append(node('small', identifiers.join(' · ')));
  if (row.file) entry.append(node('code', row.file + (row.line ? ' · L' + row.line : '')), localSourceButton(ctx, row));
  return entry;
}
function apiEntry(ctx, match, release) {
  const entry = disclosure(match.api + ' · ' + match.rows + ' method rows');
  entry.className = 'evidence-entry';
  entry.append(node('p', match.endpointRows + ' rows match a directly declared entity set or page binding.'));
  if (match.partialRows) entry.append(node('small', match.partialRows + ' rows are from partially overlapping transitions.'));
  for (const source of match.sources) entry.append(action(source.path + ' · L' + source.line,
    () => ctx.showSource(source.id, source.line, release), 'link'));
  for (const example of match.examples) {
    const sample = node('div', null, 'evidence-sample');
    sample.append(node('strong', example.method + ' ' + example.path),
      node('small', [example.from + ' → ' + example.to, example.partial ? 'partial overlap' : '', example.sheet + ' · row ' + example.row, example.category].filter(Boolean).join(' · ')));
    if (example.details) sample.append(node('p', example.details));
    for (const source of example.evidence) sample.append(action(source.path + ' · L' + source.line,
      () => ctx.showSource(source.id, source.line, release), 'link'));
    entry.append(sample);
  }
  return entry;
}

export function evidenceWorkspace(ctx) {
  const key = ctx.info.token + '/' + ctx.generation;
  if (session !== key) { pages.clear(); session = key; }
  if (!pages.has(ctx.release)) pages.set(ctx.release, makeWorkspace(ctx));
  return pages.get(ctx.release);
}

function makeWorkspace(ctx) {
  const releaseName = ctx.info.releases[ctx.release].label;
  const edition = guideRelease(ctx.info.releases[ctx.release]);
  const root = node('div', null, 'evidence-workspace');
  const records = [];
  let active = null, deployed = null;
  const headline = node('p', 'Use official reports alongside the indexed sources for ' + releaseName + '. Reports stay in this workbench tab until reload or reindex.', 'evidence-intro');
  const navigation = node('div', null, 'evidence-links');
  if (ctx.info.comparison) navigation.append(action('Local upgrade risks', () => ctx.setView('changes'), 'link'));
  if (ctx.info.replay) navigation.append(action('Delivery replay', () => ctx.setView('replay'), 'link'));
  navigation.append(action('IFS engines', ctx.openEngines, 'link'));

  const importBox = disclosure('Import an official report');
  importBox.open = true;
  const form = node('form', null, 'evidence-form');
  const kind = select(Object.entries(types)
    .filter(([value]) => value !== 'readiness' || edition.readiness)
    .map(([value, [title]]) => [value, title]));
  const file = node('input');
  file.type = 'file';
  file.required = true;
  const tip = node('p');
  const apiOptions = node('div', null, 'evidence-fields');
  const cust = select(ctx.info.releases.map((release, i) => [String(i), release.label]));
  cust.value = String(ctx.info.releases.length === 2 ? 0 : ctx.release);
  const from = node('input'), to = node('input');
  from.placeholder = to.placeholder = 'Release with optional GA or SU';
  const bounds = ctx.info.releases.map(release => guideRelease(release).apiBound);
  if (bounds.length === 2 && bounds[0] !== bounds[1] && bounds.every(Boolean)) {
    [from.value, to.value] = bounds;
  }
  apiOptions.append(label('Indexed Cust to check', cust), label('From (optional)', from), label('Through (optional)', to));
  const scope = node('p', 'Blank bounds include all transitions in this workbook. Check the included releases before using its results.');
  const setKind = () => {
    file.value = '';
    file.accept = types[kind.value][1]; tip.textContent = types[kind.value][2];
    apiOptions.hidden = scope.hidden = kind.value !== 'api';
  };
  kind.addEventListener('change', setKind);
  setKind();
  const submit = node('button', 'Import report', 'btn primary');
  submit.type = 'submit';
  const feedback = node('p');
  feedback.setAttribute('role', 'status');
  form.append(label('Report type', kind), tip, apiOptions, scope, label('Local file', file), submit, feedback);
  importBox.append(form);
  const shelf = node('section');
  shelf.tabIndex = -1;
  shelf.setAttribute('aria-label', 'Reports in this review');
  const register = node('div', null, 'evidence-links');
  const detail = node('div');
  const exportReview = action('Save review summary', () => {
    const lines = ['Floorplan for IFS Cloud · Upgrade evidence', 'Workspace release: ' + releaseName,
      'Exported: ' + new Date().toISOString(), ''];
    for (const r of records) {
      lines.push(types[r.kind][0] + ' · ' + r.file, 'Indexed release: ' + r.label,
        'SHA-256: ' + r.digest, r.summary);
      if (r.kind === 'api') {
        for (const s of r.data.sections.filter(s => s.included)) lines.push(
          [s.sheet, s.from + ' → ' + s.to, s.rows + ' rows', s.partial ? 'partial overlap' : 'included'].join(' · '));
      }
      lines.push('');
    }
    if (deployed) lines.push(deployed.label, 'Environment label: ' + deployed.environment,
      'Report created (database time): ' + (deployed.created || 'Unavailable'), 'Observed (UTC): ' + deployed.observed,
      'Items in the current export page: ' + deployed.count + (deployed.more ? ' · more items available' : ''));
    const link = node('a');
    link.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/plain;charset=utf-8' }));
    link.download = 'ifs-upgrade-review.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  shelf.append(node('h3', 'Reports in this review'), register, detail, exportReview);
  const config = disclosure('Read a deployed Configuration Analyzer result');
  const toolPanel = disclosure('IFS tools and downloads');
  toolPanel.append(toolsGuide(edition));
  function refresh() {
    const buttons = records.map(record => {
      const button = action(record.file, () => { active = record; refresh(); });
      button.setAttribute('aria-pressed', String(active === record));
      return button;
    });
    if (deployed) buttons.push(action(deployed.label, () => { config.open = true; config.scrollIntoView({ block: 'start' }); }));
    register.replaceChildren(...buttons);
    exportReview.hidden = !buttons.length;
    if (!buttons.length) register.append(node('p', 'Imported reports will appear here.'));
    detail.replaceChildren();
    if (!active) return;
    const record = active;
    const meta = node('div', null, 'evidence-links');
    const remove = action('Remove report', () => {
      records.splice(records.indexOf(record), 1); active = records.at(-1) ?? null; refresh();
    }, 'link');
    meta.append(node('strong', types[record.kind][0]), node('small', record.file + ' · ' + record.label), remove);
    detail.append(meta, node('p', record.summary));
    const identity = disclosure('Report identity');
    identity.append(node('small', 'SHA-256 · ' + record.digest));
    detail.append(identity);
    if (record.kind === 'api') {
      const sections = disclosure('Workbook coverage');
      for (const section of record.data.sections) sections.append(node('p',
        [section.from + ' → ' + section.to, section.sheet, section.rows + ' rows', section.partial ? 'partial overlap' : section.included ? 'included' : 'excluded'].join(' · ')));
      detail.append(sections);
      if (record.data.limited) detail.append(node('p', 'The viewer shows bounded samples. Consult the workbook for the full row detail.'));
      detail.append(rowList(record.data.matches, match => apiEntry(ctx, match, record.release), match => match.api));
    } else {
      detail.append(rowList(record.data.rows, row => impactEntry(ctx, row),
        row => [row.file, row.title, row.severity, row.detail, row.identifier, row.component].join(' ')));
    }
  }
  config.append(createConfigReportSection({ onReport(report) { deployed = report; refresh(); } }));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const input = file.files[0], type = kind.value;
    if (!input) return;
    submit.disabled = true;
    feedback.textContent = 'Reading the report…';
    try {
      if (input.size > (type === 'api' ? 32 : 16) * 1024 * 1024) throw new Error('The selected file exceeds the size limit for this report type.');
      let data, summary;
      const release = type === 'api' ? Number(cust.value) : ctx.release;
      const name = ctx.info.releases[release].label;
      const lower = from.value.trim(), upper = to.value.trim();
      const bytes = new Uint8Array(await input.arrayBuffer());
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      const key = JSON.stringify([type, release, digest, ...(type === 'api' ? [lower, upper] : [])]);
      const existing = records.find(r => r.key === key);
      if (existing) {
        active = existing; refresh(); feedback.textContent = 'This report is already open for this scope.'; return;
      }
      if (records.length >= 12) throw new Error('Remove a report before importing another (12 per review).');
      if (type === 'api') {
        const query = new URLSearchParams({ release, generation: ctx.generation, from: lower, to: upper });
        const response = await fetch('/api/api-diff-report?' + query, { method: 'POST', headers: {
          'Content-Type': 'application/octet-stream', 'x-ifs-token': ctx.info.token
        }, body: bytes });
        data = await response.json();
        if (!response.ok) throw new Error(data.error);
        const s = data.summary;
        summary = s.includedRows + ' method rows in scope. ' + s.matchedApis + ' projection names overlap with Cust; ' +
          s.endpointRows + ' rows match a direct entity set or page binding. Confirm actual usage before raising an upgrade finding.';
        if (s.partialRows) summary += ' ' + s.partialRows + ' of the included rows come from transitions that only partially overlap the requested range.';
        if (s.unreadableFiles) summary += ' Sources unavailable for comparison: ' + s.unreadableFiles + '.';
        if (!ctx.info.releases[release].layers.includes('Cust')) summary += ' This index contains no Cust root. Only workbook coverage is available.';
      } else {
        data = parseUpgradeReport(readText(bytes), type);
        summary = data.rows.length + (data.rows.length === 1 ? ' entry' : ' entries') + ' in the IFS report. Confirm its release before using the source links.';
      }
      active = { kind: type, file: input.name, label: name, release, data, summary, digest, key };
      records.push(active);
      refresh();
      file.value = '';
      feedback.textContent = 'Imported ' + input.name + '.';
      importBox.querySelector('summary').textContent = 'Import another official report';
      importBox.open = false;
      if (shelf.isConnected) shelf.focus({ preventScroll: true });
    } catch (error) { feedback.textContent = error.message; }
    finally { submit.disabled = false; }
  });
  refresh();
  root.append(headline, navigation, importBox, shelf, config, toolPanel);
  return root;
}
