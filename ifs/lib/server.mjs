import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkIndexedInputs, indexRelease, prepareCache, readSource, resolveReleaseRoots } from './index.mjs';
import { decode } from './parse.mjs';
import { compareReleases, componentSummary, describeArtifact, impact, linkOccurrences, listChanges, listIssues, searchArtifacts, shortestPath } from './queries.mjs';
import { renderIfsMap } from './map.mjs';
import { componentNeighbors, fileNeighbors } from './file-trail.mjs';
import { oracleTargets } from './oracle-targets.mjs';
import { projectionContract } from './projection-contract.mjs';
import { sourceDiff } from './diff.mjs';
import { selectedEvidence, askArtifact } from './ask.mjs';
import { buildInvestigation, investigationHistory } from './investigate.mjs';
import { rememberTicketDirectory } from './investigate-ticket.mjs';
import { runInvestigation } from './investigation-loop.mjs';
import { findRepositoryLiteral } from './investigation-literal.mjs';
import { createAskSession } from './ask-providers.mjs';
import { listReplay, migrationReplay } from './migration.mjs';
import { inspectObject, objectImpact, searchSymbols } from './symbols.mjs';
import { indexedTrace } from './indexed-trace.mjs';
import { dependencyPathExample, routineTraceExample } from './trace-examples.mjs';
import { inspectPatchAnchors } from './patch-impact.mjs';
import { upgradeStage, withBaselineCust } from './upgrade-inputs.mjs';
import { browseWindowsFolder } from './setup.mjs';
import { snapshotStore } from './snapshot.mjs';
import { renderBlueprint, reviewBlueprint } from './blueprint.mjs';
import { blueprintFiles, blueprintSource, relatedBlueprintTests, resolveBlueprintSource, verifyBlueprintLinks } from './blueprint-sources.mjs';
import { draftLimit, sourceIdentity } from './blueprint-model.mjs';
import { reviewKey, reviewStore } from './review.mjs';
import { studioDiagnostics } from './studio.mjs';
import { discoverStudioEngine, selectStudioEngine, studioTarget } from './studio-engine.mjs';
import { installStudioBuild } from './studio-install.mjs';
import { studioSources, studioSupports } from './studio-sources.mjs';
import { discoverStudioDesktop, studioReviewBundle } from './studio-review.mjs';
import { createStudioHandoff, studioReviewDirectory } from './studio-handoff.mjs';
import { componentDirectory } from './components.mjs';
import { componentDetail } from './component-detail.mjs';
import { continuousFileGraph } from './component-file-map.mjs';
import { fileObjectMap } from './file-object-map.mjs';
import { findingContext } from './finding-context.mjs';
import { findReportedSources } from './evidence-source.mjs';
import { changeDirectoryPage, changePage, contributorPage, localFileHistory, localReleaseHistory, ticketQueryShape } from './change-history.mjs';

const floorplanAssets = new URL('../../skills/floorplan/assets/', import.meta.url);
const assets = new Map([
  ['/setup.js', ['setup.js', 'text/javascript; charset=utf-8']],
  ['/setup', ['setup.html', 'text/html; charset=utf-8']],
  ['/', ['workbench.html', 'text/html; charset=utf-8']],
  ['/graph-exchange', ['graph-exchange.html', 'text/html; charset=utf-8']],
  ['/graph-exchange.css', ['graph-exchange.css', 'text/css; charset=utf-8']],
  ['/graph-exchange.js', ['graph-exchange.js', 'text/javascript; charset=utf-8']],
  ['/graph-model.mjs', [new URL('./graph-model.mjs', import.meta.url), 'text/javascript; charset=utf-8']],
  ['/workbench.css', ['workbench.css', 'text/css; charset=utf-8']],
  ['/ai-destination.js', ['ai-destination.js', 'text/javascript; charset=utf-8']],
  ['/workbench.js', ['workbench.js', 'text/javascript; charset=utf-8']],
  ['/engine-dialog.js', ['engine-dialog.js', 'text/javascript; charset=utf-8']],
  ['/engine-dialog.css', ['engine-dialog.css', 'text/css; charset=utf-8']],
  ...['upgrade-evidence', 'upgrade-import', 'config-reports', 'ifs-tools'].map(name =>
    ['/' + name + '.mjs', [name + '.mjs', 'text/javascript; charset=utf-8']]),
  ['/oracle-evidence.mjs', ['oracle-evidence.mjs', 'text/javascript; charset=utf-8']],
  ['/oracle-panel.js', ['oracle-panel.js', 'text/javascript; charset=utf-8']],
  ['/projection-metadata.mjs', ['projection-metadata.mjs', 'text/javascript; charset=utf-8']],
  ['/studio-output.mjs', [new URL('./studio-output.mjs', import.meta.url), 'text/javascript; charset=utf-8']],
  ['/index-picker.js', ['index-picker.js', 'text/javascript; charset=utf-8']],
  ['/local-assistant.js', ['local-assistant.js', 'text/javascript; charset=utf-8']],
  ['/investigation-drawer.js', ['investigation-drawer.js', 'text/javascript; charset=utf-8']],
  ['/investigation-drawer.css', ['investigation-drawer.css', 'text/css; charset=utf-8']],
  ['/advanced.js', ['advanced.js', 'text/javascript; charset=utf-8']],
  ['/blueprint-draft.mjs', ['blueprint-draft.mjs', 'text/javascript; charset=utf-8']],
  ['/blueprint-step.mjs', ['blueprint-step.mjs', 'text/javascript; charset=utf-8']],
  ['/artifact-kinds.mjs', [new URL('./artifact-kinds.mjs', import.meta.url), 'text/javascript; charset=utf-8']],
  ['/blueprint-model.mjs', [new URL('./blueprint-model.mjs', import.meta.url), 'text/javascript; charset=utf-8']],
  ['/component-details.js', ['component-details.js', 'text/javascript; charset=utf-8']],
  ['/continuous-map.css', ['continuous-map.css', 'text/css; charset=utf-8']],
  ['/continuous-map.js', ['continuous-map.js', 'text/javascript; charset=utf-8']],
  ['/ifs-map-source.css', ['ifs-map-source.css', 'text/css; charset=utf-8']],
  ['/ifs-map-source.js', ['ifs-map-source.js', 'text/javascript; charset=utf-8']],
  ['/continuous-layout.mjs', ['continuous-layout.mjs', 'text/javascript; charset=utf-8']],
  ['/source-comparison.js', ['source-comparison.js', 'text/javascript; charset=utf-8']],
  ['/change-history.js', ['change-history.js', 'text/javascript; charset=utf-8']],
  ['/finding-context.js', ['finding-context.js', 'text/javascript; charset=utf-8']],
  ['/finding-guidance.js', ['finding-guidance.js', 'text/javascript; charset=utf-8']],
  ['/floorplan/design.css', [new URL('design.css', floorplanAssets), 'text/css; charset=utf-8']],
  ['/floorplan/theme.js', [new URL('theme.js', floorplanAssets), 'text/javascript; charset=utf-8']],
  ...['logo', 'favicon'].map(name => ['/floorplan/' + name + '.png', [new URL(name + '.png', floorplanAssets), 'image/png']]),
  ...['inter', 'jetbrains-mono'].flatMap(family => ['latin', 'latin-ext'].map(subset => {
    const name = family + '-' + subset + '-wght-normal.woff2';
    return ['/floorplan/fonts/' + name, [new URL('vendor/fonts/' + name, floorplanAssets), 'font/woff2']];
  })),
]);
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const integer = value => /^\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
const fileUrl = filename => 'vscode://file/' + filename.replaceAll('\\', '/').split('/').map((part, i) =>
  i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)).join('/').replace(/^\//, '');

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' });
  res.end(body);
}

