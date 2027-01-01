import path from 'node:path';
import { mkdir, lstat, readFile, realpath, mkdtemp, rm, rename, rmdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import {
  compare,
  validVersion,
  digest,
  json,
  atomic,
  atomicBytes,
  marker,
  lock,
  api,
  readRelease,
  remoteJson
} from './core.mjs';
import { product } from './product.mjs';
import { npmHostSource } from './runtime.mjs';
import { codeDir, identitySource, inspectUpdateVolume, probeEntries, qualify, run, verifier } from './process.mjs';
import { at, diagnostic, fault, withCleanup } from './diagnostics.mjs';
export const contract = { schema: 1, state: 1, permissions: 1, rollback: true, minimumNode: product.minimum };
function sameContract(c) {
  return (
    c?.schema === 1 &&
    c.state === 1 &&
    c.permissions === 1 &&
    c.rollback === true &&
    validVersion(c.minimumNode) &&
    compare(process.versions.node, c.minimumNode) >= 0
  );
}
async function directory(dir) {
  if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir)
    throw Error('Use an ordinary managed directory: ' + dir);
}
async function tracked(dir, version, receipt) {
  await directory(dir);
  const manifest = path.join(dir, 'RELEASE-BUILD.json');
  const stat = await lstat(manifest);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error('Invalid release inventory file');
  const bytes = await readFile(manifest);
  if (!receipt || receipt.version !== version || digest(bytes) !== receipt.manifestSha256)
    throw Error('Stored release inventory changed: ' + version);
  const record = JSON.parse(bytes);
  if (record.repository !== product.repo || record.version !== version || record.commit !== receipt.commit)
    throw Error('Unexpected installed release identity');
  if (!record.files || typeof record.files !== 'object' || Array.isArray(record.files) || !Object.keys(record.files).length)
    throw Error('Missing release file inventory');
  for (const [name, sha] of Object.entries(record.files)) {
    if (!/^[a-f0-9]{64}$/.test(sha) || name.split('/').some(part => !part || part === '.' || part === '..' ||
        /[\\:\0]/.test(part) || part.toLowerCase() === '.git')) throw Error('Invalid release inventory entry');
    const file = path.join(dir, ...name.split('/'));
    const st = await lstat(file);
    if (
      !st.isFile() ||
      st.size > 32 * 1024 * 1024 ||
      (await realpath(file)) !== file ||
      digest(await readFile(file)) !== sha
    )
      throw Error('Local change in managed release ' + version + ': ' + name);
  }
  if (receipt.guideSha256) {
    const pack = path.join(dir, product.name + '-v' + version + '.guides.zip');
    const stat = await lstat(pack);
    if (
      !stat.isFile() ||
      stat.size > 64 * 1024 * 1024 ||
      digest(await readFile(pack)) !== receipt.guideSha256
    )
      throw Error('Local change in managed guide pack ' + version);
  }
  return record;
}
// Preserve the explicitly selected native binaries when the managed browser runtime moves.
async function carryMediaConfig(previous, candidate, qualified) {
  const relative = path.join(product.runtime, 'media-tools.local.json');
  const before = await json(path.join(previous, relative), null);
  if (before === null) return;
  if (
    !before ||
    typeof before !== 'object' ||
    Array.isArray(before) ||
    typeof before.platform !== 'string' ||
    ['ffmpeg', 'ffprobe'].some(
      (k) => before[k] !== undefined && (typeof before[k] !== 'string' || !path.isAbsolute(before[k]))
    )
  )
    throw Error('Review the external media configuration before switching.');
  const file = path.join(candidate, relative),
    after = await json(file, null);
  if (after !== null) {
    if (['platform', 'ffmpeg', 'ffprobe'].some((k) => before[k] !== after[k]))
      throw Error(
        'The two release media selections differ. Reconcile media-tools.local.json before switching.'
      );
    return;
  }
  if (qualified)
    throw Error(
      'The retained release uses different media settings. Reconcile media-tools.local.json before switching.'
    );
  await atomic(file, before);
}
const receiptFile = (home, v) => path.join(home, 'maintenance', 'receipts', v + '.json');
async function installed(home, v) {
  return tracked(path.join(home, 'releases', v), v, await json(receiptFile(home, v)));
}
export function autoEligible(from, to) {
  if (compare(to, from) <= 0) return false;
  const [a, b] = from.split('.'),
    [c, d] = to.split('.');
  return a === c && (a !== '0' || b === d);
}
const journalFile = (home) => path.join(home, 'maintenance', 'last-installation.json');
const sameSelection = (a, b) =>
  a.active === b.active &&
  a.previous === b.previous &&
  a.selectionId === b.selectionId &&
  a.rollbackHold === b.rollbackHold;
