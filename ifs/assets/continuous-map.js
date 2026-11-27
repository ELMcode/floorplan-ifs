import { adjacency, canvasLayout, cardHeight, fileContext, rowHeight, windowFiles } from './continuous-layout.mjs';

const $ = id => document.getElementById(id);
const viewport = $('viewport'), stage = $('stage'), cards = $('cards'), wires = $('wires');
const address = new URL(location.href);
const nav = window.ifsMapNavigation;
const fmt = value => value.toLocaleString();
const basename = file => file.label ?? file.path.split('/').at(-1);
const objectMode = address.searchParams.get('level') === 'objects';
const unit = objectMode ? 'objects' : 'files';
const settings = ['behavior', 'direction', 'depth', 'color', 'strength', 'stroke', 'width'];
const mounted = new Map(), headings = new Map();
let graph, files, byId, neighbors, layout, selected, context, ordered, ordinal;
let peerRows = [], drawing = false, previousWindow = '', keyboardId;
let searchText = '', searchIndex = -1, searchMatches = [], returnPosition;
let zoom = 1;
let declarationRequest = 0;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function restoreSettings() {
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem('ifs.canvas.settings') || '{}') ?? {}; } catch {}
  for (const key of settings) {
    const control = $(key), value = stored[key];
    if (control.tagName === 'SELECT') {
      if ([...control.options].some(option => option.value === value)) control.value = value;
    } else if (key === 'color' && /^#[a-f\d]{6}$/i.test(value)) control.value = value;
    else if (control.type === 'range' && Number.isFinite(+value) && +value >= +control.min && +value <= +control.max) control.value = value;
  }
  if (['both', 'incoming', 'outgoing'].includes(address.searchParams.get('highlightDirection'))) $('direction').value = address.searchParams.get('highlightDirection');
  if (['full', 'direct'].includes(address.searchParams.get('highlight'))) $('depth').value = address.searchParams.get('highlight');
  paintSettings();
}

function paintSettings() {
  const root = document.documentElement;
  root.style.setProperty('--select-color', $('color').value);
  root.style.setProperty('--select-strength', $('strength').value + '%');
  $('strength-value').textContent = $('strength').value + '%';
  $('strength').setAttribute('aria-valuetext', $('strength-value').textContent);
  root.style.setProperty('--select-stroke', $('stroke').value + 'px');
  $('stroke-value').textContent = $('stroke').value + ' px';
  $('stroke').setAttribute('aria-valuetext', $('stroke').value + ' pixels');
}

function changeSettings(event) {
  const key = event.currentTarget.id;
  paintSettings();
  try { localStorage.setItem('ifs.canvas.settings', JSON.stringify(Object.fromEntries(settings.map(id => [id, $(id).value])))); } catch {}
  if (key === 'direction' || key === 'depth') {
    address.searchParams.set(key === 'depth' ? 'highlight' : 'highlightDirection', $(key).value);
    history.replaceState(null, '', address);
    updateNavigation();
  }
  if (!graph || ['color', 'strength', 'stroke'].includes(key)) return;
  refreshContext();
  rebuild();
  if (selected !== undefined && ($('behavior').value === 'filter' || key === 'width')) reveal(selected);
  else if (key === 'behavior' && returnPosition) viewport.scrollTo(...returnPosition);
  renderDetails();
}

function updateNavigation() {
  const paged = new URL(address);
  paged.searchParams.delete('mode');
  paged.searchParams.delete('page');
  paged.hash = '';
  if (objectMode) {
    paged.searchParams.set('level', 'files');
    paged.searchParams.set('mode', 'continuous');
    paged.searchParams.set('component', address.searchParams.get('component') || graph?.scope.component || '');
    paged.searchParams.delete('id');
    paged.hash = 'file=' + address.searchParams.get('id');
    $('paged').textContent = 'Component files';
  }
  $('paged').href = paged;
  if (graph) {
    const parent = nav.parent(graph) || (objectMode ? paged : nav.mapUrl(graph, { component: graph.scope.component }, { s: 'n:component-' + graph.scope.component }));
    $('parent-map').href = parent;
    $('parent-map').textContent = nav.parentLabel(parent);
    $('parent-map').hidden = false;
    $('paged').hidden = objectMode && parent.href === paged.href;
  }
  $('home').href = '/?' + new URLSearchParams({ release: address.searchParams.get('release') || '0',
    view: 'components', inspectComponent: address.searchParams.get('component') });
}

