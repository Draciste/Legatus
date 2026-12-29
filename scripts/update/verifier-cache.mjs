// Installer-private npm caches. A successful npm exit can omit optional packages.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { lstat, open, readdir, readFile, copyFile, mkdir, rename, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { digest } from './core.mjs';
import { at, fault, withCleanup } from './diagnostics.mjs';

const index = JSON.parse(await readFile(new URL('verifier-files.json', import.meta.url), 'utf8'));
const schemaDependencies = ['ajv', 'fast-deep-equal', 'fast-uri', 'json-schema-traverse', 'require-from-string'];
const miss = message => fault('VERIFIER_INCOMPLETE', message);
const check = (ok, message) => { if (!ok) throw miss(message); };
const absent = error => ['ENOENT', 'ENOTDIR', 'VERIFIER_INCOMPLETE'].includes(error.code);

async function info(file) {
  const stat = await lstat(file);
  if (stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) {
    throw fault('VERIFIER_UNSAFE_PATH', 'Unexpected link or special file in verifier cache', { path: file });
  }
  return stat;
}
async function folder(dir) {
  check((await info(dir)).isDirectory(), 'Expected directory: ' + dir);
}
async function small(file, max = 1024 * 1024) {
  const st = await info(file);
  check(st.isFile() && st.size <= max, 'Invalid verifier metadata: ' + file);
  return readFile(file);
}
async function fileDigest(file, st, remaining) {
  check(st.isFile() && st.size <= remaining, 'Unexpected verifier file: ' + file);
  const h = createHash('sha256');
  const handle = await open(file, 'r');
  try {
    let count = 0;
    const buffer=Buffer.allocUnsafe(Math.min(256*1024, st.size+1));
    for (;;) {
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,st.size+1-count),count);
      if (!bytesRead) break;
      count += bytesRead;
      check(count <= st.size, 'Verifier file changed');
      h.update(buffer.subarray(0,bytesRead));
    }
    check(count === st.size, 'Incomplete verifier read');
    return h.digest('hex');
  } finally { await handle.close(); }
}

async function verifyPackage(dir, pin, binary) {
  let total = 0;
  const rows = new Map(), pending=[];
  async function flush() {
    // Limit both file handles and memory. Close every handle before failure or cleanup.
    const results=await Promise.allSettled(pending.splice(0).map(async ([file,stat])=>{
      rows.set(file,await fileDigest(path.join(dir,file),stat,pin.size));
    }));
    for (const result of results) if(result.status==='rejected') throw result.reason;
  }
  async function walk(base) {
    await folder(path.join(dir, base));
    const entries = binary ? (base ? [binary] : ['bin', 'package.json']) : await readdir(path.join(dir, base));
    for (const name of entries) {
      const file = base ? base + '/' + name : name;
      const stat = await info(path.join(dir, file));
      if (stat.isDirectory()) {
        check((!binary || file === 'bin') && file.split('/').length <= 32, 'Unexpected verifier directory');
        await walk(file);
      } else {
        check(rows.size + pending.length < pin.files, 'Excess files in verifier package');
        total += stat.size;
        check(total <= pin.size, 'Verifier files exceed the locked byte count');
        pending.push([file,stat]);
        if(pending.length>=8) await flush();
      }
    }
  }
  await walk('');
  await flush();
  const tree = [...rows.keys()].sort().map(key => rows.get(key) + '  ' + key + '\n').join('');
  check(total === pin.size && rows.size === pin.files && digest(tree) === pin.sha256,
    'Wrong verifier contents: ' + path.basename(dir));
}

async function manifest(root, hash, pins) {
  await folder(root);
  check(pins.lock === hash && digest(await small(path.join(root, 'package-lock.json'))) === hash &&
    digest(await small(path.join(root, 'package.json'))) === pins.manifest, 'Verifier manifest or lock mismatch');
}

// Only the explicitly selected runtime is inspected. Never execute package
// code here or share the mutable SDK with the private rollback verifier.
export async function inspectSdk(root, { schemaOnly=false }={}) {
  const pins=index.runtime;
  await manifest(root, pins.lock, pins);
  const modules=path.join(root, 'node_modules');
  await folder(modules);
  const names=schemaOnly ? schemaDependencies : Object.keys(pins.packages);
  if (!schemaOnly) {
    for (const entry of await readdir(modules))
      check(entry === '.package-lock.json' || names.includes(entry), 'Unexpected runtime module: ' + entry);
  }
  for (const name of names)
    await verifyPackage(path.join(modules,name),pins.packages[name]);
  return {state:'verified', packages:names.length,
    files:names.reduce((sum,key)=>sum+pins.packages[key].files,0)};
}

