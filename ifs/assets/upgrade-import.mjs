// Build Place exports this JSON for Developer Studio. Field names and nesting
// follow the Impact Analyzer reader in Developer Studio 18, build 25.2.0830.
// The 25R2 readiness CSV columns are also shown on page 6 of IFS's
// "Readiness and Preparation Tools" guide.
const readinessColumns = ['File Path', 'Line', 'Severity', 'Test', 'Remediation'];
const readinessSeverities = new Set(['ERROR', 'WARNING', 'SUCCESS']);
export const MAX_UPGRADE_REPORT_BYTES = 16 * 1024 * 1024;

function reportPath(value, location) {
  const path = value.trim().replace(/\\/g, '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '');
  const absolute = /^[a-z]:\//i.test(path) || path.startsWith('/');
  const parts = path.split('/').filter(part => part && part !== '.');
  if (!parts.length || path.endsWith('/') || parts.includes('..') || /[\u0000-\u001f:]/.test(path.replace(/^[a-z]:(?=\/)/i, ''))) {
    throw new Error(`Invalid source file path in ${location}.`);
  }
  const workspace = parts.findLastIndex(part => part.toLowerCase() === 'workspace');
  if (workspace >= 0 && workspace < parts.length - 1) return parts.slice(workspace + 1).join('/');
  if (absolute) {
    // With other checkout names, keep only a recognisable IFS component
    // suffix or the filename. Never give a host file path to a source opener.
    const source = parts.findIndex((part, index) => index > 0 && part.toLowerCase() === 'source' &&
      parts[index - 1].toLowerCase() === parts[index + 1]?.toLowerCase());
    return source > 0 ? parts.slice(source - 1).join('/') : parts.at(-1);
  }
  return parts.join('/');
}

function expectFields(record, fields, location) {
  for (const field of fields) {
    if (typeof record?.[field] !== 'string') {
      throw new Error(`Invalid Build Place report. Expected a string for "${field}" in ${location}.`);
    }
  }
}

function impactRows(text) {
  let report;
  try { report = JSON.parse(text); }
  catch { throw new Error('Invalid JSON. Select the Customization Impact JSON from Release Update Studio.'); }
  if (!Array.isArray(report?.entries)) {
    throw new Error('Unrecognized Build Place report. Expected the Customization Impact JSON with an entries array.');
  }
  const rows = [];
  for (const [entryIndex, entry] of report.entries.entries()) {
    const location = `entry ${entryIndex + 1}`;
    expectFields(entry, ['component', 'filename', 'relativepath'], location);
    if (!Array.isArray(entry.impacts)) throw new Error(`Invalid Build Place report. Expected impacts in ${location}.`);
    const file = reportPath(entry.relativepath || entry.filename, location);
    for (const [impactIndex, impact] of entry.impacts.entries()) {
      expectFields(impact, ['identifier', 'declaredtype', 'extid', 'criticality', 'info'],
        `impact ${impactIndex + 1} of ${location}`);
      rows.push({
        file, component: entry.component, line: null, severity: impact.criticality,
        title: impact.identifier || impact.declaredtype || 'Customization impact',
        detail: impact.info, identifier: impact.identifier, declaredType: impact.declaredtype, externalId: impact.extid,
      });
    }
  }
  return rows;
}

// Developer Studio writes comma-separated UTF-8 with doubled quotes and
// optional quoting. A diagnostic can occupy several physical lines.
function* csvRecords(text) {
  let offset = 0;
  let recordNumber = 1;
  while (offset < text.length) {
    const fields = [];
    while (true) {
      const quoted = text[offset] === '"';
      const field = quoted ? /"([^"]*(?:""[^"]*)*)"/y : /[^,"\r\n]*/y;
      field.lastIndex = offset;
      const match = field.exec(text);
      if (!match) throw new Error(`Unclosed quoted field in CSV record ${recordNumber}.`);
      fields.push(quoted ? match[1].replace(/""/g, '"') : match[0]);
      offset = field.lastIndex;
      if (text[offset] !== ',') break;
      if (fields.length >= readinessColumns.length) throw new Error(`Too many columns in CSV record ${recordNumber}.`);
      offset++;
    }
    if (offset < text.length) {
      if (text[offset] !== '\r' && text[offset] !== '\n') throw new Error(`Invalid CSV quoting in record ${recordNumber}.`);
      offset += text.startsWith('\r\n', offset) ? 2 : 1;
    }
    yield fields;
    recordNumber++;
  }
}

function readinessRows(text) {
  const records = csvRecords(text);
  const columns = records.next().value;
  if (columns?.length !== readinessColumns.length || !readinessColumns.every((name, i) => columns[i] === name)) {
    throw new Error('Unrecognized 25R2 Readiness CSV. Expected File Path, Line, Severity, Test and Remediation.');
  }
  const rows = [];
  for (const fields of records) {
    const record = `CSV record ${rows.length + 2}`;
    if (fields.length !== columns.length) throw new Error(`Expected five columns in ${record}.`);
    const [path, rawLine, severity, title, detail] = fields;
    const file = reportPath(path, record);
    const line = rawLine === '' ? null : Number(rawLine);
    if (line !== null && (!/^[1-9]\d*$/.test(rawLine) || !Number.isSafeInteger(line))) {
      throw new Error(`Expected a positive line number or an empty field in ${record}.`);
    }
    if (!readinessSeverities.has(severity)) throw new Error(`Unrecognized 25R2 Readiness severity in ${record}.`);
    const component = /^([^/]+)\/source\/\1\//i.exec(file)?.[1] || '';
    rows.push({ file, component, line, severity, title, detail, identifier: '', declaredType: '', externalId: '' });
  }
  return rows;
}

export function parseUpgradeReport(text, kind) {
  if (typeof text !== 'string') throw new Error('Select a text report to import.');
  if (text.length > MAX_UPGRADE_REPORT_BYTES) throw new Error('Select a report of 16 MiB or less.');
  const content = text.replace(/^\uFEFF/, '');
  if (kind === 'build-place') return { kind, rows: impactRows(content) };
  if (kind === 'readiness') return { kind, rows: readinessRows(content) };
  throw new Error('Select a supported upgrade report type.');
}