async function selected(home) {
  try {
    return { known: true, active: (await marker(home)).active };
  } catch (e) {
    return { known: false, diagnostic: diagnostic(e) };
  }
}
// The CLI checks the selected installation before exercising its entry
// points. Activation has its own inventory checks and rollback protocol.
export async function verifyManaged(home, expected) {
  const before = await marker(home);
  if (!before.active) return { ok: false, state: 'no-active-release', selected: null, expected: expected ?? null };
  let files;
  try {
    const record = await installed(home, before.active);
    files = { state: 'match', checked: Object.keys(record.files).length, basis: 'managed-receipt' };
  } catch (error) {
    return { ok: false, selected: before.active, state: 'inventory-unverified',
      files: { state: 'unverified', reason: error.message }, entries: 'not-started' };
  }
  if (!sameSelection(before, await marker(home))) return { ok: false, state: 'selection-changed', files };
  const health = await verifySelection(home, expected);
  if (health.ok && !sameSelection(before, await marker(home))) return { ...health, ok: false, state: 'selection-changed', files };
  return { ...health, files };
}

export async function verifyArchive(root, version) {
  const file = path.join(root, 'RELEASE-BUILD.json');
  try {
    const st = await lstat(file);
    if (!st.isFile() || st.size > 4 * 1024 * 1024) throw Error('Invalid release inventory file');
  } catch (e) {
    if (e.code === 'ENOENT') return { state: 'not-present', basis: 'source-copy' };
    return { state: 'unverified', reason: e.message };
  }
  try {
    const bytes = await readFile(file);
    const rec = JSON.parse(bytes);
    if (rec.schema !== 1 || rec.tag !== 'v' + version || !/^[a-f0-9]{40}$/.test(rec.commit))
      throw Error('Invalid release identity');
    await tracked(root, version, { version, commit: rec.commit, manifestSha256: digest(bytes) });
    return { state: 'match', checked: Object.keys(rec.files).length, basis: 'local-manifest-only' };
  } catch (e) { return { state: 'unverified', reason: e.message }; }
}