export async function inspect(root, hash, { portable, schemaOnly = false, ready = true } = {}) {
  const pins = portable ? index.node : index.libraries;
  await manifest(root, hash, pins);
  if (ready) check((await small(path.join(root, '.ready'), 64)).toString() === hash, 'Invalid verifier completion marker');
  const modules = path.join(root, 'node_modules');
  await folder(modules);
  if (portable) {
    const pin = pins.packages[portable];
    if (!pin) throw fault('VERIFIER_PLATFORM', 'No portable verifier for ' + portable + '. Set LEGATUS_VERIFIER_NODE.');
    await verifyPackage(path.join(modules, portable), pin, process.platform === 'win32' ? 'node.exe' : 'node');
    return;
  }
  const names = Object.keys(pins.packages);
  // Exclude shadow modules at both the root and a scope. npm's generated lock is not code.
  for (const scope of ['', ...new Set(names.filter(n => n.startsWith('@')).map(n => n.split('/')[0]))]) {
    const place = path.join(modules, scope);
    if (schemaOnly && scope) continue;
    await folder(place);
    for (const entry of await readdir(place)) {
      if (!scope && entry === '.package-lock.json') continue;
      const name = scope ? scope + '/' + entry : entry;
      check(names.some(n => n === name || n.startsWith(name + '/')), 'Unexpected verifier module: ' + name);
    }
  }
  for (const name of schemaOnly ? schemaDependencies : names)
    await verifyPackage(path.join(modules, name), pins.packages[name]);
}
export async function usableSchemaCache(dest, hash) {
  try {
    await folder(path.dirname(dest));
    await inspect(dest, hash, { schemaOnly: true });
    return dest;
  } catch (error) {
    if (absent(error) || error.code === 'VERIFIER_UNSAFE_PATH') return null;
    throw error;
  }
}

const loadProbe = `
  const dep = require('node:module').createRequire(require('node:path').join(process.cwd(),'package.json'));
  const check = (value) => { if(typeof value !== 'function') throw Error('Verifier export missing') };
  check(dep('@sigstore/bundle').bundleFromJSON);
  const verify = dep('@sigstore/verify');
  [verify.Verifier, verify.toSignedEntity, verify.toTrustMaterial, dep('@sigstore/tuf').getTrustedRoot,
    dep('yauzl').open, dep('ajv'), dep('ajv/dist/2019'), dep('ajv/dist/2020')].forEach(check);
  process.stdout.write('ready');
`;
async function move(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      if (attempt === 4 || !['EPERM','EBUSY','EACCES'].includes(error.code)) throw error;
      await delay(50 * (2 ** attempt));
    }
  }
}

// Called under the managed installation lock. Never repair by deleting an existing selection.
export async function ensurePackage({ from, hash, dest, portable, node, ci, run }) {
  const cache = path.dirname(dest);
  const pins = portable ? index.node : index.libraries;
  await manifest(from, hash, pins);
  if (portable && !Object.hasOwn(pins.packages, portable))
    throw fault('VERIFIER_PLATFORM', 'No portable verifier for ' + portable + '. Set LEGATUS_VERIFIER_NODE.');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  await folder(cache);
  let exists = false;
  try {
    await folder(dest);
    exists = true;
    await inspect(dest, hash, { portable });
  } catch (error) {
    if (!absent(error)) throw error;
    if (!exists && error.code !== 'ENOENT') throw error;
    const tmp = await mkdtemp(path.join(cache, '.npm-'));
    await withCleanup(async () => {
      for (const name of ['package.json', 'package-lock.json'])
        await copyFile(path.join(from, name), path.join(tmp, name));
      await ci(tmp, { node, optional: Boolean(portable) });
      try { await inspect(tmp, hash, { portable, ready: false }); }
      catch (e) {
        if (absent(e)) throw miss('npm did not install the complete verifier ' + (portable || 'libraries') + ': ' + e.message);
        throw e;
      }
      const previous = exists ? path.join(await mkdtemp(path.join(cache, '.incomplete-')), 'previous') : null;
      if (previous) await move(dest, previous);
      let published = false;
      try {
        await move(tmp, dest);
        published = true;
        await probe();
        await writeFile(path.join(dest, '.ready'), hash, { flag: 'wx', mode: 0o600 });
      } catch (e) {
        try {
          if (published) await move(dest, tmp);
          if (previous) await move(previous, dest);
        } catch (restore) {
          throw fault('VERIFIER_RESTORE_FAILED', e.message + '. Restore failed: ' + restore.message,
            { path: previous || dest, cause: e });
        }
        throw e;
      }
    }, () => rm(tmp, { recursive: true, force: true, maxRetries: 4 }), 'remove-verifier-staging');
    return dest;
  }
  await probe();
  return dest;

  async function probe() {
    await at('probe-verifier-' + (portable || 'libraries'), async () => {
      if (portable) {
        const exe = path.join(dest, 'node_modules', portable, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
        const version = JSON.parse(await small(path.join(dest, 'package.json'))).optionalDependencies[portable];
        check((await run(exe, ['-p', 'process.versions.node'], { cwd: dest, timeout: 30000 })).trim() === version,
          'Portable Node did not report its pinned version');
      } else {
        check(await run(node, ['-e', loadProbe], { cwd: dest, timeout: 30000 }) === 'ready', 'Verifier load probe failed');
      }
    });
  }
}
