import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  api,
  atomic,
  compare,
  context,
  day,
  json,
  lock,
  marker,
  modes,
  readRelease,
  request,
  settings,
  source,
  validVersion
} from './core.mjs';
import { product } from './product.mjs';
import { realpath } from 'node:fs/promises';
import { at, diagnostic } from './diagnostics.mjs';
import { dependencies } from './inventory.mjs';
const productTTL = day,
  dependencyTTL = 7 * day;
const cacheFile = (c) => path.join(c.stateDir, 'cache.json');
export const passiveDisabled = () =>
  process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual' ||
  !!process.env.CI ||
  !!process.env.NODE_TEST_CONTEXT;
function due(row, ttl, now) {
  return (
    !row ||
    (!(row.retryAt > now) && (!row.at || now - row.at >= ttl || row.at > now + 300000 || Boolean(row.error)))
  );
}
export function needsRefresh(cache, now = Date.now()) {
  return due(cache.release, productTTL, now) || due(cache.dependencies, dependencyTTL, now);
}
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
export async function cacheOf(ctx) {
  try {
    const cache = await json(cacheFile(ctx), {});
    if (isRecord(cache)) {
      const invalid = [];
      const release = cache.release;
      if (Object.hasOwn(cache, 'release') &&
          (!isRecord(release) || (Object.hasOwn(release, 'value') && !validVersion(release.value?.version)))) {
        delete cache.release;
        invalid.push('release');
      }
      const dependencies = cache.dependencies;
      if (Object.hasOwn(cache, 'dependencies') &&
          (!isRecord(dependencies) ||
           (Object.hasOwn(dependencies, 'value') &&
            (!Array.isArray(dependencies.value) || !dependencies.value.every(isRecord))) ||
           (Object.hasOwn(dependencies, 'sources') && !isRecord(dependencies.sources)))) {
        delete cache.dependencies;
        invalid.push('dependencies');
      }
      if (invalid.length)
        cache.cacheDiagnostic = 'Invalid cache observations (' + invalid.join(', ') + '). Run update check --fresh to rebuild.';
      return cache;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { cacheDiagnostic: 'Unreadable update observations. Run update check --fresh to rebuild the cache.' };
}
export async function refresh(
  ctx,
  { scope = 'all', force = false, fetchRelease = request, inventory = dependencies, now = Date.now() } = {}
) {
  const cache = await cacheOf(ctx);
  async function check(key, ttl, read) {
    const old = cache[key] ?? {};
    if (!force && !due(old, ttl, now)) return;
    if (old.retryAt > now && old.rateLimited) return;
    try {
      const fields = await read(old);
      cache[key] = { ...fields, at: now, checked: now };
    } catch (e) {
      const rateLimited = [403, 429].includes(e.status);
      const retry = Number.isFinite(e.retryAt) ? Math.min(e.retryAt, now + 7 * day) : 0;
      cache[key] = {
        ...old,
        checked: now,
        error: e.message,
        rateLimited,
        retryAt: Math.max(now + (rateLimited ? 3600000 : 900000), retry)
      };
    }
  }
  if (scope !== 'dependencies')
    await check('release', productTTL, async (old) => {
      const url = api('releases/latest'),
        etag = typeof old.etag === 'string' && validVersion(old.value?.version) ? old.etag : undefined;
      let r = await fetchRelease(url, { etag });
      if (r.status === 304) {
        if (etag) return { value: old.value, etag };
        r = await fetchRelease(url, {});
      }
      if (r.status !== 200) throw Error('Missing complete release metadata');
      return { value: readRelease(JSON.parse(r.bytes)), etag: r.etag ?? null };
    });
  if (scope !== 'product')
    await check('dependencies', dependencyTTL, async (old) => {
      const sources = {};
      const rows = await inventory(ctx, {now, force, prior: old.sources ?? {}, sources});
      for (const row of rows) {
        if (row.latest) {
          row.upstreamObservedAt ??= now;
          continue;
        }
        const prior = old.value?.find(
          (r) => r.name === row.name && r.source === row.source && r.installed === row.installed
        );
        const knownVersion = value => validVersion(value) || /^\d{1,8}(?:\.\d{1,8}){1,3}(?:(?:a|b|rc|\.post|\.dev)\d+)?$/.test(value ?? '');
        if (row.diagnostic && knownVersion(prior?.latest)) {
          row.lastKnownLatest = prior.latest;
          row.lastKnownAt = prior.upstreamObservedAt ?? old.at;
        } else if (row.diagnostic && knownVersion(prior?.lastKnownLatest)) {
          row.lastKnownLatest = prior.lastKnownLatest;
          row.lastKnownAt = prior.lastKnownAt;
        }
      }
      const failed = rows.filter(row => row.diagnostic && !row.latest);
      return { value: rows, sources, ...(failed.length ? {
        error: 'Incomplete dependency observations: ' + failed.map(row => row.name).join(', '),
        retryAt: now + 3600000
      } : {}) };
    });
  if ([cache.release, cache.dependencies].some(row => row?.at === now))
    delete cache.cacheDiagnostic;
  await atomic(cacheFile(ctx), cache);
  return cache;
}
export async function status(ctx, cache, loadedVersion = ctx.local) {
  const cfg = await settings(ctx);
  cache ??= await cacheOf(ctx);
  const release = cache.release?.value,
    latest = release?.version;
  const order = validVersion(latest) ? compare(latest, ctx.local) : null;
  const current = ctx.managed ? await marker(ctx.managed) : null;
  const specified = cfg.pin ?? null;
  let identity = 'version-only';
  if (current && order === 0 && release.manifestSha256) {
    const receipt = await json(path.join(ctx.stateDir, 'receipts', ctx.local + '.json'));
    identity =
      receipt.manifestSha256 === release.manifestSha256 && receipt.releaseId === release.id
        ? 'matching-receipt'
        : 'identity-conflict';
  }
  const held = await json(path.join(ctx.stateDir, 'update.lock'), null).catch(() => ({
    owner: 'unknown',
    detail: 'Lock metadata is incomplete or unreadable.'
  }));
  return {
    product: product.name,
    installed: ctx.local,
    ownership: ctx.ownership,
    clientObservation: {
      pid: process.pid,
      version: loadedVersion,
      root: ctx.root,
      selection: current
        ? loadedVersion === current.active
          ? 'using-selected-version'
          : 'using-other-version'
        : 'outside-managed-installation'
    },
    mode: cfg.mode,
    configuredMode: cfg.mode,
    effectiveMode: process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual' ? 'manual' : cfg.mode,
    passiveChecksEnabled: cfg.mode !== 'manual' && !passiveDisabled(),
    passiveCheckReason: process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual' ? 'environment-manual'
      : cfg.mode === 'manual' ? 'configured-manual' : process.env.CI ? 'ci' : process.env.NODE_TEST_CONTEXT ? 'node-test' : 'enabled',
    pin: specified,
    active: current?.active ?? null,
    previous: current?.previous ?? null,
    rollbackHold: !!current?.rollbackHold,
    identity,
    maintenanceLock: held?.pid === process.pid ? null : held,
    lastInstallation: current
      ? await json(path.join(ctx.stateDir, 'last-installation.json'), null).catch((e) => ({
          state: 'unreadable',
          diagnostic: diagnostic(e)
        }))
      : null,
    available:
      identity === 'identity-conflict'
        ? identity
        : order === null
          ? 'unknown'
          : order > 0
            ? 'newer'
            : order < 0
              ? 'local-ahead'
              : 'current',
    latest: latest ?? null,
    url: release?.url ?? null,
    checkedAt: cache.release?.checked ?? null,
    lastSuccess: cache.release?.at ?? null,
    releaseError: cache.release?.error ?? null,
    retryAt: cache.release?.retryAt ?? null,
    dependencies: cache.dependencies?.value ?? null,
    dependenciesCheckedAt: cache.dependencies?.checked ?? null,
    dependenciesError: cache.dependencies?.error ?? null,
    dependenciesRetryAt: cache.dependencies?.retryAt ?? null,
    dependenciesSources: Object.entries(cache.dependencies?.sources ?? {})
      .filter(([, row]) => row?.value?.diagnostic && row.until)
      .map(([source, row]) => ({ source, retryAt: row.until, rateLimited: row.value.rateLimited === true })),
    cacheDiagnostic: cache.cacheDiagnostic ?? null,
    lastWorkerError: await json(path.join(ctx.stateDir, 'last-worker-error.json'), null),
    guidance: ctx.managed
      ? 'Use update verify for a fresh test of both entry points. Compare clientObservation from the actual host after reconnecting.'
      : ctx.ownership === 'git'
        ? 'This checkout follows its Git remote, branch and local changes. Use update install --to for a separate managed installation.'
        : 'Update this copy through its original installer, or use update install --to for an independent managed installation.'
  };
}
export function announcement(s) {
  const changed = (s.dependencies ?? [])
    .filter((r) => r.newer || r.host?.newer)
    .map((r) => r.name + ' ' + (r.newer ? r.latest : r.host.latest))
    .sort();
  const notes = [];
  if (s.cacheDiagnostic) notes.push(s.cacheDiagnostic);
  if (s.lastInstallation?.state === 'switch-pending' || s.lastInstallation?.state === 'preparing') {
    if (!s.maintenanceLock)
      notes.push('Installation has no final receipt. Use update verify for fresh evidence.');
  } else if (s.lastInstallation?.state === 'failed') {
    notes.push('The last installation attempt failed. Use update status for the phase and recovery outcome.');
  }
  if (s.active && s.active !== s.installed)
    notes.push(
      'This process uses ' + s.installed + '. The launcher selects ' + s.active + ' for new clients.'
    );
  const current = s.active ?? s.installed;
  if (
    s.available !== 'identity-conflict' &&
    validVersion(s.latest) &&
    validVersion(current) &&
    compare(s.latest, current) > 0
  )
    notes.push(product.name + ' ' + s.latest + ' is available (installed ' + current + ').');
  if (s.available === 'identity-conflict')
    notes.push('The published release identity differs at the same version. Review the installation.');
  if (changed.length) notes.push('Newer dependency versions: ' + changed.join(', ') + '.');
  if (!notes.length) return null;
  return notes.join(' ') + ' Use update plan for the installation route.';
}
const commands = {
  status: [],
  verify: ['to', 'expect'],
  check: ['only', 'fresh'],
  plan: ['fresh'],
  configure: ['mode', 'pin', 'unpin', 'inventory'],
  install: ['to', 'version'],
  apply: ['version'],
  rollback: [],
  tick: [],
  schedule: [],
  help: []
};
export function parse(argv) {
  const [cmd = 'help', ...rest] = argv;
  if (!Object.hasOwn(commands, cmd)) throw Error('Unknown update operation. Use update help.');
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].startsWith('--') ? rest[i].slice(2) : '';
    if (name === 'json') continue;
    if (!commands[cmd].includes(name) || Object.hasOwn(opts, name))
      throw Error('Unknown or repeated option: ' + rest[i]);
    if (['fresh', 'unpin'].includes(name)) opts[name] = true;
    else {
      const v = rest[++i];
      if (!v || v.startsWith('--')) throw Error('Missing --' + name + ' value');
      opts[name] = v;
    }
  }
  if (opts.only && !['all', 'product', 'dependencies'].includes(opts.only))
    throw Error('Choose --only product, dependencies or all');
  if (opts.mode && !modes.includes(opts.mode)) throw Error('Choose --mode notify, manual or auto');
  if (
    (opts.pin && !validVersion(opts.pin)) ||
    (opts.version && !validVersion(opts.version)) ||
    (opts.expect && !validVersion(opts.expect)) ||
    (opts.unpin && opts.pin)
  )
    throw Error('Invalid or conflicting stable version');
  return { cmd, opts };
}
export async function execute(argv, root = source, managed = null) {
  const { cmd, opts } = parse(argv);
  if (cmd === 'help')
    return {
      default: 'notify',
      commands,
      notes:
        'status is cached. verify [--to ABSOLUTE_MANAGED_HOME] [--expect X.Y.Z] starts a fresh local CLI and MCP without network. check/plan refresh public metadata. install --to uses a new directory. apply and rollback require a managed installation.'
    };
  if (cmd === 'install') return (await import('./managed.mjs')).bootstrap(opts.to, opts.version);
  if (cmd === 'verify' && (opts.to || managed)) {
    const home = opts.to ?? managed;
    if (!path.isAbsolute(home)) throw Error('Use an absolute managed installation directory');
    return (await import('./managed.mjs')).verifySelection(
      await at('locate-managed-installation', () => realpath(home)),
      opts.expect
    );
  }
  const ctx = await context(root, managed);
  if (cmd === 'verify') {
    if (ctx.managed) return (await import('./managed.mjs')).verifySelection(ctx.managed, opts.expect);
    const health = await (await import('./process.mjs')).probeEntries(ctx.root, opts.expect ?? ctx.local);
    return {
      ...health,
      state: health.ok ? 'verified' : 'entry-verification-failed',
      root: ctx.root,
      scope: 'Fresh processes in this source copy. Use --to to verify a managed installation.'
    };
  }
  if (cmd === 'status') return status(ctx);
  if (cmd === 'schedule') return (await import('./schedule.mjs')).schedule(ctx);
  return lock(ctx.stateDir, async () => {
    const cfg = await settings(ctx),
      state = ctx.managed ? await marker(ctx.managed) : null;
    if (cmd === 'configure') {
      if (!Object.keys(opts).length) throw Error('Specify a mode or pin to change');
      if (opts.mode === 'auto' && !ctx.managed)
        throw Error('Automatic installation is available in a managed directory only');
      if (opts.inventory && opts.inventory !== 'none' && !path.isAbsolute(opts.inventory))
        throw Error('Use an absolute host inventory path, or none');
      const next = { ...cfg, mode: opts.mode ?? cfg.mode, pin: opts.unpin ? null : (opts.pin ?? cfg.pin) };
      if (opts.inventory) next.inventory = opts.inventory === 'none' ? null : opts.inventory;
      const file = path.join(ctx.stateDir, 'settings.json');
      const changed = Object.keys(next).some((key) => next[key] !== cfg[key]);
      if (changed) await at('write-update-policy', () => atomic(file, next));
      if (opts.unpin && state?.rollbackHold) {
        try {
          await at('release-rollback-hold', () =>
            atomic(path.join(ctx.managed, 'managed.json'), { ...state, rollbackHold: false })
          );
        } catch (e) {
          if (changed) {
            try {
              await atomic(file, cfg);
              e.recovery = { state: 'previous-policy-restored' };
            } catch (other) {
              e.recovery = { state: 'policy-recovery-failed', diagnostic: diagnostic(other) };
            }
          }
          throw e;
        }
      }
      return next;
    }
    if (['apply', 'rollback'].includes(cmd) && (!state || state.active !== ctx.local))
      throw Error('Use the active managed installation. This copy is owned by another installer.');
    if (cmd === 'rollback') return (await import('./managed.mjs')).rollback(ctx.managed);
    if (
      cmd === 'tick' &&
      (cfg.mode === 'manual' || process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual')
    )
      return { state: 'manual' };
    const cache = await refresh(ctx, {
      scope: cmd === 'apply' ? 'product' : (opts.only ?? 'all'),
      force: !!opts.fresh || cmd === 'apply'
    });
    const s = await status(ctx, cache);
    if (cmd === 'check') return s;
    if (cmd === 'plan') {
      const { autoEligible } = await import('./managed.mjs');
      const target = cfg.pin ?? s.latest;
      const forward =
        validVersion(target) &&
        validVersion(s.latest) &&
        compare(target, ctx.local) > 0 &&
        compare(target, s.latest) <= 0;
      const action = !state
        ? 'use-installation-owner'
        : s.available === 'identity-conflict'
          ? 'inspect-release-identity'
          : s.releaseError
            ? 'await-fresh-metadata'
            : state.rollbackHold
              ? 'held-after-rollback'
              : forward
                ? 'verified-side-by-side-install'
                : cfg.pin
                  ? 'held-by-pin'
                  : 'no-forward-update';
      return {
        ...s,
        action,
        target,
        automaticSeries: forward && autoEligible(ctx.local, target),
        verification:
          'signed release, exact inventory, candidate checks and fresh CLI/MCP verification through the selected launcher'
      };
    }
    if (
      cmd === 'tick' &&
      (cfg.mode !== 'auto' ||
        s.available !== 'newer' ||
        !state ||
        state.active !== ctx.local ||
        state.rollbackHold)
    )
      return s;
    if (s.available === 'identity-conflict')
      throw Error('Release identity differs at the same version; inspect the installation');
    if (s.releaseError || !s.latest) throw Error(s.releaseError ?? 'No fresh release metadata');
    const chosen = opts.version ?? cfg.pin ?? s.latest;
    if (cfg.pin && chosen !== cfg.pin) throw Error('Selected version conflicts with the configured pin');
    if (compare(chosen, s.latest) > 0)
      throw Error('Requested version is newer than the latest stable release');
    if (cmd === 'tick' && compare(chosen, ctx.local) <= 0) return s;
    return (await import('./managed.mjs')).activate(ctx.managed, chosen, { auto: cmd === 'tick' });
  });
}
export async function cli(argv, root, managed) {
  try {
    const result = await execute(argv, root, managed);
    console.log(JSON.stringify(result, null, 2));
    const { cmd, opts } = parse(argv);
    if (cmd === 'verify' && !result.ok) process.exitCode = 1;
    if (
      (cmd === 'check' || cmd === 'plan') &&
      ((opts.only !== 'dependencies' && result.releaseError) ||
        (opts.only !== 'product' && result.dependenciesError))
    )
      process.exitCode = 1;
    if (['incompatible-contract', 'review-required'].includes(result.state) && cmd !== 'tick')
      process.exitCode = 1;
  } catch (e) {
    console.error(JSON.stringify({ ok: false, ...diagnostic(e) }));
    process.exitCode = 1;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Background checks get the exact originating install, including legacy ZIPs.
  if (process.argv[2] === '--background') {
    try {
      await execute(['tick'], process.argv[3], process.argv[4] || null);
    } catch (e) {
      if (e.code !== 'UPDATE_LOCKED') {
        // Keep operational failures visible for the next client. Activation is transactional.
        const ctx = await context(process.argv[3], process.argv[4] || null);
        await atomic(path.join(ctx.stateDir, 'last-worker-error.json'), { at: Date.now(), ...diagnostic(e) });
      }
    }
  } else await cli(process.argv.slice(2));
}
