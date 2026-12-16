// Read-only release identity. Network access is explicit and uses public GitHub metadata.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const repository = 'Draciste/Legatus';
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const commitPattern = /^[a-f0-9]{40}$/;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async name => JSON.parse(await readFile(path.join(root, name), 'utf8'));
const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', root, ...args],
  { encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function buildRecord(version) {
  const name = path.join(root, 'RELEASE-BUILD.json');
  let stat;
  try { stat = await lstat(name); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error('Invalid release inventory file');
  const bytes = await readFile(name);
  const rec = JSON.parse(bytes);
  if (rec.schema !== 1 || rec.repository !== repository || rec.version !== version ||
      rec.tag !== 'v' + version || !commitPattern.test(rec.commit) || !rec.files ||
      typeof rec.files !== 'object' || Array.isArray(rec.files) || !Object.keys(rec.files).length) {
    throw Error('Release inventory does not match the product metadata');
  }
  return { rec, digest: 'sha256:' + sha256(bytes) };
}

async function verifyInventory(files) {
  const changed = [];
  for (const [name, expected] of Object.entries(files)) {
    const parts = name.split('/');
    if (!/^[a-f0-9]{64}$/.test(expected) || parts.some(p => !p || p === '.' || p === '..' ||
        /[\\:\0]/.test(p) || p.toLowerCase() === '.git')) throw Error('Invalid release inventory entry');
    const target = path.join(root, ...parts);
    try {
      if (await realpath(target) !== target || !(await lstat(target)).isFile()) {
        changed.push(name);
        continue;
      }
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(target)) hash.update(chunk);
      if (hash.digest('hex') !== expected) changed.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      changed.push(name);
    }
  }
  return { state: changed.length ? 'changed' : 'match', checked: Object.keys(files).length, changed,
    scope: 'Files listed in the inventory. Additional files and installed dependencies are outside this check.' };
}

async function localSource(version, verify) {
  let ownCheckout = false;
  try { ownCheckout = await realpath(git('rev-parse', '--show-toplevel')) === root; } catch { /* Git is optional for an archive. */ }
  if (ownCheckout) {
    const commit = git('rev-parse', 'HEAD');
    const dirty = Boolean(git('status', '--porcelain=v1', '--untracked-files=normal'));
    if (!verify) return { kind: 'git', commit, dirty };
    // Git's clean filter can hide physical CRLF even in a clean checkout.
    const lineEndings = [];
    for (const row of git('ls-files', '--eol', '-z').split('\0')) {
      if (!row) continue;
      const tab = row.indexOf('\t');
      if (tab < 0) throw Error('Missing Git line-ending metadata');
      const [index, worktree, attr] = row.slice(0, tab).trim().split(/\s+/);
      if (attr !== 'attr/-text' && index === 'i/lf' &&
          (worktree === 'w/crlf' || worktree === 'w/mixed')) {
        lineEndings.push({ path: row.slice(tab + 1), format: worktree.slice(2) });
      }
    }
    return { kind: 'git', commit, dirty, verification: {
      state: dirty || lineEndings.length ? 'changed' : 'match', lineEndings,
      scope: 'Git status plus physical CRLF or mixed line endings in LF sources. Use the named ZIP for exact release verification.'
    } };
  }
  const record = await buildRecord(version);
  if (record) return { kind: 'release-archive', commit: record.rec.commit, manifestDigest: record.digest,
    ...(verify ? { verification: await verifyInventory(record.rec.files) } : {}) };
  let revision = '';
  try { revision = (await readFile(path.join(root, 'RELEASE-REVISION'), 'utf8')).trim(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return { kind: commitPattern.test(revision) ? 'source-archive' : 'unrecorded-copy',
    commit: commitPattern.test(revision) ? revision : null,
    ...(verify ? { verification: { state: 'unavailable', scope: 'No Git tree or release file inventory.' } } : {}) };
}

async function github(endpoint) {
  const response = await fetch('https://api.github.com/repos/' + repository + endpoint,
    { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/vnd.github+json' } });
  if (!response.ok) throw Error('GitHub HTTP ' + response.status + ' for ' + endpoint);
  return response.json();
}

async function latest() {
  const release = await github('/releases/latest');
  const version = release.tag_name?.slice(1);
  if (release.draft || release.prerelease || release.tag_name !== 'v' + version || !versionPattern.test(version))
    throw Error('Unexpected stable release metadata');
  let { object } = await github('/git/ref/tags/' + release.tag_name);
  for (let depth = 0; object?.type === 'tag' && depth < 8; depth++) {
    if (!commitPattern.test(object.sha)) throw Error('Invalid Git tag reference');
    ({ object } = await github('/git/tags/' + object.sha));
  }
  if (object?.type !== 'commit' || !commitPattern.test(object.sha)) throw Error('Release tag did not resolve to a commit');
  const manifest = release.assets.find(asset => asset.name === 'Legatus-' + release.tag_name + '.manifest.json');
  return { repository, version, tag: release.tag_name, commit: object.sha, immutable: release.immutable === true,
    manifestDigest: /^sha256:[a-f0-9]{64}$/.test(manifest?.digest) ? manifest.digest : null };
}

function compare(local, upstream) {
  const left = local.version.split('.').map(BigInt), right = upstream.version.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (left[i] < right[i]) return 'newer-stable-available';
    if (left[i] > right[i]) return 'local-version-higher';
  }
  if (!local.source.commit) return 'same-version-unknown-origin';
  if (local.source.commit !== upstream.commit) return 'same-version-different-commit';
  if (local.source.dirty || local.source.verification?.state === 'changed') return 'local-changes';
  if (local.source.kind === 'release-archive') {
    if (!upstream.manifestDigest) return 'same-commit-unverified-inventory';
    if (local.source.manifestDigest !== upstream.manifestDigest) return 'inventory-differs';
  }
  return 'same-release-commit';
}

try {
  const args = process.argv.slice(2);
  if (args.some(arg => !['--online', '--verify-files', '--require-match'].includes(arg))) throw Error('Usage: release-status.mjs [--online] [--verify-files] [--require-match]');
  const { version, name } = await json('scripts/RELEASE.json');
  if (name !== 'Legatus' || !versionPattern.test(version)) throw Error('Invalid product manifest');
  const lock = await json('scripts/agents-sdk/package-lock.json');
  for (const part of [await json('scripts/agents-sdk/package.json'), lock, lock.packages['']]) {
    if (part?.version !== version) throw Error('Component version differs from the product manifest');
  }
  if (args.includes('--require-match')) args.push('--online', '--verify-files');
  const source = await localSource(version, args.includes('--verify-files'));
  const dependencies = (await json('scripts/agents-sdk/package.json')).dependencies;
  const locked = lock.packages[''].dependencies;
  if (!locked || Object.keys(dependencies).length !== Object.keys(locked).length ||
      Object.entries(dependencies).some(([key, value]) => locked[key] !== value)) {
    throw Error('Runtime dependency pins differ from the lockfile');
  }
  const result = { repository, version, source,
    runtimeLock: { path: 'scripts/agents-sdk/package-lock.json', sha256: sha256(await readFile(path.join(root, 'scripts/agents-sdk/package-lock.json'))), dependencies } };
  if (args.includes('--online')) {
    try { result.upstream = await latest(); result.comparison = compare(result, result.upstream); }
    catch (error) { result.comparison = 'unknown'; result.error = error.message; process.exitCode = 1; }
  }
  if (args.includes('--require-match') && result.comparison !== 'same-release-commit') process.exitCode = 1;
  if (source.verification && source.verification.state !== 'match' || result.comparison === 'inventory-differs') process.exitCode = 1;
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(JSON.stringify({ error: error.message }));
  process.exitCode = 1;
}