function refreshContext() {
  context = selected === undefined ? null : fileContext(selected, neighbors, $('direction').value, $('depth').value);
}

function rebuild() {
  const filtered = context && $('behavior').value === 'filter' ? files.filter(file => context.files.has(file.id)) : files;
  layout = canvasLayout(filtered, graph.scope.component, viewport.clientWidth / zoom, Number($('width').value),
    $('behavior').value === 'filter' ? selected : undefined);
  ordered = layout.bands.flatMap(band => band.files);
  ordinal = new Map(ordered.map((file, index) => [file.id, index]));
  stage.style.width = layout.width + 'px';
  stage.style.height = layout.height + 'px';
  $('empty').hidden = filtered.length > 0;
  $('band').replaceChildren(new Option('Jump to band', ''), ...layout.bands.map((band, i) => new Option(band.key + ' (' + fmt(band.files.length) + ')', i)));
  previousWindow = '';
  renderWindow();
}

function createCard(file) {
  const button = element('button', undefined, 'file-card');
  button.type = 'button';
  button.dataset.file = file.id;
  const uses = neighbors.outgoing.get(file.id)?.length ?? 0, usedBy = neighbors.incoming.get(file.id)?.length ?? 0;
  const counts = uses + ' outgoing and ' + usedBy + ' incoming typed links';
  button.title = file.path + (file.line ? ' · L' + file.line : '') + '\n' + counts;
  button.setAttribute('aria-label', [basename(file), file.component, file.layer, counts].join(', '));
  const meta = element('span', undefined, 'card-meta');
  meta.append(element('span', [file.layer, file.component, file.role].filter(Boolean).join(' · ')));
  if (uses || usedBy) meta.append(element('span', [uses ? '→ ' + uses : '', usedBy ? '← ' + usedBy : ''].filter(Boolean).join('  '), 'card-counts'));
  button.append(element('span', basename(file), 'card-title'), meta);
  return button;
}

function drawEdges(visible, top) {
  const group = wires.querySelector('g');
  const drawing = document.createDocumentFragment();
  let count = 0;
  function arrow(d, hot, stub = false) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'wire' + (stub ? ' stub' : '') + (context ? hot ? ' related' : ' dim' : ''));
    path.setAttribute('marker-end', 'url(#arrow)');
    drawing.append(path);
    count++;
  }
  // Combine evidence kinds sharing endpoints into one arrow at this scale.
  for (const source of visible) {
    const targets = new Map();
    const outgoing = neighbors.outgoing.get(source) ?? [];
    for (const edge of outgoing) {
      if (visible.has(edge[1])) targets.set(edge[1], Boolean(context?.links.has(edge) || targets.get(edge[1])));
    }
    for (const [target, hot] of targets) {
      const a = layout.positions.get(source), b = layout.positions.get(target);
      const x = a.x + layout.cardWidth / 2, x2 = b.x + layout.cardWidth / 2;
      const below = b.y > a.y;
      const y = a.y + (below ? cardHeight : 0) - top;
      const y2 = b.y + (below ? 0 : a.y === b.y ? 0 : cardHeight) - top;
      const bend = below ? 15 : -15;
      arrow(source === target ? 'M' + (x - 20) + ',' + y + 'c-4,-20 44,-20 40,0' :
        'M' + x + ',' + y + ' C' + x + ',' + (y + bend) + ' ' + x2 + ',' + (y2 + (a.y === b.y ? bend : -bend)) + ' ' + x2 + ',' + y2, hot);
    }
    // Bundle offscreen connections at their visible endpoint. The inspector
    // lists their individual targets and can bring any of them into view.
    const a = layout.positions.get(source), y = a.y + cardHeight / 2 - top;
    for (const side of ['outgoing', 'incoming']) {
      const incoming = side === 'incoming';
      const edges = incoming ? neighbors.incoming.get(source) ?? [] : outgoing;
      const outside = edges.filter(edge => {
        const peer = edge[incoming ? 0 : 1];
        return !visible.has(peer) && layout.positions.has(peer);
      });
      if (!outside.length) continue;
      const x = incoming ? a.x - 14 : a.x + layout.cardWidth;
      arrow('M' + x + ',' + y + 'h14', outside.some(edge => context?.links.has(edge)), true);
    }
  }
  wires.style.top = top + 'px';
  wires.setAttribute('width', layout.width);
  wires.setAttribute('height', viewport.clientHeight / zoom + 2 * rowHeight);
  group.replaceChildren(drawing);
  stage.dataset.drawnLinks = count;
}

