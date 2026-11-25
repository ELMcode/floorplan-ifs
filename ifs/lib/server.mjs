import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkIndexedInputs, indexRelease, prepareCache, readSource } from './index.mjs';
import { decode } from './parse.mjs';
import { compareReleases, componentSummary, describeArtifact, impact, listChanges, listIssues, searchArtifacts, shortestPath } from './queries.mjs';
import { renderIfsMap } from './map.mjs';
import { sourceDiff } from './diff.mjs';
import { askArtifact } from './ask.mjs';
import { listReplay, migrationReplay } from './migration.mjs';
import { inspectObject, objectImpact, searchSymbols } from './symbols.mjs';
import { projectTrace, traceRoutine } from './trace.mjs';
import { dbName, keyForMember } from './parse.mjs';
import { inspectPatchAnchors } from './patch-impact.mjs';
import { snapshotStore } from './snapshot.mjs';
import { renderBlueprint, reviewBlueprint } from './blueprint.mjs';
import { reviewKey, reviewStore } from './review.mjs';
import { studioDiagnostics } from './studio.mjs';
import { discoverStudioEngine, studioTarget } from './studio-engine.mjs';
import { studioSources, studioSupports } from './studio-sources.mjs';
import { discoverStudioDesktop, studioReviewBundle } from './studio-review.mjs';

