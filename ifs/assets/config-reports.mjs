const format = 'floorplan-ifs-config-report-1';
const headerView = 'CONFIG_ANALYZER_RSLT';
const itemView = 'CONFIG_ANALYZER_RSLT_ITEM';
const pageSize = 100;
const messageLimit = 300;
const fileLimit = 512 * 1024;
const positiveId = /^[1-9][0-9]{0,37}$/;
const ownerName = /^[A-Z][A-Z0-9_$#]{0,127}$/;
const environmentName = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/;
const typeNames = new Map([
  ['CUSTOM_ATTRIBUTE', 'Custom attributes'], ['CUSTOM_ENTITY', 'Custom entities'],
  ['CUSTOM_EVENTS', 'Custom events'], ['CUSTOM_EVENT_ACTIONS', 'Custom event actions'],
  ['CUSTOM_ENUMERATIONS', 'Custom enumerations'], ['QUERIES', 'Queries'],
  ['PROJECTION', 'Projection configurations'], ['SQL_QUICK_REPORTS', 'SQL Quick Reports'],
  ['QD_QUICK_REPORTS', 'Query Designer Quick Reports'],
]);

// Matches App_Config_Util_API.Get_Validation_Result, including the warning for code 3.
export function configStatus(code) {
  switch (code) {
    case 0: return 'Unknown (0)';
    case 1: return 'Validated (1)';
    case 2: return 'Warning (2)';
    case 3: return 'Warning (3, deployment error)';
    case 4: return 'Error (4)';
    default: return code === null ? 'Unknown (no code)' : 'Unknown (' + code + ')';
  }
}

function matches(pattern, value) {
  return typeof value === 'string' && !/[\r\n]/.test(value) && pattern.test(value);
}

function validateTarget({ owner, environment, reportId, afterItem, detail }) {
  if (!matches(ownerName, owner)) throw new Error('Enter an unquoted Oracle schema owner.');
  if (!matches(environmentName, environment) || environment.trim() !== environment)
    throw new Error('Enter an environment label of up to 48 letters, digits, spaces, dots, underscores or hyphens.');
  if (!matches(positiveId, reportId)) throw new Error('Enter a positive numeric Configuration Analyzer report ID (up to 38 digits).');
  if (afterItem !== '0' && !matches(positiveId, afterItem)) throw new Error('The previous item ID must be a nonnegative integer.');
  if (typeof detail !== 'boolean') throw new Error('Choose summary or detailed export.');
}

export function configReportScript(target) {
  validateTarget(target);
  const { owner, environment, reportId, detail, afterItem } = target;
  const stamp = new Date().toISOString().replace(/\D/g, '');
  const filename = 'config-report-' + reportId + '-after-' + afterItem + (detail ? '-detail' : '') + '-' + stamp + '.json';
  const extraFields = detail ? ', i.config_name, i.message' : '';
  const extraValues = detail ? `,
      'name' VALUE config_name,
      'message' VALUE CAST(SUBSTR(message, 1, ${messageLimit}) AS VARCHAR2(2000 BYTE)),
      'messageCut' VALUE CASE WHEN LENGTH(message) > ${messageLimit} THEN 1 ELSE 0 END` : '';
  // One statement gives header and items the same read-consistent snapshot. One JSON
  // fragment per output line keeps SQLcl from wrapping a large document inside a string.
  const script = `SET ENCODING UTF8
SET SQLFORMAT DEFAULT
SET ECHO OFF
SET FEEDBACK OFF
SET HEADING OFF
SET PAGESIZE 0
SET LINESIZE 5000
SET TRIMSPOOL ON
SET TAB OFF
SET VERIFY OFF
SET TIMING OFF
COLUMN export_line FORMAT A4000
SPOOL ${filename} CREATE
WITH report_header AS (
  SELECT result_id, created_date FROM ${owner}.${headerView}
  WHERE result_id = ${reportId}
), bounded_items AS (
  SELECT i.result_item_id, i.config_analyzer_type_db, i.status${extraFields}
  FROM ${owner}.${itemView} i
  JOIN report_header h ON h.result_id = i.result_id
  WHERE i.result_id = ${reportId} AND i.result_item_id > ${afterItem}
  ORDER BY i.result_item_id FETCH FIRST ${pageSize + 1} ROWS ONLY
), numbered_items AS (
  SELECT b.*, ROW_NUMBER() OVER (ORDER BY result_item_id) AS ordinal FROM bounded_items b
), fragments AS (
  SELECT 0 AS ordinal, '{"report":' || JSON_OBJECT(
    'format' VALUE '${format}', 'owner' VALUE '${owner}', 'environment' VALUE '${environment}',
    'headerView' VALUE '${headerView}', 'itemView' VALUE '${itemView}',
    'reportId' VALUE '${reportId}', 'afterItem' VALUE '${afterItem}', 'detail' VALUE ${detail ? 1 : 0},
    'created' VALUE (SELECT TO_CHAR(created_date, 'YYYY-MM-DD"T"HH24:MI:SS') FROM report_header),
    'observed' VALUE TO_CHAR(SYS_EXTRACT_UTC(SYSTIMESTAMP), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  ) || ',"items":[' AS export_line FROM SYS.DUAL
  UNION ALL
  SELECT ordinal, CASE WHEN ordinal > 1 THEN ',' END || JSON_OBJECT(
      'id' VALUE TO_CHAR(result_item_id, 'TM9'), 'type' VALUE config_analyzer_type_db,
      'status' VALUE status${extraValues}
    ) FROM numbered_items WHERE ordinal <= ${pageSize}
  UNION ALL
  SELECT ${pageSize + 1}, '],"count":' || TO_CHAR(LEAST(COUNT(*), ${pageSize}), 'FM999')
    || ',"more":' || CASE WHEN COUNT(*) > ${pageSize} THEN 'true' ELSE 'false' END || '}' FROM bounded_items
)
SELECT export_line FROM fragments ORDER BY ordinal;
SPOOL OFF
`;
  return { script, filename };
}

export function configReportHistoryQuery(owner) {
  if (!matches(ownerName, owner)) throw new Error('Enter an unquoted Oracle schema owner.');
  return 'SELECT result_id, created_date FROM ' + owner + '.' + headerView
    + '\nORDER BY created_date DESC, result_id DESC FETCH FIRST 20 ROWS ONLY;';
}

function hasKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function timestamp(value, utc) {
  if (!matches(utc ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/, value)) return false;
  const iso = utc ? value : value + 'Z';
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) && date.toISOString() === iso.replace('Z', '.000Z');
}

