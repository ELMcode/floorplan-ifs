import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { indexRelease, prepareCache, readSource } from './index.mjs';
import { decode } from './parse.mjs';
import { compareReleases, componentSummary, describeArtifact, impact, listChanges, listIssues, searchArtifacts, shortestPath } from './queries.mjs';
import { renderIfsMap } from './map.mjs';
import { sourceDiff } from './diff.mjs';
import { askArtifact } from './ask.mjs';

const assets = new Map([
  ['/', ['workbench.html', 'text/html; charset=utf-8']],
  ['/workbench.css', ['workbench.css', 'text/css; charset=utf-8']],
  ['/workbench.js', ['workbench.js', 'text/javascript; charset=utf-8']],
]);
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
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

export function createWorkbench(config, { onProgress = () => {}, localAi, cacheDir } = {}) {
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
    generation++;
    progress = { phase: 'discover', label: config[0].label };
    running = (async () => {
      const next = [];
      const destination = cacheDir ? await prepareCache(cacheDir, config) : undefined;
      for (const release of config) {
        progress = { phase: 'discover', label: release.label };
        onProgress(progress);
        next.push(await indexRelease({ ...release, cacheDir: destination }, value => { progress = value; onProgress(value); }));
      }
      if (next.length === 2) {
        progress = { phase: 'compare' };
        comparison = compareReleases(next[0], next[1]);
      }
      indexes = next;
    })().catch(error => {
      failure = serviceError(error);
      onProgress({ phase: 'error', code: failure });
    }).finally(() => {
      progress = null;
      running = null;
    });
    return running;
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
    if (req.method === 'POST' && route === '/api/refresh') {
      if (req.headers['x-ifs-token'] !== token) return json(res, 403, { error: 'Invalid reindex token.' });
      refresh();
      return json(res, 202, { accepted: true });
    }
    const ask = req.method === 'POST' && route === '/api/ask';
    if (req.method !== 'GET' && !ask) return json(res, 405, { error: 'Method is unavailable.' });
    if (route === '/favicon.ico') return send(res, 204, 'image/png', '');
    if (assets.has(route)) {
      const [name, type] = assets.get(route);
      res.setHeader('Content-Security-Policy', policy);
      return send(res, 200, type, readFileSync(new URL('../../../assets/ifs/' + name, import.meta.url)));
    }
    if (route === '/api/state') {
      return json(res, 200, { token, generation, progress, error: failure, comparison: Boolean(comparison), localAi: Boolean(localAi),
        releases: indexes.map(index => ({ label: index.label, stats: index.stats,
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
    if (route === '/api/issues') payload = listIssues(index, options);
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
    if (route === '/api/artifact' && indexed()) payload = describeArtifact(index, id, options);
    if (route === '/api/impact' && indexed()) payload = impact(index, id, options);
    if (route === '/api/trace' && indexed() && target !== undefined) {
      const trace = shortestPath(index, id, target);
      payload = trace ? { ...trace, names: trace.nodes.map(node => index.files[node].name) } : { found: false };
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
    if (route === '/map' && (options.id === undefined || indexed())) {
      const html = renderIfsMap(index, release, generation, { ...options, id, target });
      if (html) {
        res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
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
