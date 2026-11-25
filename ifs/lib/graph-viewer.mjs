import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { graphChunks } from './graph-exchange.mjs';

const assets = new Map([
  ['/graph-exchange', ['../assets/graph-exchange.html', 'text/html; charset=utf-8']],
  ['/graph-exchange.css', ['../assets/graph-exchange.css', 'text/css; charset=utf-8']],
  ['/graph-exchange.js', ['../assets/graph-exchange.js', 'text/javascript; charset=utf-8']],
  ['/graph-model.mjs', ['./graph-model.mjs', 'text/javascript; charset=utf-8']],
  ['/floorplan/design.css', ['../../skills/floorplan/assets/design.css', 'text/css; charset=utf-8']],
  ['/floorplan/theme.js', ['../../skills/floorplan/assets/theme.js', 'text/javascript; charset=utf-8']],
  ['/floorplan/logo.png', ['../../skills/floorplan/assets/logo.png', 'image/png']],
  ['/floorplan/favicon.png', ['../../skills/floorplan/assets/favicon.png', 'image/png']],
]);
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export function createGraphViewer(graph) {
  const key = randomBytes(18).toString('base64url');
  async function route(request, response) {
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin) ||
      ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
      response.writeHead(403, headers).end();
      return;
    }
    if (request.method !== 'GET') { response.writeHead(405, headers).end(); return; }
    const url = new URL(request.url, origin);
    if (url.origin !== origin) { response.writeHead(403, headers).end(); return; }
    if (url.pathname === '/') {
      response.writeHead(302, { ...headers, Location: '/graph-exchange' }).end();
      return;
    }
    if (url.pathname === '/graph-exchange-data' && url.searchParams.get('key') === key) {
      response.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      await pipeline(Readable.from(graphChunks(graph)), response);
      return;
    }
    const asset = assets.get(url.pathname);
    if (!asset) { response.writeHead(404, headers).end(); return; }
    const [filename, type] = asset;
    const bytes = await readFile(new URL(filename, import.meta.url));
    response.writeHead(200, { ...headers, 'Content-Type': type }).end(bytes);
  }
  const server = http.createServer((request, response) => route(request, response).catch(() => {
    if (response.headersSent) response.destroy();
    else response.writeHead(500, headers).end();
  }));
  const url = () => 'http://127.0.0.1:' + server.address().port + '/graph-exchange?preloaded=' + key;
  return { server, url };
}
