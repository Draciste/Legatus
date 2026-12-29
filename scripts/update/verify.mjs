import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { product } from './product.mjs';
import { api, compare, digest, remoteJson, request, readRelease } from './core.mjs';

export function boundStatement(st, release, tagSha, hashes) {
  const pkg = 'pkg:github/' + product.repo + '@' + release.tag,
    p = st?.predicate;
  if (
    st?._type !== 'https://in-toto.io/Statement/v1' ||
    st.predicateType !== 'https://in-toto.io/attestation/release/v0.2' ||
    p?.repository !== product.repo ||
    String(p.repositoryId) !== String(product.id) ||
    String(p.databaseId) !== String(release.id) ||
    p.tag !== release.tag ||
    p.purl !== pkg ||
    !Array.isArray(st.subject) ||
    st.subject.filter((s) => s.uri === pkg && s.digest?.sha1 === tagSha).length !== 1
  )
    throw Error('Signed release identity mismatch');
  for (const [name, sha] of Object.entries(hashes)) {
    const matches = st.subject.filter((s) => s.name === name);
    if (matches.length !== 1 || matches[0].digest?.sha256 !== sha)
      throw Error('Asset not uniquely bound by signed statement: ' + name);
  }
}
export function archivePath(name) {
  if (typeof name !== 'string' || name.length > 700 || name !== name.normalize('NFC'))
    throw Error('Invalid archive path');
  const parts = name.split('/');
  for (const s of parts) {
    if (
      !s ||
      s.length > 240 ||
      /[\\:<>"|?*\x00-\x1f\x7f]/.test(s) ||
      /[. ]$/.test(s) ||
      /^\.git$/i.test(s) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(s)
    )
      throw Error('Nonportable archive entry: ' + name);
  }
  return parts;
}
export async function extract(archiveBytes, manifestBytes, destination, yauzl) {
  const rec = JSON.parse(manifestBytes);
  if (
    !rec.files ||
    Array.isArray(rec.files) ||
    typeof rec.files !== 'object' ||
    Object.keys(rec.files).length > 12000 ||
    Object.hasOwn(rec.files, 'RELEASE-BUILD.json')
  )
    throw Error('Invalid file inventory');
  const expected = new Map(Object.entries(rec.files));
  if (!expected.size) throw Error('Empty file inventory');
  expected.set('RELEASE-BUILD.json', digest(manifestBytes));
  const canonical = new Map(),
    directories = new Set();
  for (const [name, sha] of expected) {
    const parts = archivePath(name);
    if (!/^[a-f0-9]{64}$/.test(sha)) throw Error('Invalid inventory digest');
    for (let i = 1; i <= parts.length; i++) {
      const full = parts.slice(0, i).join('/'),
        key = full.toLowerCase(),
        old = canonical.get(key);
      if (old && old !== full) throw Error('Archive path collision');
      canonical.set(key, full);
      if (i < parts.length) directories.add(full);
    }
  }
  if ([...directories].some((d) => expected.has(d))) throw Error('Archive file and directory overlap');
  const zip = await yauzl.fromBufferPromise(archiveBytes, {
    lazyEntries: true,
    strictFileNames: true,
    validateEntrySizes: true
  });
  const seen = new Set();
  let total = 0;
  try {
    if (zip.entryCount > 16000) throw Error('Too many ZIP entries');
    for await (const entry of zip.eachEntry()) {
      const dir = entry.fileName.endsWith('/'),
        name = dir ? entry.fileName.slice(0, -1) : entry.fileName;
      const parts = archivePath(name),
        kind = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (seen.has(name) || entry.isEncrypted() || ![0, dir ? 0x4000 : 0x8000].includes(kind))
        throw Error('Duplicate or unsupported ZIP entry');
      seen.add(name);
      if (dir) {
        if (!directories.has(name) || entry.uncompressedSize !== 0) throw Error('Unexpected directory');
        continue;
      }
      if (!expected.has(name) || entry.uncompressedSize > 32 * 1024 * 1024)
        throw Error('Unlisted or oversized ZIP file');
      total += entry.uncompressedSize;
      if (total > 192 * 1024 * 1024) throw Error('Release expands beyond limit');
      const stream = await zip.openReadStreamPromise(entry),
        chunks = [];
      let n = 0;
      for await (const chunk of stream) {
        n += chunk.length;
        if (n > entry.uncompressedSize) throw Error('Invalid expanded size');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, n);
      if (n !== entry.uncompressedSize || digest(bytes) !== expected.get(name))
        throw Error('Release inventory mismatch: ' + name);
      const target = path.join(destination, ...parts);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, bytes, {
        flag: 'wx',
        mode: (entry.externalFileAttributes >>> 16) & 0o111 ? 0o755 : 0o644
      });
      expected.delete(name);
    }
    if (expected.size) throw Error('Incomplete release ZIP');
  } finally {
    zip.close();
  }
}
export function boundAssets(release, available) {
  const prefix = product.name + '-' + release.tag,
    names = [prefix + '.zip', prefix + '.manifest.json'],
    hashes = {};
  if (product.name === 'DevAiAye') names.push(prefix + '.guides.zip');
  // The SBOM is a signed companion, never an installable module or a guides pack.
  const sbom = product.name === 'Legatus' && compare(release.version, '0.1.42') >= 0 ? prefix + '.sbom.zip' : null;
  for (const name of sbom ? [...names, sbom, 'SHA256SUMS'] : names) {
    const assets = available.filter((a) => a.name === name);
    if (
      assets.length !== 1 ||
      assets[0].state !== 'uploaded' ||
      !/^sha256:[a-f0-9]{64}$/.test(assets[0].digest)
    )
      throw Error('Missing immutable asset: ' + name);
    hashes[name] = assets[0].digest.slice(7);
  }
  return { names, hashes, sbom };
}