function json(res, status, payload) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(payload));
}

export function serveWorkbenchAsset(route, res) {
  const asset = assets.get(route);
  if (!asset) return false;
  const [name, type] = asset;
  res.setHeader('Content-Security-Policy', policy);
  send(res, 200, type, readFileSync(name instanceof URL ? name : new URL('../assets/' + name, import.meta.url)));
  return true;
}

function mapNotice(res, status, heading, message, refresh = false) {
  res.setHeader('Content-Security-Policy', policy);
  if (refresh) { res.setHeader('Refresh', '4'); res.setHeader('Retry-After', '4'); }
  return send(res, status, 'text/html; charset=utf-8', '<!doctype html><html lang="en"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + heading + ' · Floorplan IFS</title>' +
    '<link rel="stylesheet" href="/floorplan/design.css"><link rel="stylesheet" href="/workbench.css">' +
    '<script src="/floorplan/theme.js"></script><main class="shell"><section class="hero"><div><h1>' + heading +
    '</h1><p>' + message + '</p><a class="btn soft" href="/">Open IFS workbench</a></div></section></main></html>');
}

function revealFolder(folder) {
  const command = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'explorer.exe') :
    process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
  return new Promise((resolve, reject) => {
    const child = spawn(command, [folder], { detached: true, windowsHide: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

function serviceError(error) {
  const codes = ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'OUTSIDE_ROOT', 'SOURCE_CHANGED', 'SIZE_LIMIT', 'CACHE_OVERLAP'];
  return codes.includes(error.code) ? error.code : 'INDEX_ERROR';
}

export function createWorkbench(config, { server = http.createServer(), onProgress = () => {}, localAi, aiLocalOnly = false, discoverAskClis, cacheDir, revealCache = revealFolder, validateStudio = studioDiagnostics,
  discoverStudio = discoverStudioEngine, discoverDesktopStudio = () => discoverStudioDesktop({ includeLauncher: true }),
  openStudioReview = createStudioHandoff(), studioReviewDir = studioReviewDirectory(), installStudio = installStudioBuild } = {}) {
  if (!Array.isArray(config) || !config.length || config.length > 2) throw new Error('Configure one or two IFS releases.');
  if (config.some(entry => !entry || typeof entry.label !== 'string' || !entry.label.trim()) ||
      new Set(config.map(entry => entry.label.trim())).size !== config.length) throw new Error('Release labels must be unique and non-empty.');
  const token = randomBytes(24).toString('base64url');
  let indexes = [];
  let comparison;
  let generation = randomBytes(6).readUIntBE(0, 6);
  let progress = null;
  let failure = null;
  let running;
  let scanController;
  let asking = false;
  let investigationPreviews = 0, investigationEpoch = new AbortController();
  function invalidateInvestigations() {
    investigationEpoch.abort();
    investigationEpoch = new AbortController();
  }
  const ai = createAskSession({ initial: localAi, localOnly: aiLocalOnly || config.some(entry => entry.aiLocalOnly === true),
    discover: discoverAskClis });
  let validating = false;
  let installing;
  let studioEngines = [], studioDesktop, discoveringStudio;
  const studioSelections = new Map();
  let activeStudioReview;
  let replay, replayRun, replayProgress, replayError;
  let attachingDelivery = false, browsingDelivery = false;
  let readingApiReport = false;
  let historyRequests = 0;
  config = withBaselineCust(config);
  let destination;
  let initialized = false, snapshot;
  const plans = new Map();
  const directories = new WeakMap();
  const traceExamples = new WeakMap();
  let reviews;

  function refreshStudio() {
    if (!discoveringStudio) {
      const engines = config.map(release => Promise.resolve().then(() => discoverStudio(release))
        .catch(() => ({ status: { status: 'discovery-error', target: studioTarget(release) } })));
      discoveringStudio = Promise.all([Promise.all(engines), Promise.resolve().then(discoverDesktopStudio).catch(() => null)])
        .then(results => { [studioEngines, studioDesktop] = results; }).finally(() => { discoveringStudio = undefined; });
    }
    return discoveringStudio;
  }

  const selectedStudio = release => selectStudioEngine(studioEngines[release], studioSelections.get(release));
  const reviewTarget = (release, backend = selectedStudio(release)) => backend?.inventory ? backend.status.target : studioTarget(config[release]);

  function studioMetadata(release) {
    const { launcher, ...desktop } = studioDesktop ?? {};
    const backend = selectedStudio(release);
    return { studio: backend?.engine?.expectedTarget, studioEngine: backend?.status, studioSelection: backend?.selectionInfo,
      studioReviewTarget: reviewTarget(release, backend),
      studioDesktop: studioDesktop ? { ...desktop, launchAvailable: Boolean(launcher),
        ...(config[release].studio?.offlineDesktop && { offlineProject: true }) } : null };
  }

  async function indexedSource(index, id) {
    const file = index.files[id];
    if (!file) return null;
    const bytes = await readSource(index, id).catch(() => null);
    if (!bytes || createHash('sha256').update(bytes).digest('base64url') !== file.hash) return null;
    return decode(bytes);
  }

  function refresh() {
    if (running) return running;
    failure = null;
    scanController = new AbortController();
    invalidateInvestigations();
    const { signal } = scanController;
    // A fresh scan can be as large as the previous generation. Release it before rebuilding.
    indexes = [];
    comparison = undefined;
    replay = undefined;
    replayError = undefined;
    generation++;
    progress = { phase: 'discover', label: config[0].label };
    running = (async () => {
      await refreshStudio();
      const next = [];
      destination = cacheDir ? await prepareCache(cacheDir, config) : undefined;
      reviews ??= await reviewStore(destination);
      const store = destination ? await snapshotStore(destination, config) : null;
      let saved = !initialized && store ? await store.read() : null;
      signal.throwIfAborted();
      initialized = true;
      let checks;
      if (saved) {
        indexes = saved;
        if (saved.length === 2) comparison = compareReleases(...saved);
        snapshot = 'checking';
        progress = null;
        checks = await Promise.all(saved.map(index => checkIndexedInputs(index, signal).catch(() => ({ fresh: false }))));
        signal.throwIfAborted();
        if (checks.every(result => result.fresh)) {
          if (comparison) comparison.risks.push(...await inspectPatchAnchors(...saved));
          signal.throwIfAborted();
          snapshot = 'current';
          return;
        }
        snapshot = 'refreshing';
      } else snapshot = undefined;
      for (const [i, release] of config.entries()) {
        if (checks?.[i].fresh) { next.push(saved[i]); continue; }
        progress = { phase: 'discover', label: release.label };
        onProgress(progress);
        next.push(await indexRelease({ ...release, cacheDir: destination, signal }, value => { progress = value; onProgress(value); }));
      }
      let updated;
      if (next.length === 2) {
        progress = { phase: 'compare' };
        updated = compareReleases(next[0], next[1]);
        updated.risks.push(...await inspectPatchAnchors(next[0], next[1]));
      }
      signal.throwIfAborted();
      if (saved) { invalidateInvestigations(); generation++; }
      indexes = next;
      comparison = updated;
      if (store) {
        saved = null;
        snapshot = 'writing';
        progress = null;
        try { snapshot = await store.save(next) ? 'current' : 'write-failed'; }
        catch { snapshot = 'write-failed'; }
      }
    })().catch(error => {
      if (signal.aborted) {
        initialized = false;
        snapshot = 'cancelled';
        comparison = undefined;
        indexes = [];
        return;
      }
      failure = serviceError(error);
      onProgress({ phase: 'error', code: failure });
    }).finally(() => {
      progress = null;
      running = null;
      scanController = undefined;
    });
    return running;
  }

  function startReplay() {
    if (replayRun) return;
    const [before, after] = indexes;
    replayError = undefined;
    replayProgress = { phase: 'discover' };
    replayRun = migrationReplay(config, before, after, { cacheDir: destination,
      onProgress(value) { replayProgress = value; } })
      .then(result => { replay = result; })
      .catch(error => { replayError = serviceError(error); })
      .finally(() => { replayRun = undefined; replayProgress = undefined; });
  }

  async function dispatch(req, res) {
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
      return json(res, 403, { error: 'Open the loopback URL printed by the workbench.' });
    }
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return json(res, 403, { error: 'Invalid local URL.' });
    const route = url.pathname;
    if ((req.method === 'GET' && route === '/api/ai-providers') ||
        (req.method === 'POST' && (route === '/api/ai-provider' || route === '/api/local-model'))) {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Refresh the workbench before configuring a provider.' });
      try {
        if (req.method === 'GET') return json(res, 200, await ai.clis());
        const legacy = route === '/api/local-model';
        let body;
        if (legacy) {
          if (ai.selected && ai.selected.kind !== 'local') return json(res, 409, { error: 'Review the current provider in Ask & AI.' });
          body = { ...Object.fromEntries(url.searchParams), kind: 'local', revision: ai.revision };
        } else {
          if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, { error: 'Use a JSON provider configuration.' });
          const length = integer(req.headers['content-length']);
          if (!length || length > 16384) return json(res, 413, { error: 'The provider configuration exceeds the local request limit.' });
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* Invalid configuration. */ }
          if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'Enter a valid provider configuration.' });
        }
        const result = await ai.configure(body, server.address().port);
        if (legacy && !result.models) {
          const localModel = result.aiProvider ? { port: result.aiProvider.port, model: result.aiProvider.model } : null;
          return json(res, 200, { localModel });
        }
        return json(res, 200, result);
      } catch (error) { return json(res, error.status ?? 502, { error: error.message }); }
    }
    if (req.method === 'POST' && route === '/api/api-diff-report') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Refresh the workbench before importing a report.' });
      const release = integer(url.searchParams.get('release'));
      const revision = integer(url.searchParams.get('generation'));
      const index = indexes[release];
      if (!index || running || revision !== generation || readingApiReport) {
        return json(res, 409, { error: 'Wait for indexing or the current import to finish, then reopen Upgrade evidence.' });
      }
      if (req.headers['content-type'] !== 'application/octet-stream') return json(res, 415, { error: 'Select an IFS API Diff workbook.' });
      const { analyzeApiDiffReport, API_DIFF_MAX_BYTES } = await import('./api-diff-report.mjs');
      const length = integer(req.headers['content-length']);
      if (!length || length > API_DIFF_MAX_BYTES) return json(res, 413, { error: 'Choose a non-empty workbook up to 32 MiB.' });
      if (readingApiReport) return json(res, 409, { error: 'An API workbook is already being read.' });
      readingApiReport = true;
      try {
        const chunks = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > length) return json(res, 413, { error: 'The workbook exceeds the declared size.' });
          chunks.push(part);
        }
        const result = await analyzeApiDiffReport(Buffer.concat(chunks), index, {
          from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined
        });
        if (generation !== revision) return json(res, 409, { error: 'The index changed. Import the workbook again.' });
        return json(res, 200, result);
      } catch (error) {
        return json(res, error.status === 400 ? 400 : 422, { error: error.status === 400 ? error.message : 'Could not read this API Diff workbook.' });
      } finally { readingApiReport = false; }
    }
    if (req.method === 'POST' && route === '/api/delivery-browse') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Refresh the workspace first.' });
      if (process.platform !== 'win32' || browsingDelivery || upgradeStage(config, indexes) !== 'preparation') {
        return json(res, 409, { error: 'Paste the delivered Cust folder into the assessment.' });
      }
      browsingDelivery = true;
      try { return json(res, 200, { path: await browseWindowsFolder() }); }
      catch { return json(res, 400, { error: 'Folder picker unavailable. Paste the folder path.' }); }
      finally { browsingDelivery = false; }
    }
    if (req.method === 'POST' && route === '/api/delivered-cust') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Refresh the workspace before adding a delivery.' });
      const current = () => !running && comparison && upgradeStage(config, indexes) === 'preparation' &&
        integer(url.searchParams.get('generation')) === generation;
      if (attachingDelivery || !current()) return json(res, 409, { error: 'Open the current pre-upgrade assessment first.' });
      const size = integer(req.headers['content-length']);
      if (!size || size > 16 * 1024) return json(res, 413, { error: 'Enter one delivered Cust folder.' });
      attachingDelivery = true;
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const folder = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.cust;
        if (typeof folder !== 'string' || !path.isAbsolute(folder)) return json(res, 400, { error: 'Enter an absolute folder path.' });
        const roots = await resolveReleaseRoots({ core: config[1].core, cust: folder });
        if (!path.relative(indexes[0]?.roots.Cust ?? config[0].cust, roots.Cust)) {
          return json(res, 400, { error: 'Choose the delivered Cust, in a separate folder from the original.' });
        }
        const delivery = [config[0], { ...config[1], cust: roots.Cust }];
        if (cacheDir) await prepareCache(cacheDir, delivery);
        if (!current()) return json(res, 409, { error: 'The workspace changed. Reopen the assessment.' });
        config = delivery;
        initialized = false;
        refresh();
        return json(res, 202, { accepted: true });
      } catch { return json(res, 400, { error: 'Check that the delivered Cust folder exists and is separate from Core and the cache.' }); }
      finally { attachingDelivery = false; }
    }
    if (req.method === 'POST' && route === '/api/blueprint') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid blueprint token.' });
      const length = integer(req.headers['content-length']);
      if (!length || length > draftLimit) return json(res, 413, { error: 'The blueprint exceeds the local limit.' });
      try {
        const revision = generation;
        if (url.searchParams.has('generation') && integer(url.searchParams.get('generation')) !== revision) {
          return json(res, 409, { error: 'The index changed. Review the blueprint again.' });
        }
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const plan = reviewBlueprint(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        await verifyBlueprintLinks(plan, indexes, indexedSource);
        if (revision !== generation) return json(res, 409, { error: 'The index changed. Review the blueprint again.' });
        const id = randomBytes(12).toString('base64url');
        if (plans.size >= 12) plans.delete(plans.keys().next().value);
        plans.set(id, plan);
        return json(res, 201, { issues: plan.issues, url: '/blueprint?plan=' + id });
      } catch (error) { return json(res, 400, { error: error instanceof SyntaxError ? 'The blueprint data is invalid.' : error.message }); }
    }
    if (req.method === 'POST' && route === '/api/refresh') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid reindex token.' });
      if (replayRun) return json(res, 409, { error: 'Wait for the current upgrade replay to finish before reindexing.' });
      refresh();
      return json(res, 202, { accepted: true });
    }
    if (req.method === 'POST' && route === '/api/cancel-scan') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid reindex token.' });
      if (!scanController || snapshot === 'writing') return json(res, 409, { error: 'There is no cancellable scan.' });
      scanController.abort();
      return json(res, 202, { accepted: true });
    }
    if (req.method === 'POST' && route === '/api/reveal-cache') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid workbench token.' });
      if (!destination) return json(res, 409, { error: 'This workspace has no saved index folder.' });
      try { await revealCache(destination); }
      catch { return json(res, 503, { error: 'The system file manager could not open the index folder.' }); }
      return json(res, 202, { accepted: true });
    }
    if (req.method === 'POST' && route === '/api/studio/select') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS validation token.' });
      const release = integer(url.searchParams.get('release'));
      const selection = url.searchParams.get('build');
      if (!indexes[release] || integer(url.searchParams.get('generation')) !== generation) {
        return json(res, 409, { error: 'The release index changed. Refresh the engine list.' });
      }
      const available = selectStudioEngine(studioEngines[release], selection);
      if (selection !== 'auto' && (!available?.selectionInfo?.selected || !/^[a-f0-9]{24}$/.test(selection))) {
        return json(res, 400, { error: 'Choose an installed build compatible with this release.' });
      }
      studioSelections.set(release, selection);
      return json(res, 200, studioMetadata(release));
    }
    if (req.method === 'POST' && route === '/api/studio/install') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS installation token.' });
      const release = integer(url.searchParams.get('release'));
      const target = url.searchParams.get('target'), build = url.searchParams.get('build');
      const discovery = studioEngines[release];
      if (!indexes[release] || integer(url.searchParams.get('generation')) !== generation) {
        return json(res, 409, { error: 'The index changed. Reopen the engine catalogue.' });
      }
      const offer = discovery?.selectionInfo?.offers.find(item => item.target === target && item.build === build && item.download);
      if (!offer || !discovery.selectionInfo.canInstall || !discovery.selectionInfo.targets.includes(target)) {
        return json(res, 400, { error: 'Choose a compatible catalogue build with an installed Kit verifier and Java.' });
      }
      if (installing) return json(res, 409, { error: 'Another generator is being installed.' });
      const startedGeneration = generation, priorChoice = studioSelections.get(release);
      installing = { release, target, build, phase: 'connect' };
      try {
        await installStudio({ offer, discovery, roots: indexes.flatMap(index => Object.values(index.roots)),
          signal: AbortSignal.timeout(15 * 60 * 1000), onProgress: event => Object.assign(installing, event) });
        installing.phase = 'register';
        if (discoveringStudio) await discoveringStudio;
        await refreshStudio();
        const copy = studioEngines[release]?.selectionInfo?.installed.find(copy => copy.location === 'Workbench cache' &&
          copy.target === target && copy.build === build);
        if (!copy || generation !== startedGeneration || studioSelections.get(release) !== priorChoice ||
            !studioEngines[release].selectionInfo.targets.includes(target)) {
          return json(res, 409, { error: 'The generator was installed. Refresh and check the current release before choosing it.' });
        }
        studioSelections.set(release, copy.id);
        return json(res, 200, studioMetadata(release));
      } catch (error) {
        if (error.name === 'TimeoutError' || error.cause?.name === 'TimeoutError') {
          return json(res, 504, { error: 'The 15-minute installation timed out. Check the connection to IFS and retry.' });
        }
        const recovery = [404, 410].includes(error.status) ? 'Update the Development Kit catalogue and retry.' :
          [401, 403].includes(error.status) ? 'Check your access to the IFS download.' : 'Retry when the IFS download service is available.';
        const reason = { STUDIO_SIGNATURE: 'The IFS signature check failed. The generator was not selected.', STUDIO_TARGET: 'The generator reported a different release.',
          STUDIO_INSTALL_BUILD: 'The generator build differs from the saved catalogue. Update the catalogue in the Development Kit.',
          STUDIO_DOWNLOAD: 'The generator download was empty, incomplete, or exceeded the permitted size.',
          STUDIO_DOWNLOAD_HTTP: 'IFS returned HTTP ' + error.status + ' while downloading the generator. ' + recovery,
          CACHE_OVERLAP: 'The engine cache overlaps a configured source directory.' }[error.code];
        return json(res, 502, { error: reason ?? 'Installation failed. Check access to the official IFS download and the installed Kit verifier, then retry.' });
      } finally { installing = undefined; }
    }
    if (req.method === 'POST' && route === '/api/studio/refresh') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS validation token.' });
      await refreshStudio();
      return json(res, 200, { releases: config.map(({ label }, i) => ({ label, ...studioMetadata(i) })) });
    }
    if (req.method === 'POST' && route === '/api/replay') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid replay token.' });
      if (!comparison || upgradeStage(config, indexes) !== 'delivery' || running) {
        return json(res, 409, { error: 'Delivery replay needs a separate delivered Cust. Open Compare for pre-upgrade risks.' });
      }
      startReplay();
      return json(res, 202, { accepted: true });
    }
    const ask = req.method === 'POST' && route === '/api/ask';
    const investigate = req.method === 'POST' && route === '/api/investigate';
    const preview = req.method === 'GET' && route === '/api/investigation';
    if ((investigate || preview) && new Set(url.searchParams.keys()).size !== url.searchParams.size) {
      return json(res, 400, { error: 'Use a single value for each investigation option.' });
    }
    const handoff = preview && url.searchParams.get('handoff') === '1';
    if ((investigate || handoff) && req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Refresh the workbench before opening this investigation.' });
    if (handoff && ai.state().aiLocalOnly) return json(res, 403, { error: 'This workspace allows only inference on this computer.' });
    const editReview = req.method === 'POST' && route === '/api/review';
    const studio = req.method === 'POST' && route === '/api/studio';
    const studioReview = req.method === 'POST' && route === '/api/studio/review';
    const studioOpen = req.method === 'POST' && route === '/api/studio/open';
    if (req.method !== 'GET' && !ask && !investigate && !editReview && !studio && !studioReview && !studioOpen) {
      return json(res, 405, { error: 'Method is unavailable.' });
    }
    if (studioOpen && req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS review token.' });
    if (route === '/blueprint') {
      const plan = plans.get(url.searchParams.get('plan'));
      if (!plan) return json(res, 404, { error: 'This blueprint is no longer available.' });
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      if (url.searchParams.get('export') === '1') res.setHeader('Content-Disposition', 'attachment; filename="ifs-blueprint.html"');
      return send(res, 200, 'text/html; charset=utf-8', renderBlueprint(plan));
    }
    if (route === '/favicon.ico') return send(res, 204, 'image/png', '');
    if (route !== '/setup' && serveWorkbenchAsset(route, res)) return;
    if (route === '/api/state') {
      return json(res, 200, { token, generation, progress, error: failure, comparison: Boolean(comparison), workbenchVersion: '1.5.0', ...ai.state(),
        localAi: ai.selected?.kind === 'local', localModel: ai.selected?.kind === 'local' ? { port: ai.selected.port, model: ai.selected.model } : null,
        snapshot, canCancel: Boolean(scanController && snapshot !== 'writing'), hasCache: Boolean(destination), persistentReview: Boolean(reviews?.persistent),
        upgradeStage: upgradeStage(config, indexes), generatorInstall: installing,
        canBrowseFolders: process.platform === 'win32',
        replay: upgradeStage(config, indexes) === 'delivery' ? { ready: Boolean(replay), progress: replayProgress, error: replayError } : null,
        releases: indexes.map((index, i) => ({ label: index.label, stats: index.stats, layers: Object.keys(index.roots), ...studioMetadata(i),
          kinds: [...new Set(index.files.map(f => f.kind))].sort() })) });
    }
    const options = Object.fromEntries(url.searchParams);
    if ((investigate || preview) && integer(options.release) === undefined) return json(res, 400, { error: 'Select the indexed release.' });
    if ((ask || route === '/api/artifact-evidence') && (options.ref !== undefined || options.locations !== undefined) &&
        integer(options.release) === undefined) return json(res, 400, { error: 'Reopen the selection from its indexed release.' });
    const release = integer(options.release) ?? indexes.length - 1;
    const index = indexes[release];
    if (!index) {
      if (route === '/map' && !options.export) {
        if (running && (options.release === undefined || config[release])) {
          return mapNotice(res, 503, 'Preparing the map', 'The release index is loading. This page will retry automatically.', true);
        }
        return mapNotice(res, 404, 'Release unavailable', 'Open an indexed release from the workbench.');
      }
      return json(res, 404, { error: 'This release is not indexed.' });
    }
    if (options.generation !== undefined && integer(options.generation) !== generation) {
      if (route === '/map' && !options.export) return mapNotice(res, 409, 'The index changed', 'Reopen this map from the current release to see its verified sources.');
      return json(res, 409, { error: 'The index was rebuilt. Reopen this result from the workbench.' });
    }
    const id = integer(options.id);
    if (options.mode === 'continuous' && options.level === 'objects' && !options.export &&
        (route === '/map' || route === '/api/file-object-graph')) {
      if (integer(options.generation) !== generation || !index.files[id]) {
        return route === '/map' ? mapNotice(res, 404, 'File unavailable', 'Reopen the file from its component map.') :
          json(res, 404, { error: 'Reopen the file from its component map.' });
      }
      if (route === '/api/file-object-graph') return json(res, 200, { release, generation, label: index.label, ...fileObjectMap(index, id) });
      res.setHeader('Content-Security-Policy', policy);
      return send(res, 200, 'text/html; charset=utf-8', readFileSync(new URL('../assets/continuous-map.html', import.meta.url)));
    }
    if (options.level === 'files' && options.mode === 'continuous' && options.id === undefined &&
        options.ref === undefined && !options.export && (route === '/map' || route === '/api/component-file-graph')) {
      if (!index.components.has((options.component ?? '').toUpperCase())) {
        return route === '/map' ? mapNotice(res, 404, 'Component unavailable', 'Open an indexed component from the workbench.') :
          json(res, 404, { error: 'The component is unavailable in this release.' });
      }
      if (route === '/api/component-file-graph') return json(res, 200, {
        generation, release, label: index.label, ...continuousFileGraph(index, options),
      });
      res.setHeader('Content-Security-Policy', policy);
      return send(res, 200, 'text/html; charset=utf-8', readFileSync(new URL('../assets/continuous-map.html', import.meta.url)));
    }
    const target = integer(options.target);
    const indexed = () => {
      if (integer(options.generation) !== generation) return false;
      return id !== undefined && Boolean(index.files[id]);
    };
    let payload;
    if (investigate || preview) {
      const allowed = ['release','generation','id','ref','execution','ticket','locations','component','layer','files','folder',
        ...(preview ? ['q','metadata','handoff'] : [])];
      if (Object.keys(options).some(key => !allowed.includes(key)) ||
          (options.metadata !== undefined && options.metadata !== '1') || (options.handoff !== undefined && options.handoff !== '1')) {
        return json(res, 400, { error: 'Invalid investigation scope.' });
      }
      const current = () => integer(options.generation) === generation && index === indexes[release];
      if (!current()) return json(res, 409, { error: 'Refresh the investigation in the current index.' });
      if (investigate && asking || preview && investigationPreviews >= 2) return json(res, 429, { error: 'Another investigation is running.' });
      if (investigate && req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, { error: 'Send the question as JSON.' });
      if (investigate && (!integer(req.headers['content-length']) || integer(req.headers['content-length']) > 150000)) {
        return json(res, 413, { error: 'The conversation exceeds the local request limit.' });
      }
      const provider = ai.selected, revision = ai.revision;
      const abandoned = new AbortController(), cancel = () => abandoned.abort();
      const local = preview ? !handoff && options.metadata !== '1' : !provider || provider.kind === 'local';
      const signal = AbortSignal.any([abandoned.signal, investigationEpoch.signal, ...(investigate ? [ai.signal] : []),
        AbortSignal.timeout(preview ? 90000 : local ? 150000 : 240000)]);
      res.once('close', cancel);
      if (investigate) asking = true;
      else investigationPreviews++;
      try {
        let question = options.q || '', history = [];
        if (investigate) {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          let body;
          try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch {}
          if (!body || typeof body.question !== 'string' || !body.question.trim()) return json(res, 400, { error: 'Enter an investigation question.' });
          question = body.question.trim();
          history = investigationHistory(body.history);
          if (!local) history = history.filter(turn => turn.role === 'user');
          if (provider || body.providerRevision !== undefined) ai.check(body.providerRevision);
        }
        if (question.length > 1200) return json(res, 400, { error: 'Enter a question of at most 1,200 characters.' });
        const retrieve = (criteria, query, turns) => buildInvestigation(index, criteria,
          { question: query, history: turns, readSource: indexedSource, local, signal });
        const initial = await retrieve(options, question, history);
        signal.throwIfAborted();
        if (!current()) return json(res, 409, { error: 'The investigation index changed.' });
        if (!preview) ai.check(revision);
        const data = await runInvestigation({ provider: preview ? undefined : provider, question, history, signal, initial,
          search: query => retrieve({ release }, query, []),
          literalSearch: text => findRepositoryLiteral(index, text, { readSource: indexedSource, signal, local, scope: initial.scope }),
          answer: preview ? () => ({}) : packet => askArtifact(provider, index, id, question, signal, packet.evidence, { ...packet, history }) });
        if (!preview) ai.check(revision);
        signal.throwIfAborted();
        if (!current()) return json(res, 409, { error: 'The investigation index changed.' });
        return json(res, 200, data);
      } catch (error) {
        if (res.destroyed) return;
        if (!current() || investigate && revision !== ai.revision) return json(res, 409, { error: 'The release or AI provider changed. Reopen the investigation.' });
        if (signal.aborted) return json(res, 408, { error: 'The investigation timed out or was canceled.' });
        return json(res, error.status ?? 502, { error: error.message });
      } finally {
        res.off('close', cancel);
        if (investigate) asking = false;
        else investigationPreviews--;
      }
    }
    if (['/api/change-annotations', '/api/file-history', '/api/change-directory', '/api/contributors', '/api/release-history'].includes(route)) {
      const current = () => !res.destroyed && integer(options.generation) === generation && index === indexes[release];
      if (!current()) return json(res, 409, { error: 'Reopen change history in the current index.' });
      const fileGit = route === '/api/file-history', releaseGit = route === '/api/release-history', legacy = route === '/api/contributors';
      const directory = legacy || route === '/api/change-directory';
      const allowed = ['release', 'generation', ...(fileGit ? [] : ['layer', 'component']), ...(releaseGit ? [] : fileGit ? ['id'] : directory ? ['cursor', 'line'] :
        ['id', 'q', 'author', 'ticket', 'cursor', 'line'])];
      if (integer(options.release) === undefined || Object.keys(options).some(key => !allowed.includes(key)) ||
          ((fileGit || options.id !== undefined) && !index.files[id]) ||
          (options.cursor !== undefined && integer(options.cursor) === undefined) ||
          (options.line !== undefined && !integer(options.line)) ||
          (options.layer !== undefined && !['all', 'Core', 'Cust'].includes(options.layer)) ||
          (options.component !== undefined && !index.components.has(options.component)) ||
          (options.q ?? '').length > 80 || (options.author ?? '').length > 512 ||
          (options.ticket !== undefined && !ticketQueryShape.test(options.ticket)) ||
          (route === '/api/change-annotations' && id === undefined && !options.author && !options.ticket && (options.q ?? '').trim().length < 2)) {
        return json(res, 400, { error: 'Select an indexed artifact or enter a ticket or author of 2–80 characters.' });
      }
      if (historyRequests >= 3) return json(res, 429, { error: 'Another history request is running. Try again shortly.' });
      const controller = new AbortController(), abort = () => controller.abort();
      res.once('close', abort);
      historyRequests++;
      try {
        const scope = { layer: options.layer, component: options.component };
        const historyLayer = options.layer ?? (legacy ? 'all' : index.files[id]?.layer ?? (index.roots.Cust ? 'Cust' : 'Core'));
        const cursor = { ...scope, layer: historyLayer, cursor: integer(options.cursor), line: integer(options.line) };
        let result;
        if (fileGit) {
          if (await indexedSource(index, id) === null) return json(res, 409, { error: 'The file changed. Reindex to open its history.' });
          result = await localFileHistory(index, id, controller.signal);
        } else if (releaseGit) result = await localReleaseHistory(index, scope, controller.signal);
        else if (directory) {
          const list = legacy ? contributorPage : changeDirectoryPage;
          result = await list(index, cursor, indexedSource, current);
          if (!legacy && current()) rememberTicketDirectory(index, cursor, cursor.cursor, result);
        } else result = await changePage(index, { ...cursor, id, query: options.q?.trim(), author: options.author, ticket: options.ticket }, indexedSource, current);
        if (res.destroyed) return;
        if (!current() || (id !== undefined && result.unavailable)) return json(res, 409, { error: 'The source or index changed. Reopen the artifact after indexing.' });
        return json(res, 200, result);
      } finally { res.off('close', abort); historyRequests--; }
    }
    if (studioOpen && indexed()) {
      const target = reviewTarget(release);
      if (!target || !studioSupports(index.files[id])) return json(res, 404, { error: 'Select a supported source and a named IFS release.' });
      const launcher = studioDesktop?.launcher;
      if (!launcher) return json(res, 409, { code: 'STUDIO_DESKTOP_UNAVAILABLE', error: 'The installed Developer Studio launcher is unavailable.' });
      const expectedGeneration = generation;
      const openProject = config[release].studio?.offlineDesktop === true || options.offlineProject === '1';
      const key = `${expectedGeneration}:${release}:${id}:${target}:${openProject}`;
      let handoff = activeStudioReview?.key === key ? activeStudioReview.handoff : undefined;
      if (!handoff) {
        if (activeStudioReview) return json(res, 429, { error: 'Another Studio review copy is being prepared.' });
        const isCurrent = () => expectedGeneration === generation;
        const roots = indexes.flatMap(item => Object.values(item.roots));
        handoff = (async () => {
          const copy = await studioSources(index, id, indexedSource, { separateLayers: true });
          if (!copy || !isCurrent()) throw Object.assign(new Error(), { code: 'STUDIO_REVIEW_STALE' });
          return openStudioReview({ context: { ...copy, target }, launcher, directory: studioReviewDir, roots, isCurrent,
            openProject });
        })().finally(() => { activeStudioReview = undefined; });
        activeStudioReview = { key, handoff };
      }
      try { return json(res, 200, await handoff); }
      catch (error) {
        if (error.code === 'STUDIO_REVIEW_STALE') {
          return json(res, 409, { error: 'The source context changed or exceeds the copy limit. Reindex and reopen the artifact.' });
        }
        if (error.code === 'STUDIO_REVIEW_INPUT') return json(res, 422, { error: 'This source layout cannot be staged for Developer Studio.' });
        if (error.code === 'STUDIO_REVIEW_DRIVE_TIMEOUT') {
          return json(res, 503, { code: error.code, error: 'Checking the local review folder’s drive timed out. Try opening the review again.' });
        }
        if (error.code === 'STUDIO_REVIEW_LOCATION' || error.code === 'CACHE_OVERLAP') {
          return json(res, 409, { code: 'STUDIO_REVIEW_LOCATION', error: 'A local review folder outside the indexed repositories is unavailable.' });
        }
        return json(res, 502, { error: 'The local Studio review copy could not be prepared.' });
      }
    }
    if (studioReview && indexed()) {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS review token.' });
      const target = reviewTarget(release);
      if (!target || !studioSupports(index.files[id])) return json(res, 404, { error: 'Select a supported source and a named IFS release.' });
      const copy = await studioSources(index, id, indexedSource, { separateLayers: true });
      if (!copy || integer(options.generation) !== generation) {
        return json(res, 409, { error: 'The source context changed or exceeds the copy limit. Reindex and reopen the artifact.' });
      }
      let bundle;
      try { bundle = studioReviewBundle({ ...copy, target }); }
      catch (error) {
        if (error.code !== 'STUDIO_REVIEW_INPUT') throw error;
        return json(res, 422, { error: 'This source layout cannot be exported to a Developer Studio review project.' });
      }
      res.setHeader('Content-Disposition', 'attachment; filename="floorplan-studio-' + target + '.zip"');
      res.setHeader('X-IFS-Context-Limited', bundle.limited ? '1' : '0');
      return send(res, 200, 'application/zip', bundle.bytes);
    }
    if (studio && indexed()) {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS validation token.' });
      const backend = selectedStudio(release);
      const engine = backend?.engine;
      if (!studioSupports(index.files[id])) return json(res, 404, { error: 'Local IFS validation is unavailable for this artifact.' });
      if (!engine) return json(res, 409, { code: 'STUDIO_UNAVAILABLE', error: 'No exact local IFS engine is ready for this release.',
        studioEngine: backend?.status });
      if (validating) return json(res, 429, { error: 'Another local IFS validation is running.' });
      validating = true;
      try {
        const copy = await studioSources(index, id, indexedSource);
        if (!copy || integer(options.generation) !== generation) {
          return json(res, 409, { error: 'The validation inputs changed or exceed the local size limit.' });
        }
        const tempRoot = destination ?? await prepareCache(path.join(os.tmpdir(), 'floorplan-ifs-validation'), config);
        const result = await validateStudio({ ...engine, documents: copy.documents, entry: copy.entry,
          signal: AbortSignal.timeout(30000) }, { tempRoot, protectedRoots: indexes.flatMap(indexed => Object.values(indexed.roots)) });
        if (integer(options.generation) !== generation) return json(res, 409, { error: 'The index changed. Reopen this artifact.' });
        const diagnostics = result.diagnostics.filter(item => copy.byUri.has(item.path))
          .map(item => ({ ...item, id: copy.byUri.get(item.path).id }));
        return json(res, 200, { target: result.target, version: result.version, verified: result.verified,
          source: backend?.status?.source, build: backend?.status?.build, files: copy.documents.length,
          limited: copy.limited, truncated: result.truncated || diagnostics.length !== result.diagnostics.length, diagnostics });
      } catch (error) {
        const detail = {
          STUDIO_RUNTIME: 'The installed Java runtime or IFS engine could not start. Refresh engine detection after checking the installation.',
          STUDIO_SIGNATURE: 'The IFS engine signature could not be verified. Reinstall it through the IFS Cloud Development Kit.',
          STUDIO_TARGET: 'The IFS engine reports a different release.',
          STUDIO_BUILD_CHANGED: 'The selected generator changed on disk. Refresh local engines and check the selected build.',
          STUDIO_TIMEOUT: 'The IFS engine did not publish diagnostics before its time limit.',
          STUDIO_VALIDATION: 'The IFS engine could not finish checking this source.',
          STUDIO_INPUT: 'The selected context could not be copied safely for validation.',
        }[error.code];
        return json(res, 502, { code: detail ? error.code : 'STUDIO_ERROR',
          error: detail ?? 'The local IFS engine did not return a usable diagnostic result.' });
      } finally { validating = false; }
    }
    if (editReview && indexed()) {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid review token.' });
      const length = integer(req.headers['content-length']);
      if (!length || length > 12000) return json(res, 413, { error: 'The review note is too large.' });
      try {
        const parts = [];
        for await (const part of req) parts.push(part);
        const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (body.note !== null && (typeof body.note !== 'string' || body.note.length > 2000)) {
          return json(res, 400, { error: 'Enter a review note of up to 2,000 characters.' });
        }
        const issue = body.finding === undefined ? undefined : index.issues[id].find(item =>
          item.code === body.finding?.code && item.name === body.finding?.name && item.line === body.finding?.line);
        if (body.finding !== undefined && !issue) return json(res, 404, { error: 'The finding is no longer in this index.' });
        if (integer(options.generation) !== generation) return json(res, 409, { error: 'The index changed. Reopen this artifact.' });
        await reviews.set(reviewKey(index, index.files[id], issue), body.note);
        return json(res, 200, { saved: true });
      } catch { return json(res, 400, { error: 'Could not save the local review note.' }); }
    }
    if (route === '/api/artifact-evidence' && indexed()) {
      try {
        const evidence = await selectedEvidence(index, id, options, indexedSource);
        if (!indexed()) return json(res, 409, { error: 'The index changed. Reopen the selection.' });
        return json(res, 200, { evidence });
      } catch (error) { return json(res, error.status ?? 500, { error: error.message }); }
    }
    if (ask && !ai.selected) return json(res, 409, { error: 'Choose an AI provider in Ask & AI before sending a question.' });
    if (ask && ai.selected && indexed()) {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid Ask token.' });
      if (asking) return json(res, 429, { error: 'The AI provider is answering another question.' });
      const length = integer(req.headers['content-length']);
      if (!length || length > 8192) return json(res, 413, { error: 'The question exceeds the local request limit.' });
      const revision = ai.revision;
      const settings = ai.selected;
      const abandoned = new AbortController();
      const cancel = () => abandoned.abort();
      res.once('close', cancel);
      asking = true;
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        let question, providerRevision;
        try { ({ question, providerRevision } = JSON.parse(Buffer.concat(chunks).toString())); } catch { /* Invalid request body. */ }
        if (typeof question !== 'string' || !question.trim() || question.length > 1200) {
          return json(res, 400, { error: 'Enter a question of at most 1,200 characters.' });
        }
        if (!indexed()) return json(res, 409, { error: 'The index changed. Reopen the artifact.' });
        ai.check(revision);
        if (providerRevision !== undefined || settings.kind !== 'local') ai.check(providerRevision);
        const signal = AbortSignal.any([ai.signal, abandoned.signal, AbortSignal.timeout(settings.kind === 'local' ? 45000 : 120000)]);
        const evidence = await selectedEvidence(index, id, options, indexedSource, question.trim());
        signal.throwIfAborted();
        if (!indexed()) return json(res, 409, { error: 'The index changed. Reopen the selection.' });
        ai.check(revision);
        const result = await askArtifact(settings, index, id, question.trim(), signal, evidence);
        ai.check(revision);
        if (integer(options.generation) !== generation) return json(res, 409, { error: 'The index changed. Reopen the artifact.' });
        return json(res, 200, result);
      } catch (error) {
        if (revision !== ai.revision) return json(res, 409, { error: 'The AI provider changed. Review the selected destination and ask again.' });
        return json(res, error.status ?? 502, { error: error.message });
      } finally {
        res.off('close', cancel);
        asking = false;
      }
    }
    if (route === '/api/components') payload = componentSummary(index);
    if (route === '/api/component-directory') {
      if (!directories.has(index)) directories.set(index, componentDirectory(index, indexedSource)
        .catch(error => { directories.delete(index); throw error; }));
      payload = await directories.get(index);
    }
    if (route === '/api/component-detail') {
      if (integer(options.generation) !== generation) {
        return json(res, 409, { error: 'The index changed. Reopen the component.' });
      }
      payload = await componentDetail(index, options, indexedSource,
        reviews?.size ? (file, issue) => reviews.get(reviewKey(index, file, issue)) : undefined);
      if (integer(options.generation) !== generation) {
        return json(res, 409, { error: 'The index changed. Reopen the component.' });
      }
    }
    if (route === '/api/report-source' && integer(options.generation) === generation) {
      const matches = findReportedSources(index, options.path, options.component);
      const items = matches.slice(0, 25).map(file => ({ ...file,
        diagnosticCount: index.issues[file.id].length, upgradeRisks: [], riskCount: 0 }));
      if (comparison && release === 1) {
        const byFile = new Map(items.map(file => [file.id, file]));
        comparison.risks.forEach((risk, finding) => {
          const file = byFile.get(risk.id);
          if (!file) return;
          file.riskCount++;
          if (file.upgradeRisks.length < 5) file.upgradeRisks.push({ finding, reason: risk.reason || risk.code, line: risk.line });
        });
      }
      payload = { total: matches.length, items };
    }
    if (route === '/api/blueprint-files' && integer(options.generation) === generation) payload = blueprintFiles(index, options);
    if (route === '/api/blueprint-identity' && indexed()) payload = blueprintSource(index, index.files[id]);
    if ((route === '/api/blueprint-source' || route === '/api/blueprint-related-tests') && integer(options.generation) === generation) {
      try {
        const link = sourceIdentity(JSON.parse(options.link));
        payload = await resolveBlueprintSource(indexes, link, indexedSource);
        if (integer(options.generation) !== generation) return json(res, 409, { error: 'The index changed. Reopen the blueprint.' });
        if (route === '/api/blueprint-related-tests') payload = payload.state === 'matched' && payload.release === release ?
          relatedBlueprintTests(index, payload.id) : { total: 0, items: [] };
      } catch { return json(res, 400, { error: 'Invalid blueprint source.' }); }
    }
    if (route === '/api/search') payload = searchArtifacts(index, options);
    if (route === '/api/file-neighbors' && indexed()) payload = fileNeighbors(index, id, options);
    if (route === '/api/component-neighbors' && integer(options.generation) === generation) payload = componentNeighbors(index, options);
    if (route === '/api/symbols') payload = searchSymbols(index, options);
    if (route === '/api/object' && integer(options.generation) === generation) payload = inspectObject(index, options.ref, options);
    if (route === '/api/object-impact' && integer(options.generation) === generation) payload = objectImpact(index, options.ref, options);
    if (route === '/api/replay' && replay) payload = listReplay(replay, options);
    if (route === '/api/snapshot-status') payload = await checkIndexedInputs(index).catch(() => ({ fresh: false, inaccessible: 1 }));
    if (route === '/api/issues') payload = listIssues(index, options, reviews?.size ? (file, issue) => reviews.get(reviewKey(index, file, issue)) : undefined);
    if (route === '/api/changes' && comparison) payload = listChanges(comparison, options);
    if (route === '/api/finding-context' && integer(options.generation) === generation) {
      const finding = integer(options.finding);
      const kind = options.kind;
      const item = kind === 'diagnostic' && indexed() ? index.issues[id]?.[finding] :
        kind === 'upgrade' ? comparison?.risks[finding] : kind === 'forecast' ? replay?.rows[finding] : undefined;
      payload = findingContext(indexes, { kind, release, id, item });
      if (payload && kind === 'diagnostic') {
        const note = reviews?.get(reviewKey(index, index.files[id], item));
        if (note !== undefined) Object.assign(payload.finding, { dismissed: true, reviewNote: note });
      }
    }
    if (route === '/api/diff' && comparison && integer(options.generation) === generation) {
      const before = integer(options.before), after = integer(options.after);
      if (before === undefined && after === undefined) return json(res, 404, { error: 'Select an indexed file change.' });
      const [oldIndex, newIndex] = indexes;
      const [a, b] = await Promise.all([before === undefined ? '' : indexedSource(oldIndex, before),
        after === undefined ? '' : indexedSource(newIndex, after)]);
      if (a === null || b === null || integer(options.generation) !== generation) {
        return json(res, 409, { error: 'A source file or the index changed. Open the comparison again.' });
      }
      return json(res, 200, { ...sourceDiff(a, b, integer(options.beforeLine), integer(options.afterLine)),
        before: before === undefined ? null : oldIndex.files[before].path,
        after: after === undefined ? null : newIndex.files[after].path });
    }
    if (route === '/api/link-occurrences' && indexed()) payload = linkOccurrences(index, id, integer(options.peer), options);
    if (route === '/api/artifact' && indexed()) {
      payload = describeArtifact(index, id, options);
      if (studioSupports(index.files[id])) Object.assign(payload, studioMetadata(release));
      payload.reviewNote = reviews?.get(reviewKey(index, index.files[id]));
      payload.oracleTargets = oracleTargets(index.files[id]);
      if (index.files[id].kind === 'projection') {
        const source = await indexedSource(index, id);
        if (integer(options.generation) !== generation) return json(res, 409, { error: 'The index changed. Reopen the projection.' });
        payload.projectionContract = projectionContract(index.files[id], source);
      }
      payload.issues.items = payload.issues.items.map(issue => {
        const note = reviews?.get(reviewKey(index, index.files[id], issue));
        return note === undefined ? issue : { ...issue, dismissed: true, reviewNote: note };
      });
    }
    if (route === '/api/impact' && indexed()) payload = impact(index, id, options);
    if (route === '/api/trace-example' && integer(options.generation) === generation) {
      const { kind } = options;
      if (kind !== 'dependency' && kind !== 'routine') return json(res, 400, { error: 'Unknown trace example.' });
      const execution = options.execution === 'source' ? 'source' : 'effective';
      const key = kind === 'routine' ? execution : kind;
      if (!traceExamples.has(index)) traceExamples.set(index, new Map());
      const examples = traceExamples.get(index);
      if (!examples.has(key)) {
        examples.set(key, kind === 'routine' ? routineTraceExample(index, indexedSource, execution) : dependencyPathExample(index));
      }
      const example = await examples.get(key);
      if (integer(options.generation) !== generation || index !== indexes[release]) {
        return json(res, 409, { error: 'The index changed. Reopen the trace.' });
      }
      payload = { example };
    }
    if (route === '/api/trace' && indexed() && target !== undefined) {
      const trace = shortestPath(index, id, target);
      payload = trace ? { ...trace, names: trace.nodes.map(node => index.files[node].name) } : { found: false };
    }
    if (route === '/api/routine' && indexed()) {
      const source = await indexedSource(index, id);
      if (source === null || integer(options.generation) !== generation) return json(res, 409, { error: 'The indexed source changed.' });
      let selections = {};
      try { selections = JSON.parse(options.select || '{}') ?? {}; } catch { /* The default scenario is still usable. */ }
      payload = indexedTrace(index, id, source, { line: integer(options.line), method: options.method, selections, execution: options.execution });
    }
    if (route === '/api/source' && indexed()) {
      const source = await indexedSource(index, id);
      const file = index.files[id];
      if (source === null || integer(options.generation) !== generation) {
        return json(res, 409, { error: 'The file changed or became unavailable after indexing. Reindex to see its current contents.' });
      }
      const lines = source.split(/\r?\n/);
      const line = Math.min(integer(options.line) || 1, lines.length);
      const start = Math.max(0, line - 13);
      return json(res, 200, { path: file.path, line, start: start + 1, totalLines: lines.length,
        lines: lines.slice(start, line + 12).map(value => value.length > 1600 ? value.slice(0, 1600) + '…' : value),
        editor: fileUrl(path.join(index.roots[file.layer], file.path)) + ':' + line });
    }
    if (route === '/map' && (options.trail === undefined || (indexed() && options.ref === undefined && options.target === undefined)) &&
        (options.id === undefined || indexed()) &&
        (options.ref === undefined || integer(options.generation) === generation)) {
      const html = renderIfsMap(index, release, generation, { ...options, id, target, ...ai.state(), localAi: ai.selected?.kind === 'local' });
      if (html) {
        res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
        if (options.export === '1') res.setHeader('Content-Disposition', 'attachment; filename="ifs-floorplan.html"');
        return send(res, 200, 'text/html; charset=utf-8', html);
      }
    }
    if (route === '/map' && !options.export) return mapNotice(res, 404, 'Map unavailable', 'The selected files or path could not be found in this release.');
    return payload ? json(res, 200, payload) : json(res, 404, { error: 'This result does not exist in the current index.' });
  }

  server.on('request', (req, res) => dispatch(req, res).catch(() => {
    if (!res.headersSent) json(res, 500, { error: 'Could not complete this local request.' });
    else res.destroy();
  }));
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return { server, refresh };
}