export async function verifySelection(home, expected, probe = probeEntries) {
  const before = await at('read-selection', () => marker(home));
  if (!before.active)
    return { ok: false, state: 'no-active-release', selected: null, expected: expected ?? null };
  const health = await probe(home, expected ?? before.active, { launcher: true });
  let after;
  try {
    after = await at('recheck-selection', () => marker(home));
  } catch (e) {
    return {
      ...health,
      ok: false,
      state: 'selection-unreadable',
      selected: null,
      selectedAtStart: before.active,
      selectionError: diagnostic(e),
      checkedAt: new Date().toISOString()
    };
  }
  const consistent = sameSelection(before, after);
  const ok = health.ok && consistent && (!expected || after.active === expected);
  return {
    ...health,
    ok,
    state: !consistent ? 'selection-changed' : ok ? 'verified' : 'entry-verification-failed',
    selected: after.active,
    selectedAtStart: before.active,
    checkedAt: new Date().toISOString(),
    scope:
      'Fresh CLI and MCP processes through this installation. Other hosts and already running clients are observed separately.'
  };
}
// Persist the pending switch before changing the selector. A crash can leave a
// pending receipt, never a receipt asserting the new entry points succeeded.
async function recordAttempt(home, operation, version, action) {
  const journal = { id: randomUUID(), operation, requested: version, startedAt: new Date().toISOString() };
  const save = (state, fields = {}) =>
    atomic(journalFile(home), { ...journal, state, ...fields, at: new Date().toISOString() });
  let started = false,
    result;
  try {
    await at('record-installation-attempt', () => save('preparing'));
    started = true;
    result = await action(save, journal.id);
  } catch (e) {
    e.selection = await selected(home);
    if (started) {
      try {
        await save('failed', { failure: diagnostic(e) });
      } catch (recordError) {
        e.recordError = diagnostic(recordError);
      }
    }
    throw e;
  }
  try {
    await save(result.state, {
      version: result.version,
      ...(result.direction?{from:result.from,to:result.to,direction:result.direction,rollbackHold:result.rollbackHold,selectionId:result.selectionId}:{}),
      health: result.health,
      selection: await selected(home)
    });
  } catch (e) {
    result.recordWarning = diagnostic(e);
  }
  return result;
}
async function switchVerified(home, prior, next, save, probe) {
  const file = path.join(home, 'managed.json');
  await at('record-pending-switch', () => save('switch-pending', { from: prior.active, to: next.active }));
  if (!sameSelection(await marker(home), prior))
    throw fault('SELECTION_CHANGED', 'The selection changed before publication.');
  await at('select-release', () => atomic(file, next));
  try {
    const health = await verifySelection(home, next.active, probe);
    if (!health.ok)
      throw fault('ACTIVE_ENTRY_FAILED', 'Fresh CLI or MCP verification failed after the switch.', {
        health
      });
    return health;
  } catch (e) {
    e.phase ??= 'verify-selected-entry-points';
    try {
      if (!sameSelection(await marker(home), next)) {
        e.recovery = {
          state: 'selection-changed',
          guidance: 'Inspect the current selection before recovery.'
        };
      } else {
        await at('restore-selection', () => atomic(file, prior));
        if (prior.active) {
          const health = await verifySelection(home, prior.active, probe);
          e.recovery = { state: health.ok ? 'previous-verified' : 'previous-selected-unverified', health };
        } else e.recovery = { state: 'initial-selection-cleared' };
      }
    } catch (restoreError) {
      e.recovery = { state: 'recovery-unverified', diagnostic: diagnostic(restoreError) };
    }
    throw e;
  }
}
export async function activate(
  home,
  version,
  { auto = false, initial = false, stage = stageSigned, smoke = qualify, probe = probeEntries } = {}
) {
  return recordAttempt(home, initial ? 'install' : 'apply', version, async (save, id) => {
    const prior = await at('read-selection', () => marker(home)),
      base = path.join(home, 'releases');
    await directory(base);
    if (!validVersion(version)) throw Error('Invalid candidate version');
    if (prior.active) {
      await at('check-current-inventory', () => installed(home, prior.active));
      const order = compare(version, prior.active);
      if (!order) {
        const health = await verifySelection(home, version, probe);
        if (!health.ok)
          throw fault('ACTIVE_ENTRY_FAILED', 'The selected release failed verification.', { health });
        return { state: 'current', version, health };
      }
      if (order < 0) throw Error('Use rollback to restore a previously verified release.');
      if (auto && (!autoEligible(prior.active, version) || prior.rollbackHold))
        return { state: 'review-required', version };
    } else if (!initial) throw Error('Finish the initial managed install first');
    await at('preflight-release-volume', () => inspectUpdateVolume(base, 'update-stage'));
    const target = path.join(base, version),
      receipt = receiptFile(home, version);
    let prepared = false;
    try {
      await lstat(target);
      prepared = true;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (prepared) await at('check-prepared-inventory', () => installed(home, version));
    else {
      const staging = await at('create-staging-directory', () => mkdtemp(path.join(base, '.candidate-')));
      await withCleanup(
        async () => {
          const identity = await at('stage-release', () =>
            stage(version, staging, path.join(home, 'maintenance'))
          );
          if (identity.version !== version) throw Error('Staging did not return the selected version');
          await at('check-staged-inventory', () => tracked(staging, version, identity));
          await at('record-release-inventory', () => atomic(receipt, identity));
          await at('publish-release-directory', () => rename(staging, target));
        },
        () => rm(staging, { recursive: true, force: true }),
        'remove-release-staging'
      );
    }
    const format = await json(path.join(target, product.updater, 'contract.json'), null);
    const legacy = version === (product.name === 'Legatus' ? '0.1.8' : '0.5.23');
    if (!(sameContract(format) || (!auto && !format && legacy)))
      return { state: 'incompatible-contract', active: prior.active, candidate: version };
    if (
      product.name === 'DevAiAye' &&
      (await json(path.join(target, product.meta))).sessionOriginsVersion !== 1
    )
      throw Error('Unsupported browser session origin format');
    const qualifiedFile = path.join(home, 'maintenance', 'qualified', version + '.json');
    const wasQualified = await json(qualifiedFile, null);
    if (
      wasQualified !== null &&
      (wasQualified.version !== version || wasQualified.commit !== (await json(receipt)).commit)
    )
      throw fault(
        'QUALIFICATION_RECEIPT_MISMATCH',
        'The retained qualification does not match the candidate inventory.',
        { phase: 'read-qualified-release', path: qualifiedFile }
      );
    if (prior.active && product.name === 'DevAiAye')
      await at('carry-media-configuration', () =>
        carryMediaConfig(path.join(base, prior.active), target, wasQualified)
      );
    await at('qualify-candidate', () => smoke(target, version, {
      install: !wasQualified, maintenance: path.join(home, 'maintenance'), prepareVerifier: true
    }));
    const checked = await at('recheck-candidate-inventory', () => installed(home, version));
    if (!wasQualified)
      await at('record-qualified-release', () => atomic(qualifiedFile, { version, commit: checked.commit }));
    const health = await switchVerified(
      home,
      prior,
      {
        ...prior,
        active: version,
        previous: prior.active,
        rollbackHold: false,
        selectionId: id
      },
      save,
      probe
    );
    return {
      state: 'activated',
      version,
      previous: prior.active,
      launcher: path.join(home, 'launch.mjs'),
      health
    };
  });
}
async function stageSigned(version, dir, state) {
  const { node, libs } = await verifier(state);
  return JSON.parse(
    await run(node, [path.join(codeDir, 'stage.mjs'), version, dir, libs, path.join(state, 'trust')], {
      timeout: 240000
    })
  );
}
export async function rollback(home, { smoke = qualify, probe = probeEntries, expect, selection } = {}) {
  const stored = await at('read-selection', () => marker(home));
  // Check under the caller's installation lock, before even changing the journal.
  if ((expect!==undefined && expect!==stored.active) ||
      (selection!==undefined && selection!==stored.selectionId))
    throw fault('SELECTION_CHANGED','The selected installation has changed. Check update status before retrying rollback.');
  if(stored.previous && (!stored.active || stored.previous===stored.active))
    throw Error('A rollback needs two distinct qualified releases.');
  return recordAttempt(home, 'rollback', stored.previous, async (save, id) => {
    if (!stored.previous) throw Error('No qualified previous release is recorded');
    const target = path.join(home, 'releases', stored.previous);
    await at('check-retained-inventory', () => installed(home, stored.previous));
    await at('qualify-retained-release', () => smoke(target, stored.previous, {
      maintenance: path.join(home, 'maintenance')
    }));
    const health = await switchVerified(
      home,
      stored,
      {
        ...stored,
        active: stored.previous,
        previous: stored.active,
        rollbackHold: true,
        selectionId: id
      },
      save,
      probe
    );
    return {
      state: 'rolled-back',
      from:stored.active, to:stored.previous,
      direction:compare(stored.previous,stored.active)<0?'downgrade':'upgrade',
      selectionId:id, rollbackHold:true,
      version: stored.previous,
      previous: stored.active,
      autoPaused: true,
      health
    };
  });
}
export const bootstrapFiles = Object.freeze([
  'cli.mjs',
  'core.mjs',
  'diagnostics.mjs',
  'inventory.mjs',
  'portable.mjs', 'media-paths.mjs',
  'audio-decoder.mjs',
  'runtime.mjs',
  ...(product.name === 'DevAiAye' ? ['native-inventory.mjs'] : []),
  'managed.mjs',
  'process.mjs',
  'verifier-cache.mjs',
  'verifier-files.json',
  'product.mjs',
  'schedule.mjs',
  'stage.mjs',
  'verify.mjs',
  'launch.mjs',
  'notice.mjs',
  'decisions.mjs',
  'github-root.json',
  'package.json',
  'package-lock.json',
  'portable-node/package.json',
  'portable-node/package-lock.json',
  'contract.json'
]);
export async function bootstrap(to, requested) {
  if (!to || !path.isAbsolute(to)) throw Error('Use install --to with an absolute, new user-owned directory');
  const parent = await at('locate-installation-parent', () => realpath(path.dirname(to))),
    home = path.join(parent, path.basename(to));
  await at('preflight-install-volume', () => inspectUpdateVolume(parent, 'update-install'));
  let created = false;
  try {
    await mkdir(home, { mode: 0o700 });
    created = true;
  } catch (e) {
    if (e.code !== 'EEXIST') {
      e.phase = 'create-installation-directory';
      throw e;
    }
  }
  await directory(home);
  if (created) {
    try {
      await at('claim-installation-directory', () =>
        atomic(path.join(home, 'managed.json'), {
          schema: 1,
          repository: product.repo,
          active: null,
          previous: null,
          rollbackHold: false
        })
      );
    } catch (e) {
      try {
        await rmdir(home);
      } catch (other) {
        (e.cleanup ??= []).push(diagnostic(other));
      }
      throw e;
    }
  }
  const state = await at('open-owned-installation', () => marker(home));
  if (state.active) throw Error('Installation already active. Use its launch.mjs update command.');
  return lock(path.join(home, 'maintenance'), async () => {
    if ((await marker(home)).active) throw Error('Another installer completed first');
    const prepared = await recordAttempt(home, 'bootstrap', requested ?? null, async () => {
      const chosen = requested ?? readRelease(await remoteJson(api('releases/latest'))).version;
      if (!validVersion(chosen)) throw Error('Invalid install version');
      const folder = path.join(home, 'bootstrap');
      await at('install-stable-launcher', async () => {
        await mkdir(path.join(folder, 'portable-node'), { recursive: true, mode: 0o700 });
        await atomicBytes(path.join(folder, 'file-identity.mjs'), await readFile(identitySource));
        await atomicBytes(path.join(folder, 'npm-host.mjs'), await readFile(npmHostSource));
        for (const name of bootstrapFiles) {
          await atomicBytes(path.join(folder, name), await readFile(path.join(codeDir, name)));
        }
        await atomicBytes(path.join(home, 'launch.mjs'), await readFile(path.join(codeDir, 'launch.mjs')));
        await atomicBytes(
          path.join(home, 'SKILL.md'),
          '---\nname: ' +
            product.name.toLowerCase() +
            '\ndescription: ' +
            product.name +
            ' managed installation. Resolve the active skill and entry points before use.\n---\n\nRun node with the absolute path to launch.mjs next to this file and the argument locate. Read the SKILL.md at the returned skill path for the active version. Use the same launcher with cli or mcp for operations.\n'
        );
        await mkdir(path.join(home, 'releases'), { recursive: true, mode: 0o700 });
      });
      return { state: 'bootstrap-ready', version: chosen };
    });
    return activate(home, prepared.version, { initial: true });
  });
}