function renderWindow() {
  if (!layout) return;
  const top = viewport.scrollTop / zoom, left = viewport.scrollLeft / zoom;
  const window = windowFiles(layout, left, top, viewport.clientWidth / zoom, viewport.clientHeight / zoom);
  const visible = new Set(window.files.map(file => file.id));
  const signature = [...visible].join(',') + '|' + window.headings.map(band => band.key).join('|');
  if (signature === previousWindow) return;
  previousWindow = signature;
  for (const [id, button] of mounted) if (!visible.has(id)) {
    if (button === document.activeElement) viewport.focus({ preventScroll: true });
    button.remove();
    mounted.delete(id);
  }
  for (const heading of headings.values()) heading.remove();
  headings.clear();
  for (const band of window.headings) {
    const heading = element('h2', band.key + ' · ' + fmt(band.files.length), 'band-label');
    heading.style.maxWidth = Math.max(160, layout.width - 48) + 'px';
    heading.title = heading.textContent;
    heading.style.top = (band.top + 17) + 'px';
    headings.set(band.key, heading);
    cards.append(heading);
  }
  for (const file of window.files) {
    let button = mounted.get(file.id);
    if (!button) {
      button = createCard(file);
      mounted.set(file.id, button);
      cards.append(button);
    }
    const position = layout.positions.get(file.id);
    button.style.width = layout.cardWidth + 'px';
    button.style.left = position.x + 'px';
    button.style.top = position.y + 'px';
    button.tabIndex = file.id === keyboardId ? 0 : -1;
    button.classList.toggle('external', file.external ?? (file.component !== graph.scope.component));
    button.classList.toggle('related', Boolean(context?.files.has(file.id)));
    button.classList.toggle('dim', Boolean(context && !context.files.has(file.id)));
    button.setAttribute('aria-pressed', String(selected === file.id));
  }
  drawEdges(visible, Math.max(0, top - rowHeight));
}

function schedule() {
  if (!drawing) {
    drawing = true;
    requestAnimationFrame(() => { drawing = false; renderWindow(); });
  }
}

function reveal(id) {
  const position = layout.positions.get(id);
  if (!position) return;
  const x = position.x * zoom, y = position.y * zoom;
  if (y < viewport.scrollTop || y + cardHeight * zoom > viewport.scrollTop + viewport.clientHeight)
    viewport.scrollTop = Math.max(0, y - viewport.clientHeight / 2 + cardHeight * zoom / 2);
  if (x < viewport.scrollLeft || x + layout.cardWidth * zoom > viewport.scrollLeft + viewport.clientWidth)
    viewport.scrollLeft = Math.max(0, x - viewport.clientWidth / 2 + layout.cardWidth * zoom / 2);
  renderWindow();
}

function select(id, focus = false) {
  declarationRequest++;
  $('declarations').open = false;
  $('declaration-list').replaceChildren();
  if (selected === undefined && id !== undefined) returnPosition = [viewport.scrollLeft, viewport.scrollTop];
  selected = id;
  keyboardId = id;
  refreshContext();
  if ($('behavior').value === 'filter') rebuild();
  else { previousWindow = ''; renderWindow(); }
  if (id !== undefined) {
    reveal(id);
    if (focus) mounted.get(id)?.focus({ preventScroll: true });
  } else if ($('behavior').value === 'filter' && returnPosition) viewport.scrollTo(...returnPosition);
  address.hash = id === undefined ? '' : (objectMode ? 'object=' : 'file=') + id;
  history.replaceState(null, '', address);
  renderDetails();
}

async function loadDeclarations(offset = 0) {
  const request = ++declarationRequest, file = selected, list = $('declaration-list');
  const local = { release: graph.release, generation: graph.generation };
  list.textContent = 'Loading objects…';
  try {
    const response = await fetch('/api/artifact?' + new URLSearchParams({ ...local, id: file, limit: 12, memberOffset: offset }));
    const data = await response.json();
    if (request !== declarationRequest) return;
    if (!response.ok) throw new Error(data.error || 'Could not load file objects.');
    list.replaceChildren();
    if (data.members.total) list.append(element('p', 'Objects ' + fmt(offset + 1) + '–' + fmt(offset + data.members.items.length) + ' of ' + fmt(data.members.total)));
    for (const member of data.members.items) {
      const role = member.reference || member.usageOnly ? 'usage' : member.inferred ? 'inferred' : '';
      const link = element('a', [member.name, member.kind, role, 'L' + member.line].filter(Boolean).join(' · '));
      const ref = file + '/' + [member.line, member.kind, member.name.toUpperCase()].join(':');
      link.href = nav.child(local, { ref, execution: 'source' }, { s: 'n:object-0' });
      list.append(link);
    }
    if (!data.members.total) list.textContent = 'No indexed objects in this file.';
    const page = (label, next) => {
      const button = element('button', label, 'btn soft');
      button.onclick = () => loadDeclarations(next);
      list.append(button);
    };
    if (offset > 0) page('Previous objects', Math.max(0, offset - 12));
    if (offset + 12 < data.members.total) page('Next objects', offset + 12);
  } catch (error) { if (request === declarationRequest) list.textContent = error.message; }
}