function boundedText(value, max) {
  return value === null || (typeof value === 'string' && Array.from(value).length <= max);
}

export function readConfigReport(text, expected) {
  if (typeof text !== 'string' || text.length > fileLimit) throw new Error('Choose a Configuration Analyzer JSON export up to 512 KiB.');
  let value;
  try { value = JSON.parse(text.trim()); }
  catch { throw new Error('The file is incomplete or contains SQLcl output. Choose the generated JSON file.'); }
  if (!hasKeys(value, ['report', 'items', 'count', 'more'])
      || !hasKeys(value.report, ['format', 'owner', 'environment', 'headerView', 'itemView', 'reportId', 'afterItem', 'detail', 'created', 'observed']))
    throw new Error('Choose a JSON file produced by the Configuration Analyzer export script.');
  const { report, items, count, more } = value;
  const { owner, environment, reportId, afterItem, created, observed } = report;
  if (report.format !== format || report.headerView !== headerView || report.itemView !== itemView
      || ![0, 1].includes(report.detail) || !timestamp(observed, true) || (created !== null && !timestamp(created, false)))
    throw new Error('The report provenance or timestamp is invalid.');
  const detail = report.detail === 1;
  const target = { owner, environment, reportId, afterItem, detail };
  validateTarget(target);
  if (expected && Object.keys(target).some(key => target[key] !== expected[key]))
    throw new Error('The export belongs to a different report, environment, owner, page or detail setting.');
  if (!Array.isArray(items) || count !== items.length || count > pageSize || typeof more !== 'boolean'
      || (more && count !== pageSize) || (created === null && count !== 0)) throw new Error('The report item count is inconsistent.');
  if (created === null) throw new Error('No report with that ID was visible. Check the selected environment, owner and report ID.');
  const keys = detail ? ['id', 'type', 'status', 'name', 'message', 'messageCut'] : ['id', 'type', 'status'];
  let lastId = BigInt(afterItem);
  for (const row of items) {
    if (!hasKeys(row, keys) || !matches(positiveId, row.id) || BigInt(row.id) <= lastId
        || (row.type !== null && !matches(/^[A-Z][A-Z0-9_]{0,99}$/, row.type))
        || (row.status !== null && !Number.isSafeInteger(row.status)))
      throw new Error('A report item has an invalid ID, type or status.');
    if (detail && (!boundedText(row.name, 100) || !boundedText(row.message, messageLimit)
        || ![0, 1].includes(row.messageCut) || (row.messageCut && !row.message)))
      throw new Error('The configuration name or analyzer message is invalid.');
    lastId = BigInt(row.id);
  }
  return { summary: { label: 'Configuration Analyzer #' + reportId, ...target, created, observed, count, more }, items };
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action) {
  const control = element('button', text, 'btn');
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

function field(label, input) {
  const wrapper = element('label', label);
  wrapper.append(input);
  return wrapper;
}

function displayReport(result, evidence, nextPage) {
  const { summary, items } = evidence;
  const { label, owner, environment, created, observed, afterItem, count, more, detail } = summary;
  result.append(element('h3', label),
    element('p', environment + ' (operator label) · ' + owner + '.' + headerView + ' / ' + itemView),
    element('p', 'Report created ' + created.replace('T', ' ') + ' (database time). Exported ' + observed + '.'));
  if (!count) {
    result.append(element('p', afterItem === '0' ? 'This report has no visible result items.'
      : 'This report has no further visible items after #' + afterItem + '.'));
    return;
  }
  const counts = new Map();
  for (const row of items) {
    const status = configStatus(row.status);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  result.append(element('p', count + ' visible item' + (count === 1 ? '' : 's') + ' on this page'
    + (afterItem === '0' ? '' : ' after #' + afterItem) + '. '
    + [...counts].map(([status, total]) => status + ' × ' + total).join(' · ')));
  if (more) result.append(element('p', 'More items are available. The next export starts after item #' + items.at(-1).id + '.'),
    button('Download next page SQL', () => nextPage(summary, items.at(-1).id)));
  const scroll = element('div', undefined, 'table-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('aria-label', 'Configuration Analyzer result items');
  const table = element('table');
  table.append(element('caption', 'Official result items'));
  const labels = detail ? ['Item ID', 'Configuration type', 'Validation status', 'Configuration name', 'Analyzer message']
    : ['Item ID', 'Configuration type', 'Validation status'];
  const head = table.createTHead().insertRow();
  for (const label of labels) {
    const th = element('th', label);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  for (const row of items) {
    const tr = body.insertRow();
    const values = ['#' + row.id, typeNames.get(row.type) ?? row.type ?? 'Unspecified', configStatus(row.status)];
    if (detail) values.push(row.name ?? '—', (row.message ?? '—') + (row.messageCut ? ' … (excerpt)' : ''));
    for (const [index, value] of values.entries()) {
      const td = tr.insertCell();
      td.dataset.label = labels[index];
      td.textContent = value;
    }
  }
  scroll.append(table);
  result.append(scroll);
}

export function createConfigReportSection({ onReport = () => {} } = {}) {
  const section = element('section', undefined, 'config-report-section');
  section.append(element('h2', 'Configuration Analyzer'),
    element('p', 'Read a saved report from Configuration Analyzer History in the deployed IFS environment. Imported details stay in this browser tab.'));
  const options = element('details');
  options.append(element('summary', 'Export a report with SQLcl'));
  const form = element('form', undefined, 'tool-form');
  const fields = element('div', undefined, 'tool-fields');
  const id = element('input');
  id.inputMode = 'numeric';
  id.maxLength = 38;
  const owner = element('input');
  owner.value = 'IFSAPP';
  owner.maxLength = 128;
  const environment = element('input');
  environment.placeholder = 'e.g. UAT';
  environment.maxLength = 48;
  const detail = element('input');
  detail.type = 'checkbox';
  const detailLabel = element('label', undefined, 'check');
  detailLabel.append(detail, 'Include configuration names and analyzer messages');
  const lookup = element('details');
  const lookupSql = element('textarea');
  lookupSql.rows = 3;
  lookupSql.readOnly = true;
  lookupSql.setAttribute('aria-label', 'Read-only query for recent report IDs');
  const refreshLookup = () => {
    try { lookupSql.value = configReportHistoryQuery(owner.value.trim().toUpperCase()); }
    catch (error) { lookupSql.value = error.message; }
  };
  refreshLookup();
  owner.addEventListener('input', refreshLookup);
  lookup.append(element('summary', 'Find a report ID'), element('p', 'Run this SELECT in your read-only session. Match the creation date to the entry in Configuration Analyzer History.'), lookupSql);
  const feedback = element('p');
  feedback.setAttribute('role', 'status');
  let expected;
  const download = (target) => {
    const { script, filename } = configReportScript(target);
    const a = element('a');
    a.download = filename.replace(/\.json$/, '.sql');
    const url = URL.createObjectURL(new Blob([script], { type: 'text/plain;charset=utf-8' }));
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    expected = target;
    feedback.textContent = 'Run @"' + a.download + '" in SQLcl from the script folder with your read-only IFS connection. '
      + 'SQLcl creates ' + filename + ' in its working directory. Choose that JSON file below.';
  };
  form.addEventListener('submit', event => {
    event.preventDefault();
    try { download({ reportId: id.value.trim(), owner: owner.value.trim().toUpperCase(), environment: environment.value.trim(),
      detail: detail.checked, afterItem: '0' }); }
    catch (error) { feedback.textContent = error.message; }
  });
  form.addEventListener('input', () => { expected = undefined; feedback.textContent = ''; });
  const submit = element('button', 'Download read-only SQL', 'btn');
  submit.type = 'submit';
  fields.append(field('Report ID', id), field('View owner', owner), field('Environment label', environment));
  form.append(fields, detailLabel, element('p', 'Detailed exports save names and the first 300 characters of each analyzer message to the local JSON file. Messages can contain environment-specific details.'), submit);
  options.append(lookup, form, feedback);
  const picker = element('input');
  picker.type = 'file';
  picker.accept = '.json,application/json';
  const result = element('div', undefined, 'config-report-result');
  const status = element('p');
  status.setAttribute('role', 'status');
  let revision = 0;
  let loaded = false;
  const clear = () => {
    revision++;
    result.replaceChildren();
    status.textContent = '';
    if (loaded) onReport(null);
    loaded = false;
  };
  picker.addEventListener('change', async () => {
    const generation = ++revision;
    const target = expected;
    const file = picker.files[0];
    if (!file) return;
    try {
      if (file.size > fileLimit) throw new Error('Choose a Configuration Analyzer JSON export up to 512 KiB.');
      const evidence = readConfigReport(await file.text(), target);
      if (revision !== generation) return;
      const page = element('div');
      displayReport(page, evidence, (summary, afterItem) => {
        id.value = summary.reportId;
        owner.value = summary.owner;
        environment.value = summary.environment;
        detail.checked = summary.detail;
        options.open = true;
        download({ ...summary, afterItem });
      });
      result.replaceChildren(page);
      status.textContent = 'Read ' + evidence.summary.label + ' locally.';
      loaded = true;
      expected = undefined;
      onReport(evidence.summary);
    } catch (error) {
      if (revision === generation) status.textContent = error.message + (loaded ? ' The previous report is still open.' : '');
    }
  });
  const clearButton = button('Clear report', () => {
    picker.value = '';
    expected = undefined;
    feedback.textContent = '';
    clear();
  });
  const importArea = element('div', undefined, 'tool-form');
  importArea.append(field('Import a local report JSON file', picker), clearButton, status);
  section.append(options, importArea, result);
  return section;
}
