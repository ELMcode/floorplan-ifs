import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { cacheDirectory } from './cache.mjs';
import { catalogDownload, generatorBuild, studioEngineDirectory } from './studio-engine.mjs';
import { studioDiagnostics } from './studio.mjs';

const maxBytes = 256 * 1024 * 1024;
const fail = code => Object.assign(new Error(code), { code });

async function download(url, jar, signal, fetchDownload, onProgress) {
  const response = await fetchDownload(url, { method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(fail('STUDIO_DOWNLOAD_HTTP'), { status: response.status });
  }
  const length = Number(response.headers.get('content-length'));
  if (!response.body || length > maxBytes) {
    await response.body?.cancel();
    throw fail('STUDIO_DOWNLOAD');
  }
  const total = !response.headers.get('content-encoding') && Number.isSafeInteger(length) && length > 0 ? length : undefined;
  onProgress({ phase: 'download', received: 0, total });
  async function* bounded() {
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw fail('STUDIO_DOWNLOAD');
      onProgress({ phase: 'download', received: bytes, total });
      yield chunk;
    }
    if (!bytes || (total && bytes !== total)) throw fail('STUDIO_DOWNLOAD');
  }
  await pipeline(bounded(), createWriteStream(jar, { flags: 'wx', mode: 0o600 }), { signal });
}

/** Registers one licensed generator on the local machine after a user-selected catalogue action. */
export async function installStudioBuild({ offer, discovery, roots, signal, onProgress = () => {} }, {
  directory = studioEngineDirectory(), fetchDownload = fetch, probe = studioDiagnostics,
} = {}) {
  const { target, build } = offer ?? {};
  const { java, verifier, evidence } = discovery?.inventory ?? {};
  if (!java || !verifier || !evidence.targets.includes(target) || typeof build !== 'string' ||
      !/^[a-z0-9][a-z0-9._+-]{0,79}$/i.test(build) || !catalogDownload(target, offer.download) ||
      !discovery.inventory.offers.some(row => row.target === target && row.build === build && row.download === offer.download)) {
    throw fail('STUDIO_INSTALL_UNAVAILABLE');
  }
  const root = await cacheDirectory(directory, roots);
  const key = createHash('sha256').update(target + '/' + build).digest('hex').slice(0, 32);
  const destination = path.join(root, 'build-' + key);
  const name = 'ifs-dev-buildtasks.jar';
  async function verify(jar) {
    onProgress({ phase: 'verify' });
    if (await fs.realpath(jar) !== jar) throw fail('STUDIO_INSTALL_BUILD');
    if (await generatorBuild(jar) !== build) throw fail('STUDIO_INSTALL_BUILD');
    const result = await probe({ java, jar, verifier, expectedTarget: target, signal },
      { tempRoot: root, protectedRoots: roots, identityOnly: true });
    if (result.target !== target || !result.verified) throw fail('STUDIO_SIGNATURE');
  }
  const existing = async () => {
    try { await fs.lstat(destination); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    await verify(path.join(destination, name));
    return true;
  };
  if (await existing()) return;
  const staging = await fs.mkdtemp(path.join(root, '.incoming-'));
  try {
    const jar = path.join(staging, name);
    await download(offer.download, jar, signal, fetchDownload, onProgress);
    await verify(jar);
    await fs.writeFile(path.join(staging, 'metadata.json'), JSON.stringify({ target, buildVersion: build }), { flag: 'wx', mode: 0o600 });
    try { await fs.rename(staging, destination); }
    catch (error) { if (!await existing()) throw error; }
  } finally { await fs.rm(staging, { recursive: true, force: true, maxRetries: 3 }); }
}