export async function verifiedStage(version, destination, libsDir, trustDir) {
  const require = createRequire(path.join(libsDir, 'package.json'));
  const { bundleFromJSON } = require('@sigstore/bundle'),
    { Verifier, toSignedEntity, toTrustMaterial } = require('@sigstore/verify');
  const { getTrustedRoot } = require('@sigstore/tuf'),
    yauzl = require('yauzl');
  const raw = await remoteJson(api('releases/tags/v' + version)),
    release = readRelease(raw);
  if (release.version !== version || !release.immutable)
    throw Error('Expected the immutable requested release');
  const tag = await remoteJson(api('git/ref/tags/' + release.tag));
  if (tag.ref !== 'refs/tags/' + release.tag || !/^[a-f0-9]{40}$/.test(tag.object?.sha))
    throw Error('Invalid tag reference');
  let target = tag.object;
  for (let n = 0; target.type === 'tag' && n < 5; n++) {
    const peeled = await remoteJson(api('git/tags/' + target.sha));
    if (peeled.sha !== target.sha || !/^[a-f0-9]{40}$/.test(peeled.object?.sha))
      throw Error('Tag identity mismatch');
    target = peeled.object;
  }
  if (target.type !== 'commit') throw Error('Release tag did not resolve to a commit');
  const { names, sbom, hashes } = boundAssets(release, raw.assets);
  const entries = await remoteJson(
    api('attestations/sha1:' + tag.object.sha + '?predicate_type=release&per_page=100')
  );
  const rootFile = new URL('github-root.json', import.meta.url);
  if (digest(await readFile(rootFile)) !== '98cba97be9075bc98b2322de3de85fbd1b70ec7392991dfd2f53d215bede1a8d')
    throw Error('Unexpected GitHub TUF bootstrap root');
  const trusted = await getTrustedRoot({
    rootPath: fileURLToPath(rootFile),
    mirrorURL: 'https://tuf-repo.github.com',
    cachePath: trustDir,
    retry: 0,
    timeout: 14000
  });
  const verifier = new Verifier(toTrustMaterial(trusted, {}), {
    ctlogThreshold: 0,
    tlogThreshold: 0,
    timestampThreshold: 1
  });
  let verified = false,
    last = 'missing attestation';
  for (const item of entries.attestations ?? []) {
    try {
      const b = item.bundle,
        entity = toSignedEntity(bundleFromJSON(b));
      if (
        b.dsseEnvelope?.payloadType !== 'application/vnd.in-toto+json' ||
        entity.key.$case !== 'certificate' ||
        !entity.timestamps?.some((t) => t.$case === 'timestamp-authority')
      )
        throw Error('Expected signed and timestamped release statement');
      verifier.verify(entity, { subjectAlternativeName: /^https:\/\/dotcom\.releases\.github\.com$/ });
      boundStatement(
        JSON.parse(Buffer.from(b.dsseEnvelope.payload, 'base64')),
        release,
        tag.object.sha,
        hashes
      );
      verified = true;
      break;
    } catch (e) {
      last = e.message;
    }
  }
  if (!verified) throw Error('GitHub release signature verification failed: ' + last);
  const bytes = [];
  for (const name of names) {
    const asset = raw.assets.find((a) => a.name === name),
      url = 'https://github.com/' + product.repo + '/releases/download/' + release.tag + '/' + name;
    if (asset.browser_download_url !== url) throw Error('Asset URL mismatch');
    const data = (
      await request(url, { asset: true, limit: name.endsWith('.zip') ? 64 * 1024 * 1024 : 4 * 1024 * 1024 })
    ).bytes;
    if (data.length !== asset.size || digest(data) !== hashes[name])
      throw Error('Downloaded asset failed signed digest check');
    bytes.push(data);
  }
  const manifest = JSON.parse(bytes[1]);
  if (
    manifest.schema !== 1 ||
    manifest.repository !== product.repo ||
    manifest.version !== version ||
    manifest.tag !== release.tag ||
    manifest.commit !== target.sha
  )
    throw Error('Mismatched signed release manifest');
  await extract(bytes[0], bytes[1], destination, yauzl);
  if (names[2]) await writeFile(path.join(destination, names[2]), bytes[2], { flag: 'wx', mode: 0o600 });
  return {
    version,
    releaseId: release.id,
    commit: target.sha,
    tagObject: tag.object.sha,
    manifestSha256: hashes[names[1]],
    zipSha256: hashes[names[0]],
    ...(sbom ? { sbomSha256: hashes[sbom] } : {}),
    ...(names[2] ? { guideSha256: hashes[names[2]] } : {})
  };
}
