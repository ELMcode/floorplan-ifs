import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { prepareCache, resolveReleaseRoots } from './index.mjs';
import { browseWindowsFolder } from './setup.mjs';
import { studioReleaseEvidence } from './studio-engine.mjs';
import { createWorkbench, serveWorkbenchAsset } from './server.mjs';

export async function workspaceInputs(input) {
  if (!['explore', 'prepare', 'verify'].includes(input?.mode)) throw new Error('Choose a workspace task.');
  const field = name => typeof input[name] === 'string' && input[name].trim() ? input[name].trim().replace(/^"(.*)"$/, '$1') : undefined;
  const target = { label: field('targetLabel') || 'Target', core: field('targetCore'), cust: field('currentCust') };
  const releases = [target];
  if (input.mode !== 'explore') {
    const baseline = { label: field('beforeLabel') || 'Previous', core: field('beforeCore'), cust: target.cust };
    if (!baseline.core || !baseline.cust || !target.core) throw new Error('Choose the previous Core, current Cust and target Core.');
    if (target.label === baseline.label) throw new Error('Give the two releases different labels.');
    releases.unshift(baseline);
    if (input.mode === 'verify') {
      target.cust = field('deliveredCust');
      if (!target.cust) throw new Error('Choose the delivered Cust folder to verify an upgrade.');
    }
  } else if (!target.core && !target.cust) throw new Error('Choose at least one Core or Cust directory.');
  for (const release of releases) {
    if ([release.core, release.cust].some(value => value && !path.isAbsolute(value))) throw new Error('Enter an absolute path or use Browse.');
    const roots = await resolveReleaseRoots(release).catch(() => { throw new Error('Check that each folder exists and that Core and Cust do not overlap.'); });
    Object.assign(release, { core: roots.Core, cust: roots.Cust });
    if (release.core && !field(release === target ? 'targetLabel' : 'beforeLabel')) {
      const detected = await studioReleaseEvidence(release);
      if (detected.basis === 'Core fndbas/source/version.txt' && detected.value) release.label = detected.value;
    }
  }
  if (releases.length === 2 && !path.relative(releases[0].core, target.core)) throw new Error('Choose two distinct Core folders.');
  if (input.mode === 'verify' && !path.relative(releases[0].cust, target.cust)) throw new Error('Choose a distinct delivered Cust or select Prepare an upgrade.');
  if (releases.length === 2 && releases[0].label === target.label) throw new Error('Both releases have the same label. Enter distinct release labels.');
  return releases;
}

export function createWorkspaceSetup(options = {}, browse = process.platform === 'win32' ? browseWindowsFolder : null) {
  const server = http.createServer();
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const token = randomBytes(24).toString('base64url');
  let busy = false;
  const reply = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(value));
  };
  async function setup(req, res) {
    const host = '127.0.0.1:' + server.address().port;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return reply(res, 403, { error: 'Use the local setup address.' });
    if (req.method === 'GET') {
      const route = new URL(req.url, 'http://' + host).pathname;
      if (route === '/api/setup') return reply(res, 200, { token, canBrowse: Boolean(browse) });
      if ((route === '/' || route === '/setup.js' || route === '/ifs-tools.mjs' || route === '/workbench.css' || route.startsWith('/floorplan/')) &&
          serveWorkbenchAsset(route === '/' ? '/setup' : route, res)) return;
      return reply(res, 404, { error: 'Open the workspace setup.' });
    }
    if (req.method !== 'POST' || req.headers['x-ifs-token'] !== token) return reply(res, 403, { error: 'Refresh the local setup page.' });
    if (busy) return reply(res, 409, { error: 'Finish the current setup action first.' });
    busy = true;
    try {
      if (req.url === '/api/browse' && browse) return reply(res, 200, { path: await browse() });
      if (req.url !== '/api/setup') return reply(res, 404, { error: 'Unknown setup action.' });
      const size = Number(req.headers['content-length']);
      if (!Number.isInteger(size) || size < 2 || size > 48 * 1024) return reply(res, 413, { error: 'Invalid workspace size.' });
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const releases = await workspaceInputs(input);
      if (options.cacheDir) await prepareCache(options.cacheDir, releases);
      const app = createWorkbench(releases, { ...options, server });
      server.off('request', listener);
      reply(res, 201, { url: input.mode === 'verify' ? '/?view=replay' : input.mode === 'prepare' ? '/?view=changes' : '/' });
      app.refresh();
    } catch (error) {
      reply(res, 400, { error: error instanceof SyntaxError ? 'Invalid workspace request.' : error.message });
    } finally { busy = false; }
  }
  const listener = (req, res) => setup(req, res).catch(() => { if (!res.headersSent) reply(res, 500, { error: 'Could not open workspace setup.' }); });
  server.on('request', listener);
  return { server };
}