function investigate() {
  const file = byId.get(selected);
  const scope = { release: graph.release, generation: graph.generation };
  if (file) {
    scope.id = objectMode ? file.artifactId : file.id;
    scope.label = basename(file);
    if (objectMode && file.ref && !file.ref.endsWith('/')) {
      scope.ref = file.ref;
      scope.execution = 'source';
    }
  } else if (objectMode) {
    scope.id = graph.source.id;
    scope.label = basename(graph.source);
  } else {
    scope.component = graph.scope.component;
    scope.label = scope.component;
    const layer = address.searchParams.get('layer');
    if (layer) scope.layer = layer;
  }
  window.ifsInvestigation.open(scope);
}

function renderDetails() {
  const file = byId.get(selected);
  $('hint').hidden = Boolean(file);
  $('clear').hidden = !file;
  $('selection').hidden = !file;
  if (!file) return;
  $('filename').textContent = basename(file);
  $('file-kind').textContent = [file.kind, file.layer, file.component, file.role].filter(Boolean).join(' · ');
  $('path').textContent = file.path + (file.line ? ' · L' + file.line : '');
  const local = { release: graph.release, generation: graph.generation };
  const artifact = objectMode ? file.artifactId : selected;
  const objectScope = objectMode && file.ref && !file.ref.endsWith('/');
  $('ask-selection').textContent = objectScope ? 'Ask about this object' : 'Ask about this file';
  $('impact').href = nav.child(local, { id: artifact, direction: 'both' }, { s: 'n:artifact-' + artifact });
  nav.bindSource($('selection'), local, artifact, file.line || 1);
  if (objectMode) {
    $('artifact').href = '/?' + new URLSearchParams({ ...local, view: 'objects', object: file.ref, execution: 'source' });
    $('objects').href = nav.child(local, { ref: file.ref, execution: 'source' }, { s: 'n:object-0' });
    $('artifact').textContent = 'Inspect object';
    $('objects').textContent = 'Impact preview';
    $('owner-map').hidden = !file.external;
    if (file.external) {
      $('owner-map').href = nav.child(local, { id: file.artifactId, component: file.component, level: 'objects', mode: 'continuous' });
    }
  } else {
    $('artifact').href = '/?' + new URLSearchParams({ ...local, id: selected });
    $('objects').href = nav.child(local, { component: file.component, level: 'objects', mode: 'continuous', id: selected });
  }
  $('focus-links').textContent = ($('behavior').value === 'filter' ? 'Show all ' : 'Focus linked ') + unit;
  $('scope-status').textContent = fmt(context.files.size - 1) + ' related ' + unit + ' · ' + fmt(context.links.size) + ' typed links';
  peerRows = [];
  for (const side of ['outgoing', 'incoming']) {
    if ($('direction').value !== 'both' && $('direction').value !== side) continue;
    for (const [from, to, kind, count, note] of neighbors[side].get(selected) ?? []) {
      const peer = byId.get(side === 'outgoing' ? to : from);
      peerRows.push({ peer, label: (side === 'outgoing' ? 'Uses' : 'Used by') + ' · ' + kind + ' ×' + count + (note ? ' · ' + note : '') });
    }
  }
  $('peer-list').style.height = (peerRows.length * 48) + 'px';
  $('peers').scrollTop = 0;
  renderPeers();
}

function renderPeers() {
  const focusedRow = document.activeElement?.dataset.row;
  const first = Math.max(0, Math.floor($('peers').scrollTop / 48) - 1);
  const last = Math.min(peerRows.length, first + Math.ceil($('peers').clientHeight / 48) + 3);
  const nodes = [];
  for (let i = first; i < last; i++) {
    const { peer, label } = peerRows[i];
    const button = element('button', undefined, 'peer');
    button.style.top = i * 48 + 'px';
    button.dataset.peer = peer.id;
    button.dataset.row = i;
    button.title = peer.path;
    button.append(element('span', basename(peer), 'peer-name'), element('small', label));
    nodes.push(button);
  }
  $('peer-list').replaceChildren(...nodes);
  if (focusedRow !== undefined) nodes.find(node => node.dataset.row === focusedRow)?.focus({ preventScroll: true });
}

