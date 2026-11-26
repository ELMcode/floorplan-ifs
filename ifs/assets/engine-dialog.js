'use strict';

let engineRelease = -1, engineSignature, enginePending;
const engineNotices = new Map();
const kitUrl = 'https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit';

function buildName(copy) {
  return copy.target + ' · ' + (copy.build ? 'build ' + copy.build : 'build unreported');
}

function recommendedEngine(selection) {
  if (!selection) return;
  const offers = selection.offers.filter(copy => copy.download && copy.build);
  return [...offers, ...selection.installed].filter(copy => selection.targets.includes(copy.target))
    .sort((a, b) => selection.targets.indexOf(a.target) - selection.targets.indexOf(b.target) ||
      (b.build || '').localeCompare(a.build || '', 'en', { numeric: true }))[0];
}

function externalEngineLink(label, address) {
  const link = anchor(label, address, 'link');
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function engineControl(control, enabled = true) {
  control.dataset.engineEnabled = String(enabled);
  control.disabled = !enabled;
  return control;
}

function buildKey(build) { return build.target + '/' + (build.build || ''); }
function engineNoticeKey(index) { return state.info.generation + '/' + index; }

function localEngineCopy(selection, build) {
  const same = copy => copy && ((build.id && copy.id === build.id) ||
    (build.build && copy.target === build.target && copy.build === build.build));
  return same(selection.selected) ? selection.selected : selection.installed.find(same);
}

function engineInstallStatus(job) {
  if (job.phase === 'download') {
    const size = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB';
    return 'Downloading ' + size(job.received || 0) + (job.total ? ' of ' + size(job.total) : '') + ' from IFS…';
  }
  return { verify: 'Verifying the exact build, signature and release…', register: 'Selecting the verified engine…' }[job.phase] || 'Connecting to IFS…';
}

function showEngineDownload() {
  const job = state.info?.generatorInstall ?? enginePending?.job;
  const body = $('engine-details');
  for (const control of body.querySelectorAll('[data-engine-enabled]')) {
    control.disabled = Boolean(job || enginePending) || control.dataset.engineEnabled !== 'true';
  }
  for (const progress of body.querySelectorAll('[data-engine-progress]')) {
    const active = job && Number(job.release) === engineRelease && buildKey(job) === progress.dataset.engineProgress;
    progress.hidden = !active;
    if (!active) continue;
    const card = progress.parentElement;
    card.querySelector('.engine-notice')?.remove();
    const action = card.querySelector('button');
    if (action) action.textContent = 'Installing ' + buildName(job);
    const bar = progress.querySelector('progress'), text = engineInstallStatus(job);
    if (job.phase === 'download' && job.total) { bar.max = job.total; bar.value = job.received || 0; }
    else bar.removeAttribute('value');
    bar.setAttribute('aria-valuetext', text);
    if (progress.lastElementChild.textContent !== text) progress.lastElementChild.textContent = text;
  }
}

function compatibilityText(release) {
  const targets = release.studioSelection?.targets ?? [];
  if (targets.length > 1) return 'Preferred target ' + targets[0] + '. Compatible fallback ' + targets.slice(1).join(', ') + '.';
  return targets.length ? 'Compatible target ' + targets[0] + '.' : 'Set the IFS target in workspace settings to match an engine.';
}

function engineUnavailable(release) {
  return {
    'selection-missing': 'The previously selected build is unavailable. Choose Automatic or an installed build below.',
    'missing-engine': 'No compatible engine is installed.',
    'missing-java': 'Install Java 11 or newer, then refresh local engines.',
    'missing-verifier': 'Install the IFS Cloud Development Kit for its signature verifier, then refresh local engines.',
    'discovery-error': 'Engine discovery failed. Refresh local engines to retry.',
  }[release.studioEngine?.status] || 'Native validation is unavailable.';
}

function engineOverview(release) {
  const selection = release.studioSelection, selected = selection?.selected, status = release.studioEngine;
  const grid = el('div', undefined, 'engine-overview');
  const fact = (label, value, detail) => {
    const box = el('section', undefined, 'engine-fact');
    box.append(el('h3', label), el('strong', value), el('p', detail));
    grid.append(box);
  };
  fact('Workspace release', selection?.value || release.label, selection?.basis || 'Workspace configuration');
  const mode = selection?.mode && selection.mode !== 'auto' ? 'Manually selected' : 'Automatically selected';
  const active = release.studio ? selected || { target: release.studio, build: status?.build } : null;
  const location = selected?.location || ({ configured: 'Workspace configuration', 'development-kit': 'IFS Cloud Development Kit' }[status?.source]);
  fact('Active validation engine', active ? buildName(active) : 'No active engine', active ? [mode, location].filter(Boolean).join(' · ') :
    (selected ? 'Selected ' + buildName(selected) + '. ' : '') + engineUnavailable(release));
  return grid;
}

function studioReviewHint(release) {
  const target = release.studioReviewTarget;
  if (!target) return null;
  const desktop = release.studioDesktop;
  const action = desktop?.offlineProject ? 'Open review project in offline Studio' : desktop?.launchAvailable ? 'Prepare copy and open Studio' : 'Download Studio review copy';
  const text = el('p');
  text.append(el('strong', 'Developer Studio review. '), (desktop ? 'Detected edition ' + desktop.edition + (desktop.build ? ', build ' + desktop.build : '') + '. ' : '') +
    'From an artifact, open Tools and choose “' + action + '”. Confirm ' + target + ' in Project Properties before validation.');
  return text;
}

function renderEngineNotice(card, key) {
  const notice = engineNotices.get(engineNoticeKey(engineRelease));
  if (!notice || notice.key !== key) return;
  const status = el('p', notice.text, 'engine-notice ' + notice.kind);
  status.setAttribute('role', 'status');
  card.append(status);
}

function renderBuildCard(release, build, recommended) {
  const selection = release.studioSelection, key = buildKey(build), index = engineRelease;
  const card = el('section', undefined, recommended ? 'engine-build recommended' : 'engine-build');
  card.dataset.build = key;
  const local = localEngineCopy(selection, build);
  const ready = local && selection.selected?.id === local.id && release.studio;
  const job = state.info.generatorInstall ?? enginePending?.job;
  if (recommended && ready && !(job?.release === index && buildKey(job) === key)) {
    card.className = 'engine-ready';
    card.append(icon('check'));
    if (engineNotices.get(engineNoticeKey(index))?.key === key) renderEngineNotice(card, key);
    else card.append(el('p', 'The recommended engine is active.'));
    return card;
  }
  if (recommended) card.append(el('h3', 'Recommended engine'));
  card.append(el('strong', buildName(build)));
  if (ready && engineNotices.get(engineNoticeKey(index))?.key !== key) card.append(el('p', 'In use for ' + release.label + ' · ' + local.location + '.'));
  if (!ready) {
    const name = (local ? 'Use installed ' : 'Install and use ') + buildName(build);
    const route = local ? url('/api/studio/select', { build: local.id }, index) :
      url('/api/studio/install', { target: build.target, build: build.build }, index);
    const enabled = local ? !['missing-java', 'missing-verifier'].includes(release.studioEngine?.status) : selection.canInstall;
    const notice = engineNotices.get(engineNoticeKey(index));
    const action = button(notice?.kind === 'error' && notice.key === key ? 'Retry · ' + name : name,
      () => runEngineAction(route, index, { key, job: local ? null : { release: index, target: build.target, build: build.build, phase: 'connect' } }));
    if (recommended) action.className = 'btn primary';
    engineControl(action, enabled);
    card.append(el('p', local ? 'Switch this session to the copy in ' + local.location + '.' :
      'Floorplan downloads this build from IFS, verifies it and selects it for ' + release.label + '.'), action);
    if (!enabled) {
      const prereqs = selection.prerequisites;
      const missing = [!prereqs?.java && 'Java 11 or newer', !prereqs?.verifier && 'the IFS Cloud Development Kit signature verifier'].filter(Boolean);
      card.append(el('p', 'Required for installation and validation: ' + (missing.join(' and ') || 'Java and the IFS signature verifier') + '.'));
    }
  }
  const progress = el('div', undefined, 'engine-progress');
  progress.dataset.engineProgress = key;
  progress.hidden = true;
  const bar = el('progress');
  bar.setAttribute('aria-label', 'Installing ' + buildName(build));
  const label = el('span');
  label.setAttribute('role', 'status');
  progress.append(bar, label);
  card.append(progress);
  renderEngineNotice(card, key);
  return card;
}

function engineManual(release, recommended, open) {
  const selection = release.studioSelection, index = engineRelease;
  const panel = el('details', undefined, 'engine-manual');
  panel.id = 'engine-manual';
  panel.open = open;
  panel.append(el('summary', 'Installed builds and manual catalogue'));
  if (selection) {
    const label = el('label', 'Installed engine for this session');
    const select = el('select');
    select.id = 'engine-choice-' + index;
    select.add(new Option('Automatic' + (selection.automatic ? ' · ' + buildName(selection.automatic) : ''), 'auto'));
    const installed = selection.installed.filter(copy => selection.targets.includes(copy.target));
    for (const copy of installed) select.add(new Option(buildName(copy) + ' · ' + copy.location, copy.id));
    if (selection.mode !== 'auto' && !selection.selected) select.add(new Option('Previously selected build unavailable', selection.mode));
    select.value = selection.mode;
    select.onchange = () => runEngineAction(url('/api/studio/select', { build: select.value }, index), index);
    label.append(engineControl(select, installed.length > 0 || selection.mode !== 'auto'));
    panel.append(label);
    const other = selection.installed.filter(copy => !selection.targets.includes(copy.target));
    if (other.length) {
      panel.append(el('h3', 'Installed for other releases'));
      for (const copy of other) panel.append(el('p', buildName(copy) + ' · ' + copy.location + ' · Incompatible with ' + (selection.value || release.label) + '.'));
    }
    panel.append(el('h3', 'IFS download catalogue'));
    for (const offer of selection.offers) {
      const compatible = selection.targets.includes(offer.target);
      const isRecommended = recommended && buildKey(offer) === buildKey(recommended);
      const card = compatible && offer.download && offer.build && !isRecommended ? renderBuildCard(release, offer, false) :
        el('section', undefined, 'engine-build');
      if (!card.childElementCount) card.append(el('strong', buildName(offer)));
      card.append(el('p', (compatible ? 'Compatible with ' : 'Incompatible with ') + (selection.value || release.label) + (isRecommended ? ' · Recommended above.' : '.')));
      if (offer.download) card.append(externalEngineLink('Download .jar manually', offer.download));
      panel.append(card);
    }
    if (!selection.offers.length) panel.append(el('p', 'The saved IFS catalogue contains no builds.'));
    panel.append(el('p', 'A manual .jar download saves an archive. To use a local archive, configure it as a workspace build and refresh local engines.'));
  }
  const kit = el('p', 'The IFS Cloud Development Kit is the official VS Code extension that supplies the engine catalogue and signature verifier. In VS Code, run ');
  kit.append(el('kbd', 'IFS: Select Code Generator Target Version'), ' to update its targets. ',
    externalEngineLink('Open the VS Code extension', kitUrl));
  panel.append(kit);
  const review = studioReviewHint(release);
  if (review && release.studio) panel.append(review);
  return panel;
}

function engineStateSignature(items) {
  const release = items[engineRelease];
  return JSON.stringify([state.info?.generation, items.map(item => item.label), release?.studioSelection, release?.studioEngine, release?.studioDesktop]);
}

function renderEngines(index = engineRelease) {
  const body = $('engine-details'), items = state.info?.releases || [];
  const open = index === engineRelease && Boolean($('engine-manual')?.open);
  engineRelease = items[index] ? index : items.length - 1;
  engineSignature = engineStateSignature(items);
  body.replaceChildren();
  if (!items.length) { body.append(el('p', 'Release status appears once your workspace is indexed.')); return; }
  const release = items[engineRelease], selection = release.studioSelection;
  const label = el('label', 'Workspace', 'engine-workspace');
  const picker = el('select');
  picker.id = 'engine-workspace';
  items.forEach((item, i) => picker.add(new Option(item.label, i)));
  picker.value = String(engineRelease);
  picker.onchange = () => { renderEngines(Number(picker.value)); $('engine-workspace').focus(); };
  label.append(picker);
  body.append(label, engineOverview(release), el('p', compatibilityText(release)));
  const recommended = recommendedEngine(selection);
  if (recommended) body.append(renderBuildCard(release, recommended, true));
  else if (!release.studio) body.append(el('p', 'Static analysis is available. The local catalogue has no downloadable build for this release.'));
  if (!release.studio) { const review = studioReviewHint(release); if (review) body.append(review); }
  body.append(engineManual(release, recommended, open));
  const footer = el('div', undefined, 'engine-footer');
  const refresh = button('Refresh local engines', () => runEngineAction('/api/studio/refresh', engineRelease));
  refresh.id = 'refresh-local-engines';
  footer.append(engineControl(refresh), externalEngineLink('IFS Development Tools licence', 'https://developer.ifs.com/assets/pages/development_license_agreement.pdf'));
  body.append(footer);
  renderEngineNotice(body, '');
  showEngineDownload();
}

async function runEngineAction(route, index, { key = '', job = null } = {}) {
  if (enginePending) return;
  const generation = state.info.generation, noticeKey = engineNoticeKey(index);
  enginePending = { job };
  engineNotices.delete(noticeKey);
  showEngineDownload();
  let refreshed = false;
  try {
    const result = await request(route, { method: 'POST', headers: { 'x-ifs-token': state.info.token } });
    state.info = await request('/api/state');
    refreshed = true;
    if (state.info.generation !== generation) throw new Error('The workspace index changed. Check the active release and engine.');
    const selected = result.studioSelection?.selected;
    const text = job && selected ? 'Installed, verified and selected for ' + state.info.releases[index].label + '.' :
      route.includes('/select?') ? (result.studioSelection?.mode === 'auto' ? 'Automatic selection restored.' : 'Engine selected for this session.') : 'Local engines refreshed.';
    engineNotices.set(noticeKey, { key, kind: 'success', text });
  } catch (error) {
    engineNotices.set(noticeKey, { key, kind: 'error', text: error.message });
  } finally {
    enginePending = undefined;
    updateEngineIndicator();
    if ($('engine-dialog').open) {
      const focused = document.activeElement, restore = !focused || focused === document.body || $('engine-details').contains(focused);
      renderEngines();
      if (restore && index === engineRelease) {
        const target = [...$('engine-details').querySelectorAll('[data-build]')].find(card => card.dataset.build === key);
        if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }); }
        else (route.includes('/select?') ? $('engine-choice-' + index) : $('refresh-local-engines'))?.focus({ preventScroll: true });
      }
    }
  }
  if (refreshed && state.focus?.kind === 'finding') await loadFindingContext(state.focus);
  else if (refreshed && state.focus?.kind === 'component') loadComponentDetails(state.focus);
  else if (refreshed && state.focus && state.focus.kind !== 'object') await loadDetail();
}

function syncEngineDialog() {
  if (!enginePending && engineSignature !== engineStateSignature(state.info?.releases || [])) renderEngines();
  else showEngineDownload();
}
