import http from 'node:http';
import https from 'node:https';

const MAX_BYTES = 256 * 1024;

export function normalizeEndpoint(value) {
  const input = typeof value === 'string' ? value.trim() : '';
  const authority = /^https?:\/\/([^/]+)/i.exec(input)?.[1];
  if (!authority || authority.includes('@') || input.length > 4096 || /[?#\\\u0000-\u0020\u007f]/.test(input)) {
    throw new Error('Enter an HTTP or HTTPS API base URL without credentials, query parameters or a fragment.');
  }
  let url;
  try { url = new URL(input); }
  catch { throw new Error('Check the host and port in the API base URL.'); }
  return url.origin + (url.pathname.replace(/\/+$/, '') || '/v1');
}

function validModel(id) {
  return typeof id === 'string' && id.trim().length > 0 && id.length <= 256 && !/[\u0000-\u001f\u007f]/.test(id);
}

function statusError(status, listing) {
  if (status >= 300 && status < 400) return 'The provider redirected the request. Enter its final API base URL.';
  if (status === 401 || status === 403) return 'The provider denied access (HTTP ' + status + '). Check the API key and its permissions.';
  if (status === 404 || status === 405) return listing
    ? 'Model discovery is unavailable. Check the API base URL or enter a model ID manually.'
    : 'Chat completions are unavailable for this URL or model. Check the API base URL and model ID.';
  if (status === 429) return 'The provider rate limit was reached. Try again later.';
  return 'The provider returned HTTP ' + status + '. Check the provider settings and model availability.';
}

async function requestJson({ baseUrl, apiKey }, suffix, body, signal) {
  const url = new URL(normalizeEndpoint(baseUrl) + suffix);
  const headers = { Accept: 'application/json' };
  if (apiKey != null && apiKey !== '') {
    if (typeof apiKey !== 'string' || apiKey.length > 8192 || /[^\x20-\x7e]/.test(apiKey)) {
      throw new Error('Enter a valid single-line API key.');
    }
    headers.Authorization = 'Bearer ' + apiKey;
  }
  if (body !== undefined) {
    const size = Buffer.byteLength(body);
    if (size > MAX_BYTES) throw new Error('The question and its evidence exceed the provider request size limit.');
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = size;
  }
  const transport = url.protocol === 'https:' ? https : http;
  const networkError = () => new Error(signal.aborted
    ? 'The provider request timed out or was canceled.'
    : 'Could not complete the provider request. Check the URL, network connection and server availability.');
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      const request = transport.request(url, { method: body === undefined ? 'GET' : 'POST', headers, agent: false, signal }, resolve);
      request.on('error', reject);
      request.end(body);
    });
  } catch { throw networkError(); }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.destroy();
    throw new Error(statusError(response.statusCode, body === undefined));
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_BYTES) break;
      chunks.push(chunk);
    }
  } catch { throw networkError(); }
  if (size > MAX_BYTES) throw new Error('The provider response exceeds the size limit.');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('The provider returned invalid JSON. Check the API base URL.'); }
}

export async function listHttpModels(settings, signal = AbortSignal.timeout(10000)) {
  const result = await requestJson(settings, '/models', undefined, signal);
  if (!Array.isArray(result?.data)) throw new Error('The provider did not return a model list. Enter a model ID manually.');
  return [...new Set(result.data.map(entry => entry?.id).filter(validModel))].slice(0, 100);
}

export async function askHttp(settings, messages, signal = AbortSignal.timeout(60000)) {
  if (!validModel(settings.model)) throw new Error('Enter a valid model ID.');
  const body = JSON.stringify({ model: settings.model, messages, stream: false,
    ...(settings.kind === 'local' ? { temperature: 0, max_tokens: 350 } : {}) });
  const result = await requestJson(settings, '/chat/completions', body, signal);
  const content = result?.choices?.[0]?.message?.content;
  const answer = Array.isArray(content)
    ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('')
    : content;
  if (typeof answer !== 'string' || !answer.trim()) throw new Error('The provider returned no answer text. Check the selected chat model.');
  return answer.trim();
}