function navigatePeer(event) {
  if (!peerRows.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const parent = $('peers'), current = Number(event.target.dataset.row ?? Math.floor(parent.scrollTop / 48));
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? peerRows.length - 1 :
    Math.max(0, Math.min(peerRows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
  if (next * 48 < parent.scrollTop || (next + 1) * 48 > parent.scrollTop + parent.clientHeight) parent.scrollTop = next * 48;
  renderPeers();
  $('peer-list').querySelector('[data-row="' + next + '"]')?.focus({ preventScroll: true });
}

function configureFilters() {
  const form = $('filter-form');
  for (const name of ['kinds', 'relations']) {
    const values = new Set((address.searchParams.get(name) || '').split(',').filter(Boolean));
    const choices = name === 'kinds' ? graph.scope.kinds : graph.scope.relationKinds;
    form.elements[name].replaceChildren(new Option('All', '', false, !values.size),
      ...[...new Set([...choices, ...values])].map(item => new Option(item, item, false, values.has(item))));
  }
  form.elements.q.value = address.searchParams.get('q') || '';
  form.elements.layer.value = address.searchParams.get('layer') || '';
  form.elements.neighbors.checked = address.searchParams.get('neighbors') !== '0';
  form.onsubmit = event => {
    event.preventDefault();
    const next = new URL(address);
    for (const key of ['q', 'layer', 'neighbors', 'kinds', 'relations']) {
      const control = form.elements[key];
      const value = control.multiple ? [...control.selectedOptions].map(option => option.value).filter(Boolean).join(',') :
        control.type === 'checkbox' ? control.checked ? '' : '0' : control.value.trim();
      if (value) next.searchParams.set(key, value);
      else next.searchParams.delete(key);
    }
    next.hash = '';
    location.assign(next);
  };
}

function keyboard(event) {
  if (!ordered.length) return;
  const current = event.target.closest('[data-file]');
  const active = current ? Number(current.dataset.file) : keyboardId;
  const firstVisible = mounted.keys().next().value;
  const index = ordinal.get(active) ?? ordinal.get(firstVisible) ?? 0;
  const delta = { ArrowUp: -layout.columns, ArrowDown: layout.columns, ArrowLeft: -1, ArrowRight: 1 };
  if (event.key === 'Enter' && !current) { event.preventDefault(); select(ordered[index].id, true); return; }
  if (!(event.key in delta) && !['Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? ordered.length - 1 : Math.max(0, Math.min(ordered.length - 1, index + delta[event.key]));
  keyboardId = ordered[next].id;
  previousWindow = '';
  reveal(keyboardId);
  mounted.get(keyboardId)?.focus({ preventScroll: true });
}

function find(event) {
  event.preventDefault();
  const text = $('find').value.trim().toLowerCase();
  if (!text) { $('find-status').textContent = ''; return; }
  if (text !== searchText) {
    searchText = text;
    searchIndex = -1;
    searchMatches = files.filter(file => file.path.toLowerCase().includes(text) || file.component.toLowerCase().includes(text) || file.label?.toLowerCase().includes(text));
  }
  if (!searchMatches.length) { $('find-status').textContent = 'No matching ' + unit; return; }
  searchIndex = (searchIndex + 1) % searchMatches.length;
  select(searchMatches[searchIndex].id);
  $('find-status').textContent = fmt(searchIndex + 1) + ' of ' + fmt(searchMatches.length);
}

function changeZoom(next) {
  const anchor = selected ?? mounted.keys().next().value;
  zoom = Math.max(.6, Math.min(1.6, Math.round(next * 10) / 10));
  stage.style.zoom = zoom;
  $('zoom-reset').textContent = Math.round(zoom * 100) + '%';
  $('zoom-in').disabled = zoom === 1.6;
  $('zoom-out').disabled = zoom === .6;
  rebuild();
  reveal(anchor);
}

async function start() {
  restoreSettings();
  updateNavigation();
  const response = await fetch((objectMode ? '/api/file-object-graph?' : '/api/component-file-graph?') + address.searchParams);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Unable to load this component.');
  graph = payload;
  files = graph.files;
  byId = new Map(files.map(file => [file.id, file]));
  neighbors = adjacency(graph.links);
  address.searchParams.set('generation', graph.generation);
  address.searchParams.set('release', graph.release);
  history.replaceState(null, '', address);
  updateNavigation();
  $('title').textContent = objectMode ? graph.source.path.split('/').at(-1) + ' object map' : graph.scope.component + ' file map';
  document.title = $('title').textContent + ' · Floorplan';
  $('release').textContent = graph.label + ' / ' + (objectMode ? graph.source.component + ' / ' + graph.source.layer + ' source' : 'Continuous canvas');
  $('totals').textContent = fmt(graph.scope.total) + (objectMode ? ' file objects' : ' component files') + ' · ' + fmt(graph.scope.neighbors) + ' external neighbors · ' + fmt(graph.links.length) + ' typed links';
  if (objectMode) {
    $('filters-open').hidden = true;
    $('declarations').hidden = true;
    $('empty').textContent = 'No indexed objects or object links in this file.';
    $('hint').textContent = 'Select an object to inspect its source-layer relationships.';
    document.querySelector('.detail-head h2').textContent = 'Object details';
    document.querySelector('aside').setAttribute('aria-label', 'Selected object');
    viewport.setAttribute('aria-label', 'Continuous object canvas. Arrow keys navigate objects. Enter selects an object.');
    $('find').placeholder = 'Find an object on the canvas';
    $('find').setAttribute('aria-label', $('find').placeholder);
  } else configureFilters();
  rebuild();
  const match = (objectMode ? /^#object=(\d+)$/ : /^#file=(\d+)$/).exec(address.hash);
  if (match && byId.has(Number(match[1]))) select(Number(match[1]));
  cards.addEventListener('click', event => {
    const card = event.target.closest('[data-file]');
    if (card) select(Number(card.dataset.file) === selected ? undefined : Number(card.dataset.file), true);
  });
  $('peer-list').addEventListener('click', event => {
    const button = event.target.closest('[data-peer]');
    if (button) select(Number(button.dataset.peer), true);
  });
  viewport.addEventListener('keydown', keyboard);
  viewport.addEventListener('scroll', schedule, { passive: true });
  $('peers').addEventListener('scroll', renderPeers, { passive: true });
  $('peers').addEventListener('keydown', navigatePeer);
  $('find-form').addEventListener('submit', find);
  $('ask-map').onclick = investigate;
  $('ask-map').disabled = false;
  $('ask-selection').onclick = investigate;
  $('clear').onclick = () => { select(undefined); viewport.focus(); };
  $('declarations').ontoggle = () => { if ($('declarations').open) loadDeclarations(); };
  $('focus-links').onclick = () => {
    const control = $('behavior');
    control.value = control.value === 'filter' ? 'highlight' : 'filter';
    control.dispatchEvent(new Event('change'));
  };
  $('band').onchange = () => {
    const band = layout.bands[Number($('band').value)];
    if (band) { viewport.scrollTo(0, band.top * zoom); renderWindow(); }
    $('band').value = '';
  };
  for (const key of settings) $(key).addEventListener(['color', 'strength', 'stroke'].includes(key) ? 'input' : 'change', changeSettings);
  $('zoom-out').onclick = () => changeZoom(zoom - .2);
  $('zoom-in').onclick = () => changeZoom(zoom + .2);
  $('zoom-reset').onclick = () => changeZoom(1);
  for (const key of ['settings', 'filters']) $(key + '-open').onclick = () => $(key).showModal();
  for (const close of document.querySelectorAll('[data-close]')) close.onclick = () => close.closest('dialog').close();
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.target.closest?.('dialog') && !document.querySelector('dialog[open]') && event.target.tagName !== 'INPUT') select(undefined);
  });
  let lastWidth = viewport.clientWidth;
  new ResizeObserver(() => {
    if (viewport.clientWidth !== lastWidth) { lastWidth = viewport.clientWidth; rebuild(); }
    else { previousWindow = ''; renderWindow(); }
    if (selected !== undefined) renderPeers();
  }).observe(viewport);
  stage.dataset.files = files.length;
  stage.dataset.links = graph.links.length;
}

const theme = window.floorplanTheme;
const showTheme = () => { $('theme').textContent = 'Theme · ' + theme.get(); };
showTheme();
$('theme').onclick = () => { const options = ['auto', 'light', 'dark']; theme.set(options[(options.indexOf(theme.get()) + 1) % 3]); showTheme(); };
start().catch(error => { $('totals').textContent = error.message; });