const floorplanAssets = new URL('../../skills/floorplan/assets/', import.meta.url);
const assets = new Map([
  ['/', ['workbench.html', 'text/html; charset=utf-8']],
  ['/workbench.css', ['workbench.css', 'text/css; charset=utf-8']],
  ['/workbench.js', ['workbench.js', 'text/javascript; charset=utf-8']],
  ['/advanced.js', ['advanced.js', 'text/javascript; charset=utf-8']],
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

function serviceError(error) {
  const codes = ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'OUTSIDE_ROOT', 'SOURCE_CHANGED', 'SIZE_LIMIT', 'CACHE_OVERLAP'];
  return codes.includes(error.code) ? error.code : 'INDEX_ERROR';
}

export function createWorkbench(config, { onProgress = () => {}, localAi, cacheDir, validateStudio = studioDiagnostics,
  discoverStudio = discoverStudioEngine } = {}) {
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
  let asking = false;
  let validating = false;
  let studioEngines = [], studioDesktop, discoveringStudio;
  let replay, replayRun, replayProgress, replayError;
  const supportsReplay = config.length === 2 && Boolean(config[0].cust && config[1].cust);
  let destination;
  let initialized = false, snapshot;
  const plans = new Map();
  let reviews;

  function refreshStudio() {
    if (!discoveringStudio) {
      const engines = config.map(release => Promise.resolve().then(() => discoverStudio(release))
        .catch(() => ({ status: { status: 'discovery-error', target: studioTarget(release) } })));
      discoveringStudio = Promise.all([Promise.all(engines), discoverStudioDesktop().catch(() => null)])
        .then(results => { [studioEngines, studioDesktop] = results; }).finally(() => { discoveringStudio = undefined; });
    }
    return discoveringStudio;
  }

  function studioMetadata(release) {
    return { studio: studioEngines[release]?.engine?.expectedTarget, studioEngine: studioEngines[release]?.status,
      studioReviewTarget: studioTarget(config[release]), studioDesktop };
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
      initialized = true;
      let checks;
      if (saved) {
        indexes = saved;
        if (saved.length === 2) comparison = compareReleases(...saved);
        snapshot = 'checking';
        progress = null;
        checks = await Promise.all(saved.map(index => checkIndexedInputs(index).catch(() => ({ fresh: false }))));
        if (checks.every(result => result.fresh)) {
          if (comparison) comparison.risks.push(...await inspectPatchAnchors(...saved));
          snapshot = 'current';
          return;
        }
        snapshot = 'refreshing';
      } else snapshot = undefined;
      for (const [i, release] of config.entries()) {
        if (checks?.[i].fresh) { next.push(saved[i]); continue; }
        progress = { phase: 'discover', label: release.label };
        onProgress(progress);
        next.push(await indexRelease({ ...release, cacheDir: destination }, value => { progress = value; onProgress(value); }));
      }
      let updated;
      if (next.length === 2) {
        progress = { phase: 'compare' };
        updated = compareReleases(next[0], next[1]);
        updated.risks.push(...await inspectPatchAnchors(next[0], next[1]));
      }
      if (saved) generation++;
      indexes = next;
      comparison = updated;
      if (store) {
        saved = null;
        snapshot = 'writing';
        progress = null;
        try { await store.save(next); snapshot = 'current'; }
        catch { snapshot = 'write-failed'; }
      }
    })().catch(error => {
      failure = serviceError(error);
      onProgress({ phase: 'error', code: failure });
    }).finally(() => {
      progress = null;
      running = null;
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
    if (req.method === 'POST' && route === '/api/blueprint') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid blueprint token.' });
      const length = integer(req.headers['content-length']);
      if (!length || length > 96 * 1024) return json(res, 413, { error: 'The blueprint exceeds the local limit.' });
      try {
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const plan = reviewBlueprint(JSON.parse(Buffer.concat(chunks).toString('utf8')));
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
    if (req.method === 'POST' && route === '/api/studio/refresh') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS validation token.' });
      await refreshStudio();
      return json(res, 200, { releases: config.map(({ label }, i) => ({ label, ...studioMetadata(i) })) });
    }
    if (req.method === 'POST' && route === '/api/replay') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid replay token.' });
      if (!comparison || !supportsReplay || running) return json(res, 409, { error: 'Index both Core and Cust releases first.' });
      startReplay();
      return json(res, 202, { accepted: true });
    }
    const ask = req.method === 'POST' && route === '/api/ask';
    const editReview = req.method === 'POST' && route === '/api/review';
    const studio = req.method === 'POST' && route === '/api/studio';
    const studioReview = req.method === 'POST' && route === '/api/studio/review';
    if (req.method !== 'GET' && !ask && !editReview && !studio && !studioReview) return json(res, 405, { error: 'Method is unavailable.' });
    if (route === '/blueprint') {
      const plan = plans.get(url.searchParams.get('plan'));
      if (!plan) return json(res, 404, { error: 'This blueprint is no longer available.' });
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      if (url.searchParams.get('export') === '1') res.setHeader('Content-Disposition', 'attachment; filename="ifs-blueprint.html"');
      return send(res, 200, 'text/html; charset=utf-8', renderBlueprint(plan));
    }
    if (route === '/favicon.ico') return send(res, 204, 'image/png', '');
    if (assets.has(route)) {
      const [name, type] = assets.get(route);
      res.setHeader('Content-Security-Policy', policy);
      return send(res, 200, type, readFileSync(name instanceof URL ? name : new URL('../assets/' + name, import.meta.url)));
    }
    if (route === '/api/state') {
      return json(res, 200, { token, generation, progress, error: failure, comparison: Boolean(comparison), localAi: Boolean(localAi),
        snapshot, persistentReview: Boolean(reviews?.persistent),
        replay: supportsReplay ? { ready: Boolean(replay), progress: replayProgress, error: replayError } : null,
        releases: indexes.map((index, i) => ({ label: index.label, stats: index.stats, ...studioMetadata(i),
          kinds: [...new Set(index.files.map(f => f.kind))].sort() })) });
    }
    const options = Object.fromEntries(url.searchParams);
    const release = integer(options.release) ?? indexes.length - 1;
    const index = indexes[release];
    if (!index) return json(res, 404, { error: 'This release is not indexed.' });
    if (options.generation !== undefined && integer(options.generation) !== generation) {
      return json(res, 409, { error: 'The index was rebuilt. Reopen this result from the workbench.' });
    }
    const id = integer(options.id);
    const target = integer(options.target);
    const indexed = () => {
      if (integer(options.generation) !== generation) return false;
      return id !== undefined && Boolean(index.files[id]);
    };
    let payload;
    if (studioReview && indexed()) {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid IFS review token.' });
      const target = studioTarget(config[release]);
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
      const backend = studioEngines[release];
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
          source: backend?.status?.source, files: copy.documents.length,
          limited: copy.limited, truncated: result.truncated || diagnostics.length !== result.diagnostics.length, diagnostics });
      } catch (error) {
        const detail = {
          STUDIO_RUNTIME: 'The installed Java runtime or IFS engine could not start. Refresh engine detection after checking the installation.',
          STUDIO_SIGNATURE: 'The IFS engine signature could not be verified. Reinstall it through the IFS Cloud Development Kit.',
          STUDIO_TARGET: 'The IFS engine reports a different release.',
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
    if (ask && localAi && indexed()) {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid Ask token.' });
      if (asking) return json(res, 429, { error: 'The local model is answering another question.' });
      const length = integer(req.headers['content-length']);
      if (!length || length > 8192) return json(res, 413, { error: 'The question exceeds the local request limit.' });
      asking = true;
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        let question;
        try { question = JSON.parse(Buffer.concat(chunks).toString()).question; } catch { /* Invalid request body. */ }
        if (typeof question !== 'string' || !question.trim() || question.length > 1200) {
          return json(res, 400, { error: 'Enter a question of at most 1,200 characters.' });
        }
        const result = await askArtifact(localAi, index, id, question.trim(), AbortSignal.timeout(45000));
        if (integer(options.generation) !== generation) return json(res, 409, { error: 'The index changed. Reopen the artifact.' });
        return json(res, 200, result);
      } catch {
        return json(res, 502, { error: 'The local model could not answer. Check that the configured inference server is running.' });
      } finally { asking = false; }
    }
    if (route === '/api/components') payload = componentSummary(index);
    if (route === '/api/search') payload = searchArtifacts(index, options);
    if (route === '/api/symbols') payload = searchSymbols(index, options);
    if (route === '/api/object' && integer(options.generation) === generation) payload = inspectObject(index, options.ref, options);
    if (route === '/api/object-impact' && integer(options.generation) === generation) payload = objectImpact(index, options.ref, options);
    if (route === '/api/replay' && replay) payload = listReplay(replay, options);
    if (route === '/api/snapshot-status') payload = await checkIndexedInputs(index).catch(() => ({ fresh: false, inaccessible: 1 }));
    if (route === '/api/issues') payload = listIssues(index, options, reviews?.size ? (file, issue) => reviews.get(reviewKey(index, file, issue)) : undefined);
    if (route === '/api/changes' && comparison) payload = listChanges(comparison, options);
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
    if (route === '/api/artifact' && indexed()) {
      payload = describeArtifact(index, id, options);
      if (studioSupports(index.files[id])) Object.assign(payload, studioMetadata(release));
      payload.reviewNote = reviews?.get(reviewKey(index, index.files[id]));
      payload.issues.items = payload.issues.items.map(issue => {
        const note = reviews?.get(reviewKey(index, index.files[id], issue));
        return note === undefined ? issue : { ...issue, dismissed: true, reviewNote: note };
      });
    }
    if (route === '/api/impact' && indexed()) payload = impact(index, id, options);
    if (route === '/api/trace' && indexed() && target !== undefined) {
      const trace = shortestPath(index, id, target);
      payload = trace ? { ...trace, names: trace.nodes.map(node => index.files[node].name) } : { found: false };
    }
    if (route === '/api/routine' && indexed()) {
      const file = index.files[id];
      const source = await indexedSource(index, id);
      if (source === null || integer(options.generation) !== generation) return json(res, 409, { error: 'The indexed source changed.' });
      const packageName = file.packages?.[0] ?? dbName(file.name) + (file.kind === 'plsvc' ? '_SVC' : '_API');
      const trace = traceRoutine(source, integer(options.line), { packageName, methodName: options.method, maxSteps: 700 });
      if (trace) {
        let selections = {};
        try { selections = JSON.parse(options.select || '{}') ?? {}; } catch { /* The default scenario is still usable. */ }
        const rows = projectTrace(trace.steps, selections);
        const routine = keyForMember(trace.routine);
        const outgoing = [...index.out[id], ...(index.objectOut?.[id] ?? [])].filter(edge =>
          !edge.effectiveOnly && (!edge.sourceMember || edge.sourceMember === routine));
        for (const row of rows) {
          if (row.kind !== 'call') continue;
          const name = (row.local ? row.method : `${row.package}.${row.method}`).toUpperCase();
          const edges = outgoing.filter(edge => {
            if (row.base) return edge.kind === 'overrides' && edge.sourceMember === routine;
            const kind = row.local ? edge.kind === 'local-call' : ['call', 'generated-call'].includes(edge.kind);
            return kind && edge.name.toUpperCase() === name && (edge.sourceMember || edge.line === row.line) &&
              (row.arity === undefined || edge.arity === undefined || edge.arity === row.arity);
          });
          const exact = edges.filter(edge => edge.line === row.line);
          const targets = new Map();
          for (const edge of exact.length ? exact : edges) {
            const target = index.files[edge.target];
            const keys = edge.targetMember ? [edge.targetMember] : edge.targetMembers ?? [];
            for (const key of keys.length ? keys : edge.inferred ? [''] : []) {
              const member = key ? target.members.find(candidate => keyForMember(candidate) === key) : undefined;
              if (key && !member) continue;
              const executable = member && !member.declaration && ['procedure', 'function'].includes(member.kind);
              targets.set(target.id + '/' + key, { id: target.id, line: member?.line ?? target.line,
                name: member?.name ?? target.name, layer: target.layer, kind: member?.kind ?? target.kind,
                action: executable ? 'trace' : 'source', inferred: Boolean(member?.inferred || edge.inferred) });
            }
          }
          row.targets = [...targets.values()].slice(0, 12);
        }
        payload = { routine: trace.routine, rows, truncated: trace.truncated };
      }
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
      return json(res, 200, { path: file.path, line, start: start + 1,
        lines: lines.slice(start, line + 12).map(value => value.length > 1600 ? value.slice(0, 1600) + '…' : value),
        editor: fileUrl(path.join(index.roots[file.layer], file.path)) + ':' + line });
    }
    if (route === '/map' && (options.id === undefined || indexed()) &&
        (options.ref === undefined || integer(options.generation) === generation)) {
      const html = renderIfsMap(index, release, generation, { ...options, id, target, localAi: Boolean(localAi) });
      if (html) {
        res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
        if (options.export === '1') res.setHeader('Content-Disposition', 'attachment; filename="ifs-floorplan.html"');
        return send(res, 200, 'text/html; charset=utf-8', html);
      }
    }
    return payload ? json(res, 200, payload) : json(res, 404, { error: 'This result does not exist in the current index.' });
  }

  const server = http.createServer((req, res) => dispatch(req, res).catch(() => {
    if (!res.headersSent) json(res, 500, { error: 'Could not complete this local request.' });
    else res.destroy();
  }));
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return { server, refresh };
}
