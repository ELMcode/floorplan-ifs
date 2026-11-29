import { guideRelease } from './ifs-tools.mjs';

const documentation = 'https://docs.ifs.com/';
const editionsWithApiGuides = new Set(['24R1', '24R2', '25R1', '25R2', '26R1', '26R2']);
const extensibility = '040_tailoring/300_extensibility/';
const debugging = '060_development/022_user_interface/030_aurena_dev/100_how_to_develop_aurena_pages/050_debugging/';

export function apiGuideLinks(release) {
  const { family } = guideRelease(release);
  const versioned = editionsWithApiGuides.has(family);
  const hasReleasePage = family === '23R2' || versioned;
  const base = documentation + 'techdocs/' + (versioned ? family.toLowerCase() : '26r2') + '/';
  return {
    technical: hasReleasePage ? documentation + 'techdocs/' + family.toLowerCase() + '/' : documentation,
    technicalLabel: hasReleasePage ? 'IFS Technical Documentation · ' + family :
      'Choose ' + (family || 'a release') + ' in IFS Documentation',
    explorer: base + extensibility + '020_api_explorer/',
    openapi: base + extensibility + '010_get_started/100_api_documentation/',
    entities: base + extensibility + '020_api_explorer/040_entity_services/',
    connect: base + extensibility + '070_ifs_connect/',
    outbound: base + '060_development/050_development_tools/002_developer_studio/030_reference/700_api_doc/',
    debugging: base + debugging,
    guideEdition: versioned ? family : '26R2 reference',
    policy: documentation + 'policy/APIUsageCloud.pdf',
  };
}

export function parseServiceUrl(value) {
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const match = /^\/(main|int|b2b)\/ifsapplications\/(projection|entity)\/v1\/([A-Za-z]\w*)\.svc(?=\/|$)/i.exec(url.pathname);
  if (!match) return null;
  const channel = match[1].toLowerCase(), kind = match[2].toLowerCase(), name = match[3];
  if (kind === 'entity' && (channel !== 'int' || !/^\w+Entity$/i.test(name))) return null;
  const service = url.origin + match[0];
  return { name, kind, service };
}

export function serviceContracts(service) {
  return [
    ['OpenAPI v3 JSON', service + '/$openapi'],
    ['OpenAPI v2 JSON', service + '/$openapi?V2'],
    ['OData metadata XML', service + '/$metadata'],
  ];
}

function external(label, href, anchor) {
  const link = anchor(label, href);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

export function apiResources(release, { el, anchor }) {
  const guide = apiGuideLinks(release);
  const block = el('details', undefined, 'tool-disclosure api-resources');
  block.append(el('summary', 'IFS documentation and browser tools'));
  const body = el('div', undefined, 'tool-form');
  const links = el('div', undefined, 'row-actions');
  links.append(...[
    ['API Explorer', guide.explorer], ['OpenAPI guide', guide.openapi], ['Entity Services', guide.entities],
    ['IFS Connect', guide.connect], ['Outbound model documentation', guide.outbound], ['API usage policy', guide.policy],
  ].map(([label, href]) => external(label, href, anchor)));
  const browser = el('div', undefined, 'row-actions');
  browser.append(...[
    ['IFS Page Info and DevTools', guide.debugging],
    ['Align Buddy', 'https://chromewebstore.google.com/detail/align-buddy-for-ifs-cloud/jpkjgileleiiojifmccconbpbfnnobfo'],
    ['IFS Aurena Insight', 'https://chromewebstore.google.com/detail/ifs-aurena-insight/bplknlhkgiifolhkkakimondjknbffnp'],
  ].map(([label, href]) => external(label, href, anchor)));
  body.append(el('p', 'IFS guides · ' + guide.guideEdition), links, external(guide.technicalLabel, guide.technical, anchor),
    el('p', 'Use Page Info to identify the projection. Use the Network panel to copy a service URL from the signed-in environment.'), browser);
  block.append(body);
  return block;
}

export function serviceLookup({ el, anchor, button, locate, initial, expected, release }) {
  const block = el('details', undefined, 'tool-disclosure api-resources');
  block.open = Boolean(initial);
  block.append(el('summary', expected ? 'Deployed API documentation' : 'Find source from an IFS request URL'));
  const body = el('div', undefined, 'tool-form');
  const field = el('input');
  field.type = 'text';
  field.autocomplete = 'off';
  field.spellcheck = false;
  field.placeholder = 'https://…/ifsapplications/…/Name.svc';
  field.maxLength = 8192;
  field.value = initial?.service ?? '';
  const label = el('label', 'IFS service or request URL');
  label.append(field);
  const result = el('div');
  const status = el('p');
  status.setAttribute('role', 'status');
  function update() {
    const url = parseServiceUrl(field.value);
    result.replaceChildren();
    status.textContent = '';
    if (!field.value.trim()) return;
    if (!url) {
      status.textContent = 'Paste an HTTPS projection or Entity Service URL from your IFS environment.';
      return;
    }
    if (expected && (url.kind !== expected.kind || url.name.toLowerCase() !== expected.name.toLowerCase())) {
      status.textContent = 'This URL identifies a different service. Use the URL for ' + expected.name + '.svc.';
      return;
    }
    status.textContent = url.name + '.svc';
    const links = el('div', undefined, 'row-actions');
    if (locate) links.append(button('Find indexed source', () => locate(url), 'primary'));
    links.append(...serviceContracts(url.service).map(([name, href]) => external(name, href, anchor)));
    result.append(links);
  }
  field.addEventListener('input', update);
  body.append(el('p', 'Paste a URL copied from API Explorer or DevTools Network. Open a contract in your signed-in browser.'), label, status, result);
  if (expected) {
    const guide = apiGuideLinks(release);
    body.append(external('IFS OpenAPI guide · ' + guide.guideEdition, guide.openapi, anchor));
  }
  block.append(body);
  update();
  return block;
}
