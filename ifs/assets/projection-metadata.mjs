const edmx = 'http://docs.oasis-open.org/odata/ns/edmx';
const edm = 'http://docs.oasis-open.org/odata/ns/edm';
const identifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const maxBytes = 8 * 1024 * 1024;
function children(node, ns, tag) {
  const found = Array.from(node.children).filter(item => item.localName === tag);
  if (found.some(item => item.namespaceURI !== ns)) throw new Error('A model element uses an unexpected XML namespace.');
  return found;
}

function nameOf(node) {
  const name = node.getAttribute('Name');
  if (!name || !identifier.test(name)) throw new Error('The metadata contains an invalid or missing model name.');
  return name;
}

// Read direct CSDL children only. External schema and vocabulary references stay unopened.
export function metadataModel(doc, projection) {
  const root = doc.documentElement;
  if (root?.namespaceURI !== edmx || root.localName !== 'Edmx' || !['4.0', '4.01'].includes(root.getAttribute('Version')))
    throw new Error('Choose an OData v4 EDMX document saved as XML.');
  const data = children(root, edmx, 'DataServices');
  if (data.length !== 1) throw new Error('The metadata must have one DataServices element.');
  if (doc.getElementsByTagNameNS('http://www.w3.org/2001/XInclude', '*').length)
    throw new Error('Choose a self-contained EDMX document without XML inclusions.');
  const schemas = children(data[0], edm, 'Schema');
  const names = new Map(), types = new Set(), containers = [];
  for (const schema of schemas) {
    const ns = schema.getAttribute('Namespace');
    if (!ns || !ns.split('.').every(word => identifier.test(word))) throw new Error('A schema namespace is missing or invalid.');
    const alias = schema.getAttribute('Alias');
    if (alias !== null && !identifier.test(alias)) throw new Error('A schema alias is invalid.');
    for (const key of alias === null ? [ns] : [ns, alias]) {
      if (names.has(key)) throw new Error('The metadata has overlapping namespaces or aliases.');
      names.set(key, ns);
    }
    for (const type of children(schema, edm, 'EntityType')) {
      const key = ns + '.' + nameOf(type);
      if (types.has(key)) throw new Error('An entity type is declared more than once.');
      types.add(key);
    }
    for (const node of children(schema, edm, 'EntityContainer')) containers.push({ node, ns });
  }
  for (const reference of children(root, edmx, 'Reference')) {
    for (const include of children(reference, edmx, 'Include')) {
      const alias = include.getAttribute('Alias'), ns = include.getAttribute('Namespace');
      if (alias && names.has(alias) && names.get(alias) !== ns)
        throw new Error('An external reference uses a conflicting schema alias.');
    }
  }
  if (containers.length !== 1) throw new Error('The metadata must identify exactly one entity container for this service.');
  const { node, ns } = containers[0];
  const container = nameOf(node);
  if (ns !== 'IfsApp.' + projection) {
    if (/^IfsApp\.[^.]+$/.test(ns)) throw new Error('Different service. The container belongs to ' + ns + '. Expected IfsApp.' + projection + '.');
    throw new Error('Service identity is unverified. The container namespace is ' + ns + '. Expected IfsApp.' + projection + '.');
  }
  const sets = new Map();
  for (const item of children(node, edm, 'EntitySet')) {
    const name = nameOf(item), qualified = item.getAttribute('EntityType') ?? '';
    const parts = qualified.split('.');
    if (parts.length < 2 || !parts.every(word => identifier.test(word))) throw new Error('An entity set has an invalid EntityType.');
    if (sets.has(name)) throw new Error('The container declares the same entity set more than once.');
    const type = parts.pop();
    const schema = names.get(parts.join('.'));
    sets.set(name, { qualified, type, verified: schema === ns && types.has(ns + '.' + type) });
  }
  return { service: ns + '.' + container, sets, extendsContainer: node.hasAttribute('Extends') };
}

export function compareProjection(source, model) {
  const counts = new Map();
  for (const set of source.sets) counts.set(set.name, (counts.get(set.name) ?? 0) + 1);
  return source.sets.map(set => {
    const observed = model.sets.get(set.name);
    let status;
    if (counts.get(set.name) > 1) status = 'Repeated source declaration';
    else if (!observed) status = model.extendsContainer ? 'Inherited exposure unverified' : 'Absent from this export';
    else if (!set.type || !observed.verified) status = 'Set present · type unverified';
    else status = set.type === observed.type ? 'Set and type match' : 'Set present · type differs';
    return { ...set, observed: observed?.qualified, status };
  });
}

export function readProjectionMetadata(text, source) {
  if (text.length > maxBytes || /<!\s*(?:DOCTYPE|ENTITY)\b|<\?xml-stylesheet\b/i.test(text))
    throw new Error('Choose plain EDMX XML up to 8 MiB without a DTD or stylesheet.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('The XML is malformed.');
  const model = metadataModel(doc, source.name);
  return { service: model.service, rows: compareProjection(source, model) };
}

function decodeExport(buffer) {
  const bytes = new Uint8Array(buffer);
  const encoding = (bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 60 && bytes[1] === 0) ? 'utf-16le' :
    (bytes[0] === 254 && bytes[1] === 255) || (bytes[0] === 0 && bytes[1] === 60) ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error('Save the XML using UTF-8 or UTF-16 encoding.'); }
}

export function projectionMetadataPanel(source, openLine, { el, button, fillTable }) {
  const panel = el('details', undefined, 'tool-disclosure');
  panel.append(el('summary', 'Compare projection with OData metadata'));
  const form = el('div', undefined, 'tool-form');
  panel.append(form);
  if (!source || !source.sets.length) {
    form.append(el('p', source ? 'This projection file has no indexed top-level entity sets.' :
      'The projection declaration could not be verified against the current source. Reindex if the file changed.'));
    return panel;
  }
  form.append(el('p', 'In your normal IFS browser session, locate ' + source.name +
    ' in API Explorer and save its .svc/$metadata XML. Select the file here to compare direct entity sets in this source. The browser reads the file locally.'));
  const picker = el('input');
  picker.type = 'file';
  const label = el('label', 'Saved OData metadata XML');
  label.append(picker);
  const result = el('div');
  result.setAttribute('aria-live', 'polite');
  picker.addEventListener('change', async () => {
    result.replaceChildren();
    const file = picker.files[0];
    if (!file) return;
    try {
      if (file.size > maxBytes) throw new Error('Choose an EDMX file up to 8 MiB.');
      const text = decodeExport(await file.arrayBuffer());
      if (picker.files[0] !== file) return;
      const { service, rows } = readProjectionMetadata(text, source);
      result.append(el('p', service + ' · ' + rows.length + ' source declarations. Exposure in this saved export depends on the environment and deployed version. Permissions and source correctness require separate checks.'));
      let count = 50;
      const table = el('div');
      const more = button('Show more declarations', () => { count += 50; draw(); });
      function draw() {
        table.replaceChildren(fillTable(['Source set', 'Source type', 'Exported type', 'Observation', 'Source'], rows.slice(0, count).map(row => ({
          cells: [row.name, row.type ?? 'Unverified', row.observed ?? '—', row.status, button('L' + row.line, () => openLine(row.line), 'link')],
        }))));
        more.hidden = count >= rows.length;
      }
      draw();
      result.append(table, more);
    } catch (error) { if (picker.files[0] === file) result.textContent = error.message; }
  });
  form.append(label);
  panel.append(result);
  return panel;
}
