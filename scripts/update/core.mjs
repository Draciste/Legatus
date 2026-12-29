import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, mkdir, realpath, rename, rm, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { product } from './product.mjs';
import { at, fault, windowsReplacementEvidence, withCleanup } from './diagnostics.mjs';

export const source = fileURLToPath(new URL('../../', import.meta.url));
export const day = 86400000;
export const modes = ['notify', 'manual', 'auto'];
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const validVersion = (v) =>
  typeof v === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(v);
export function compare(a, b) {
  if (!validVersion(a) || !validVersion(b)) throw Error('Expected stable numeric versions');
  const av = a.split('.').map(Number),
    bv = b.split('.').map(Number);
  return av[0] - bv[0] || av[1] - bv[1] || av[2] - bv[2];
}
export async function metadataBytes(file) {
  const stat = await lstat(file);
  const limit = 4 * 1024 * 1024;
  if (!stat.isFile() || stat.size > limit)
    throw Error('Invalid metadata file: ' + path.basename(file));
  const bytes = await readFile(file);
  if (bytes.length > limit) throw Error('Invalid metadata file: ' + path.basename(file));
  return bytes;
}
export async function json(file, fallback) {
  try {
    return JSON.parse((await metadataBytes(file)).toString('utf8'));
  } catch (e) {
    if (e.code === 'ENOENT' && arguments.length > 1) return fallback;
    throw e;
  }
}
export async function atomic(file, data) {
  return atomicBytes(file, JSON.stringify(data, null, 2) + '\n');
}
export async function atomicBytes(file, bytes) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const existing = await lstat(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  if (existing && !existing.isFile())
    throw fault('UNEXPECTED_FILE_TYPE', 'Expected a regular installer file.', { path: file });
  if (existing && !(existing.mode & 0o222))
    throw fault('READ_ONLY_COMPONENT', 'Installer file is marked read-only.', { path: file });
  const tmp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(tmp, 'wx', 0o600);
  await withCleanup(
    async () => {
      await withCleanup(
        async () => {
          await handle.writeFile(bytes);
          await handle.sync();
        },
        () => handle.close(),
        'close-temporary-file'
      );
      try {
        await rename(tmp, file);
      } catch (e) {
        if (existing && process.platform === 'win32' && ['EACCES', 'EPERM', 'EBUSY'].includes(e.code))
          e.replacementAccess = await windowsReplacementEvidence(file);
        throw e;
      }
    },
    () => rm(tmp, { force: true }),
    'remove-temporary-file'
  );
}
export async function lock(dir, work) {
  await at('acquire-maintenance-lock', () => mkdir(dir, { recursive: true, mode: 0o700 }));
  const file = path.join(dir, 'update.lock');
  let handle;
  try {
    handle = await open(file, 'wx', 0o600);
  } catch (e) {
    if (e.code === 'EEXIST')
      throw fault(
        'UPDATE_LOCKED',
        'Update in progress or interrupted. Inspect update.lock before recovering.',
        { phase: 'acquire-maintenance-lock', file, ownerObservation: updateLockOwner(await json(file, null).catch(() => null)) }
      );
    e.phase = 'acquire-maintenance-lock';
    throw e;
  }
  return withCleanup(
    async () => {
      await at('record-maintenance-owner', () =>
        withCleanup(
          () =>
            handle.writeFile(
              JSON.stringify({ pid: process.pid, host: os.hostname(), since: new Date().toISOString() })
            ),
          () => handle.close(),
          'close-maintenance-lock'
        )
      );
      return work();
    },
    () => rm(file),
    'release-maintenance-lock'
  );
}
export function updateLockOwner(owner) {
  const machine = os.hostname();
  const local = owner?.host === machine || (process.platform === 'win32' &&
    typeof owner?.host === 'string' && /^[A-Za-z0-9._-]+$/.test(owner.host) &&
    owner.host.toLowerCase() === machine.toLowerCase());
  if (!local || !Number.isSafeInteger(owner.pid) ||
      owner.pid <= 0 || owner.pid > 2147483647 || typeof owner.since !== 'string' ||
      !Number.isFinite(Date.parse(owner.since)))
    return { state: 'unverified', reason: 'local-owner-identity-unavailable' };
  try {
    process.kill(owner.pid, 0); // Existence probe only. No signal is delivered.
    return { state: 'pid-present', reason: 'existence-only-process-identity-not-verified' };
  } catch (error) {
    return error.code === 'ESRCH'
      ? { state: 'pid-absent', reason: 'local-recorded-pid-not-found' }
      : { state: 'unverified', reason: 'local-process-observation-unavailable' };
  }
}
export function stateBase() {
  const override = process.env[product.name.toUpperCase() + '_UPDATE_DIR'];
  if (override && !path.isAbsolute(override)) throw Error('Update state directory must be absolute.');
  if (override) return override;
  const abs = (s, fallback) => (s && path.isAbsolute(s) ? s : fallback);
  if (process.platform === 'win32')
    return path.join(
      abs(process.env.LOCALAPPDATA, path.join(os.homedir(), 'AppData', 'Local')),
      product.name,
      'updates'
    );
  if (process.platform === 'darwin')
    return path.join(os.homedir(), 'Library', 'Application Support', product.name, 'updates');
  return path.join(
    abs(process.env.XDG_STATE_HOME, path.join(os.homedir(), '.local', 'state')),
    product.name.toLowerCase(),
    'updates'
  );
}
export async function marker(home) {
  const state = await json(path.join(home, 'managed.json'));
  if (
    state.schema !== 1 ||
    state.repository !== product.repo ||
    ![state.active, state.previous].every((v) => v === null || validVersion(v))
  )
    throw Error('Invalid managed installation record');
  return state;
}
export async function context(root = source, managed = null, { allowUnselected = false } = {}) {
  root = await realpath(root);
  const local = (await json(path.join(root, product.meta))).version;
  if (!validVersion(local)) throw Error('Invalid installed version');
  let ownership = 'external';
  if (!managed && path.basename(path.dirname(root)) === 'releases' && path.basename(root) === local) {
    const parent = path.dirname(path.dirname(root));
    if (await json(path.join(parent, 'managed.json'), null)) managed = parent;
  }
  if (managed) {
    managed = await realpath(managed);
    const record = await marker(managed);
    if (path.relative(managed, root) !== path.join('releases', local) || (!record.active && !allowUnselected))
      throw Error('Managed path mismatch');
    ownership = 'managed';
  } else if (
    await lstat(path.join(root, '.git')).then(
      () => true,
      (e) => {
        if (e.code === 'ENOENT') return false;
        throw e;
      }
    )
  )
    ownership = 'git';
  const stateDir = managed
    ? path.join(managed, 'maintenance')
    : path.join(stateBase(), digest(process.platform === 'win32' ? root.toLowerCase() : root).slice(0, 24));
  return { root, local, managed, stateDir, ownership };
}
export async function settings(ctx) {
  const cfg = await json(path.join(ctx.stateDir, 'settings.json'), { mode: 'notify', pin: null });
  if (
    !cfg || typeof cfg !== 'object' || Array.isArray(cfg) ||
    !modes.includes(cfg.mode) ||
    !(cfg.pin === null || validVersion(cfg.pin)) ||
    (cfg.mode === 'auto' && !ctx.managed) ||
    (cfg.inventory != null && (typeof cfg.inventory !== 'string' || !path.isAbsolute(cfg.inventory)))
  )
    throw Object.assign(Error('Invalid update settings for this installation'), { code: 'INVALID_UPDATE_SETTINGS' });
  return cfg;
}
export async function request(url, { limit = 2 * 1024 * 1024, etag, asset = false } = {}) {
  const headers = {
    'User-Agent': product.name + '-release-check',
    ...(etag ? { 'If-None-Match': etag } : {})
  };
  const signal = AbortSignal.timeout(asset ? 90000 : 15000);
  for (let hop = 0; hop < 4; hop++) {
    const addr = new URL(url);
    const hosts = asset
      ? ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']
      : [
          'api.github.com',
          'registry.npmjs.org',
          'pypi.org',
          'www.python.org',
          'nodejs.org',
          'googlechromelabs.github.io',
          'versionhistory.googleapis.com',
          'ffmpeg.martin-riedl.de'
        ];
    if (
      addr.protocol !== 'https:' ||
      addr.username ||
      addr.password ||
      addr.port ||
      !hosts.includes(addr.hostname)
    )
      throw Error('Unexpected public update origin');
    let r;
    try {
      r = await fetch(addr, { headers, signal, redirect: 'manual', credentials: 'omit' });
    } catch (e) {
      throw Object.assign(
        Error(
          'Cannot reach ' +
            addr.hostname +
            ' (' +
            (e.cause?.code ?? e.name) +
            '). Check network, TLS trust and the Node executable permission.'
        ),
        { cause: e }
      );
    }
    if (r.status === 304) return { status: 304 };
    if ([301, 302, 303, 307, 308].includes(r.status) && asset) {
      await r.body?.cancel();
      if (!r.headers.get('location')) throw Error('Missing asset redirect');
      url = new URL(r.headers.get('location'), addr).href;
      continue;
    }
    if (!r.ok) {
      await r.body?.cancel();
      const retry = r.headers.get('retry-after'),
        reset = r.headers.get('x-ratelimit-reset');
      const retryAt = retry
        ? /^\d+$/.test(retry)
          ? Date.now() + Number(retry) * 1000
          : Date.parse(retry)
        : Number(reset) * 1000;
      throw Object.assign(Error('HTTP ' + r.status + ' from ' + addr.hostname), {
        status: r.status,
        retryAt
      });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > limit) throw Error('Update response exceeds allowed size at ' + addr.hostname);
      chunks.push(chunk);
    }
    return { status: r.status, etag: r.headers.get('etag'), bytes: Buffer.concat(chunks, size) };
  }
  throw Error('Too many release redirects');
}
export const api = (suffix) => 'https://api.github.com/repos/' + product.repo + '/' + suffix;
export async function remoteJson(url, options) {
  return JSON.parse((await request(url, options)).bytes);
}
export function readRelease(data) {
  const version = data.tag_name?.slice(1);
  if (
    !validVersion(version) ||
    data.tag_name !== 'v' + version ||
    data.prerelease !== false ||
    data.draft !== false ||
    !Number.isSafeInteger(data.id) ||
    data.html_url !== 'https://github.com/' + product.repo + '/releases/tag/' + data.tag_name
  )
    throw Error('Unrecognized stable release');
  const assets = (data.assets ?? []).filter(
    (a) => a.name === product.name + '-' + data.tag_name + '.manifest.json'
  );
  const manifestSha256 =
    assets.length === 1 && /^sha256:[a-f0-9]{64}$/.test(assets[0].digest) ? assets[0].digest.slice(7) : null;
  return {
    version,
    tag: data.tag_name,
    id: data.id,
    url: data.html_url,
    immutable: data.immutable === true,
    manifestSha256
  };
}
export const isCurrentVerifier = (v) =>
  validVersion(v) &&
  ((v.split('.')[0] === '22' && compare(v, '22.22.2') >= 0) ||
    (v.split('.')[0] === '24' && compare(v, '24.15.0') >= 0) ||
    compare(v, '26.0.0') >= 0);
