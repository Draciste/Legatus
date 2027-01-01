import { reconcileMedia } from './portable.mjs';
import { choices, choose, notificationStatus, productOffer, validateChoice } from './decisions.mjs';
import path from 'node:path';

import { fileURLToPath } from 'node:url';
// Legacy releases use the standalone bootstrap manager. It has no project-level
// model catalogue or funding reader. Never load these from the parent of the install.
const legacyManager = path.basename(path.dirname(fileURLToPath(import.meta.url))) === 'bootstrap';
const {refreshSources,sourceStatus,publicNotices,publicDue}=legacyManager?{
  sourceStatus:()=>undefined, publicNotices:()=>[], publicDue:()=>false
}:await import('../openai-source-watch.mjs');
const {modelWarnings, platformRefresh, reconcileFunding} = legacyManager ? {
  modelWarnings: async () => ({ unavailable: 'legacy-manager', rows: [] }),
  reconcileFunding: async () => ({ changed: false, funding: null })
} : await import('../openai-watch.mjs');
import {
  api,
  atomic,
  compare,
  context,
  day,
  digest,
  json,
  lock,
  marker,
  metadataBytes,
  modes,
  readRelease,
  request,
  settings,
  source,
  updateLockOwner,
  validVersion
} from './core.mjs';
import { product } from './product.mjs';
import { randomUUID } from 'node:crypto';
import { copyFile, realpath } from 'node:fs/promises';
import { at, diagnostic, fault } from './diagnostics.mjs';
import { inspectRuntime,clientObservation } from './runtime.mjs';
import { versionText, dependencies, inventoryBasis, reconcileInventory, hostFreshness, hostObservation, inventoryNames, inventorySource } from './inventory.mjs';
const productTTL = day,
  dependencyTTL = 7 * day;
const cacheFile = (c) => path.join(c.stateDir, 'cache.json');
export const passiveDisabled = () =>
  process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual' ||
  !!process.env.CI ||
  !!process.env.NODE_TEST_CONTEXT;
function validTimes(row) {
  for (const field of ['at','checked','retryAt']) {
    if (Object.hasOwn(row,field) && (!Number.isSafeInteger(row[field]) || row[field] < 0 ||
        row[field] > 8640000000000000)) return false;
  }
  if (row.at != null && row.checked != null && row.checked < row.at) return false;
  if (row.retryAt != null && (!Number.isSafeInteger(row.checked) || row.retryAt < row.checked ||
      row.retryAt > row.checked + 7 * day)) return false;
  return true;
}
export function offerFreshness(row, ttl, now) {
  if (!row || !validTimes(row) || !row.at || !row.checked) return 'unverified';
  if (row.at > now + 300000 || row.checked > now + 300000) return 'future';
  return row.error || now - row.at >= ttl ? 'stale' : 'fresh';
}
function due(row, ttl, now) {
  return (
    !row ||
    !validTimes(row) || !row.checked || row.checked > now + 300000 || (!(row.retryAt > now) && (!row.at || now - row.at >= ttl || row.at > now + 300000 || Boolean(row.error)))
  );
}
function platformDue(platform,now) {
  return (platform?.sources!=null && publicDue(platform.sources,now)) ||
    [platform?.checked,platform?.funding?.checked].some(at=>
    !Number.isSafeInteger(at)||at<=0||at>now||now-at>=day);
}
export function needsRefresh(cache, now = Date.now()) {
  return due(cache.release, productTTL, now) || due(cache.dependencies, dependencyTTL, now) ||
    platformDue(cache.platform,now);
}
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const sectionNames = ['release', 'dependencies'];
const validCachedVersion = value => typeof value === 'string' &&
  /^\d{1,8}(?:\.\d{1,8}){1,3}(?:(?:a|b|rc|\.post|\.dev)\d+)?$/.test(value);
const validRelease = release => isRecord(release) && validVersion(release.version) &&
  release.tag === 'v' + release.version && Number.isSafeInteger(release.id) && release.id > 0 &&
  release.url === 'https://github.com/' + product.repo + '/releases/tag/' + release.tag &&
  typeof release.immutable === 'boolean' &&
  (release.manifestSha256 === null || /^[a-f0-9]{64}$/.test(release.manifestSha256 ?? ''));
const mediaVersion = value => typeof value === 'string' &&
  (/^\d{10}_\d+(?:\.\d+){1,2}$/.test(value) ||
    /^ffmpeg-n[\d.a-z-]+-(?:win|linux)(?:64|arm64)-gpl-\d+(?:\.\d+){0,2}\.(?:zip|tar\.xz)$/.test(value));
const mediaRow = row => ['ffmpeg', 'ffprobe'].includes(row.name) && row.owner === 'release media toolchain';
const mediaUpdate = row => mediaRow(row) && row.newer === true && mediaVersion(row.latest) &&
  mediaVersion(row.installedBuild) && row.latest !== row.installedBuild;
const validDependency = row => isRecord(row) && typeof row.name === 'string' && row.name.length > 0 &&
  (row.latest == null || validCachedVersion(row.latest) || mediaRow(row) && mediaVersion(row.latest)) &&
  (row.host == null || isRecord(row.host) && inventoryNames.includes(row.name) &&
    typeof row.host.present === 'boolean' &&
    (!Object.hasOwn(row.host,'agentAvailable') || typeof row.host.agentAvailable === 'boolean') &&
    [row.host.installed,row.host.latest].every(v => v == null || (row.host.present && versionText(v) !== null)));

export async function cacheOf(ctx) {
  try {
    const cache = await json(cacheFile(ctx), {});
    if (isRecord(cache)) {
      const issues = new Set(Array.isArray(cache.cacheIssues) ? cache.cacheIssues.filter(key => sectionNames.includes(key)) : []);
      for (const key of sectionNames) {
        if (!Object.hasOwn(cache, key)) continue;
        const row = cache[key];
        const damaged = !isRecord(row) || !validTimes(row) || (!Object.hasOwn(row, 'value') && typeof row.error !== 'string') ||
          (Object.hasOwn(row, 'value') && (key === 'release' ? !validRelease(row.value)
            : !Array.isArray(row.value) || !row.value.every(validDependency))) ||
          (key === 'dependencies' && Object.hasOwn(row, 'sources') && !isRecord(row.sources));
        if (damaged) {
          issues.add(key);
          delete cache[key];
        }
      }
      if (ctx.root) {
        await reconcileMedia(cache.dependencies,ctx.root);
        reconcileInventory(cache.dependencies,ctx);
      }
      if (issues.size) {
        cache.cacheIssues = [...issues];
        cache.cacheDiagnostic = 'Invalid cache observations (' + cache.cacheIssues.join(', ') +
          '). Run update check --fresh to rebuild.';
      }
      return cache;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { cacheDiagnostic: 'Unreadable update observations. Run update check --fresh to rebuild the cache.' };
}
async function policy(ctx) {
  try { return { config: await settings(ctx) }; }
  catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'INVALID_UPDATE_SETTINGS') throw error;
    return { config: { mode: 'manual', pin: null },
      settingsDiagnostic: 'Update settings are invalid. Use update configure --mode manual (or notify) to rebuild the policy.' };
  }
}
function newerCached(latest, installed) {
  if (!validCachedVersion(latest) || !validCachedVersion(installed)) return false;
  const toNumeric = value => /^\d+(?:\.\d+)+$/.test(value) ? value.split('.').map(Number) : null;
  const a = toNumeric(latest), b = toNumeric(installed);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}
async function workerStatus(ctx) {
  try { return await json(path.join(ctx.stateDir, 'last-worker-error.json'), null); }
  catch (error) { return { state: 'unreadable', diagnostic: diagnostic(error) }; }
}
export async function refresh(
  ctx,
  { scope = 'all', force = false, fetchRelease = request, inventory = dependencies, now = Date.now(), readCatalog } = {}
) {
  const cache = await cacheOf(ctx);
  async function check(key, ttl, read) {
    const old = cache[key] ?? {};
    if (!force && !due(old, ttl, now)) return;
    if (old.retryAt > now && old.rateLimited && !(old.checked > now + 300000)) return;
    try {
      const fields = await read(old);
      cache[key] = { ...fields, at: now, checked: now };
      if (!fields.error && cache.cacheIssues) cache.cacheIssues = cache.cacheIssues.filter(issue => issue !== key);
    } catch (e) {
      const rateLimited = [403, 429].includes(e.status);
      const retry = Number.isFinite(e.retryAt) ? Math.min(e.retryAt, now + 7 * day) : 0;
      cache[key] = {
        ...old,
        partial:false,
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
        etag = typeof old.etag === 'string' && validRelease(old.value) ? old.etag : undefined;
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
      return { value: rows, sources, ...(inventory===dependencies?{basis:inventoryBasis(ctx)}:{}), partial:failed.length>0, ...(failed.length ? {
        error: 'Incomplete dependency observations: ' + failed.map(row => row.name).join(', '),
        retryAt: now + 3600000
      } : {}) };
    });
  if(!legacyManager && scope!=='product' && fetchRelease===request && inventory===dependencies &&
     (force || platformDue(cache.platform,now))){
    const cli=cache.dependencies?.value?.find(r=>r.name==='OpenAI CLI'&&r.installed);
    // Resolve the executable afresh. Never execute a path read out of a cache.
    const {selectedCli}=await import('./inventory.mjs');
    const active=await selectedCli();
    const [platform,sources]=await Promise.all([
      platformRefresh(ctx.stateDir,cache.platform,cli?.source===active?active:null,now),
      refreshSources(cache.platform?.sources,now,fetch,force,readCatalog)
    ]);
    cache.platform={...platform,sources};
  }else if(!legacyManager&&scope!=='product'&&cache.platform?.funding){
    const local=await reconcileFunding(ctx.stateDir,cache.platform.funding,now);
    if(local.changed)cache.platform.funding=local.funding;
  }
  if (cache.cacheIssues?.length) {
    cache.cacheDiagnostic = 'Invalid cache observations (' + cache.cacheIssues.join(', ') +
      '). Run update check --fresh to rebuild.';
  } else if ([cache.release, cache.dependencies].some(row => row?.at === now && !row.error)) {
    delete cache.cacheIssues;
    delete cache.cacheDiagnostic;
  }
  await atomic(cacheFile(ctx), cache);
  return cache;
}
export async function status(ctx, cache, loadedVersion = ctx.local, insideWriter = false, before) {
  const { config: cfg, settingsDiagnostic } = await policy(ctx);
  cache ??= await cacheOf(ctx);
  const release = cache.release?.value,
    latest = release?.version;
  const order = validVersion(latest) ? compare(latest, ctx.local) : null;
  const current = ctx.managed ? await marker(ctx.managed) : null;
  const pendingSelection = current?.active === null;
  const selection = !current ? 'outside-managed-installation'
    : pendingSelection ? 'no-active-release'
    : loadedVersion === current.active ? 'using-selected-version' : 'using-other-version';
  const reconnectRequired = loadedVersion !== ctx.local || selection === 'using-other-version';
  const specified = cfg.pin ?? null;
  let identity = 'version-only';
  if (current && order === 0 && release.manifestSha256) {
    const receipt = await json(path.join(ctx.stateDir, 'receipts', ctx.local + '.json'));
    identity =
      receipt.manifestSha256 === release.manifestSha256 && receipt.releaseId === release.id
        ? 'matching-receipt'
        : 'identity-conflict';
  }
  if (!current && order === 0 && release.manifestSha256 && ctx.root) {
    try {
      const inventory = await metadataBytes(path.join(ctx.root, 'RELEASE-BUILD.json'));
      identity = digest(inventory) === release.manifestSha256 ? 'matching-manifest' : 'identity-conflict';
    } catch (error) {
      if (error.code !== 'ENOENT') identity = 'identity-conflict';
    }
  }
  const missing = Symbol('missing lock');
  const held = await json(path.join(ctx.stateDir, 'update.lock'), missing).catch(() => null);
  // A file containing null, false or invalid JSON still blocks exclusive open.
  // A matching PID alone does not mean this call holds the writer lock.
  const maintenanceLock = held === missing || (insideWriter && held?.pid === process.pid)
    ? null : isRecord(held) ? held : { owner: 'unknown', detail: 'Unreadable lock metadata.' };
  const enabled = !pendingSelection && cfg.mode !== 'manual' && !passiveDisabled();
  const now = Date.now();
  const local=await reconcileFunding(ctx.stateDir,cache.platform?.funding,now);
  const last = cache.release?.at;
  const result = {
    product: product.name,
    installed: ctx.local,
    versions: { running:loadedVersion, onDisk:ctx.local, selected:current?.active??null,
      latestObserved:validVersion(latest)?latest:null,
      lastCheckedAt:cache.release?.checked??null, lastSucceededAt:last??null,
      lastCheckFailed:!!cache.release?.error, source:'local-cache' },
    ownership: ctx.ownership,
    clientObservation: await clientObservation(ctx.root,loadedVersion,selection,reconnectRequired,before),
    mode: cfg.mode,
    configuredMode: settingsDiagnostic ? null : cfg.mode,
    settingsDiagnostic: settingsDiagnostic ?? null,
    effectiveMode: process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual' ? 'manual' : cfg.mode,
    passiveChecksEnabled: enabled,
    passiveRefreshEligible: enabled && !maintenanceLock && (local.changed || needsRefresh(cache, now)),
    releaseAgeMs: Number.isSafeInteger(last) && last > 0 && last <= now ? now - last : null,
    passiveCheckReason: pendingSelection ? 'no-active-release'
      : settingsDiagnostic ? 'invalid-settings' : process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual' ? 'environment-manual'
      : cfg.mode === 'manual' ? 'configured-manual' : process.env.CI ? 'ci' : process.env.NODE_TEST_CONTEXT ? 'node-test' : 'enabled',
    pin: specified,
    active: current?.active ?? null,
    previous: current?.previous ?? null,
    selectionId: current?.selectionId ?? null,
    rollbackHold: !!current?.rollbackHold,
    identity,
    maintenanceLock,
    ...(maintenanceLock ? { maintenanceOwner: updateLockOwner(maintenanceLock), passiveCheckBlock: 'maintenance-lock' } : {}),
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
    inventoryNames,
    dependencies: cache.dependencies?.value?.map(({host, ...row}) => {
      if (cfg.inventory && (!cache.dependencies.error || cache.dependencies.partial===true) &&
          host?.sourceId === inventorySource(cfg.inventory))
        row.host=hostObservation(host, now);
      if (row.observation==='reported-only' && !(row.host?.present && row.host.freshness==='fresh'))
        row.observation='not-observed';
      if(row.selectionChanged)return {...row,localObservation:'unverified',localObservedAt:null};
      return { ...row, localObservation:'recorded', localObservedAt:row.localObservedAt ?? cache.dependencies.at ?? null };
    }) ?? null,
    publicSources: sourceStatus(cache.platform?.sources,now),
    modelWatch: await modelWarnings(ctx.stateDir,cache.platform,now).catch(()=>({error:'invalid-watchlist',rows:[]})),
    fundingDiscovery: local.funding,
    dependenciesCheckedAt: cache.dependencies?.checked ?? null,
    dependenciesError: cache.dependencies?.error ?? null,
    dependenciesRetryAt: cache.dependencies?.retryAt ?? null,
    dependenciesSources: Object.entries(cache.dependencies?.sources ?? {})
      .filter(([, row]) => row?.value?.diagnostic && row.until)
      .map(([source, row]) => ({ source, retryAt: row.until, rateLimited: row.value.rateLimited === true })),
    cacheDiagnostic: cache.cacheDiagnostic ?? null,
    lastWorkerError: await workerStatus(ctx),
    guidance: reconnectRequired
      ? 'This process is running another release. Preserve active task results, reconnect the host to the intended installation, then compare its clientObservation again.'
      : ctx.managed
      ? 'Use update verify for a fresh test of both entry points. Compare clientObservation from the actual host after reconnecting.'
      : ctx.ownership === 'git'
        ? 'This checkout follows its Git remote, branch and local changes. Use update install --to for a separate managed installation.'
        : 'Update this copy through its original installer, or use update install --to for an independent managed installation.'
  };
  const decision = await notificationStatus(ctx, offers(result), specified ?? latest, now);
  for (const offer of decision.notifications) {
    const product = offer.kind === 'product';
    const dependency=product?null:result.dependencies?.find(r=>r.name===offer.name);
    const section=cache.dependencies;
    const healthy=section?.partial===true && section.at===section.checked &&
      (dependency?.host?.latest===offer.version && dependency.host.freshness==='fresh' ||
       dependency?.latest===offer.version && !dependency.diagnostic);
    const row = product ? cache.release : healthy? {...section,error:undefined}:section;
    offer.freshness = offerFreshness(row, product ? productTTL : dependencyTTL, now);
    if (offer.freshness !== 'fresh' && offer.state === 'ready') offer.state = 'needs-refresh';
  }
  return Object.assign(result, decision);
}

function offers(s) {
  const dependencies = (s.dependencies ?? [])
    .flatMap(row => (newerCached(row.latest, row.installed) || mediaUpdate(row)) ? [{kind:'dependency', name:row.name, version:row.latest}]
      : row.host?.present === true && hostFreshness(row.host.observedAt) === 'fresh' &&
        newerCached(row.host.latest, row.host.installed) ? [{kind:'dependency', name:row.name, version:row.host.latest}] : [])
    .sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const current = s.active ?? s.installed;
  if (s.available !== 'identity-conflict' && validVersion(s.latest) && validVersion(current) &&
      compare(s.latest, current) > 0) dependencies.unshift(productOffer(s.latest));
  return dependencies;
}

export function announcement(s, rows = s.notifications?.filter(row => row.state === 'ready') ?? offers(s),
                             diagnostics = true) {
  const notes = [];
  if (diagnostics) {
    notes.push(...publicNotices(s.publicSources));
    const calendar=s.modelWatch?.calendar;
    if(calendar?.review || ['refresh-failed','stale'].includes(calendar?.freshness))
      notes.push('Review the model and endpoint schedule ('+calendar.freshness+', '+
        (/^[a-f0-9]{64}$/.test(calendar.digest)?calendar.digest.slice(0,12):'no digest')+').');
    if(s.modelWatch?.error) notes.push('Check the local model watch list.');
    for(const row of s.modelWatch?.rows??[]){
      if(row.incompleteContext)notes.push('Refresh recipe '+row.id+' with its region, tier and endpoint.');
      for(const issue of row.notices??[]){
        if(!issue.deferred)notes.push('Model '+row.model+' in '+row.id+' — '+issue.code+' '+issue.timing+
          (issue.date?' '+issue.date+' '+issue.zone:'')+' ('+issue.source+'). Review the recipe.');
        const evidence=issue.retirementEvidence;
        if(evidence?.conflict && (!issue.deferred || evidence.warningDate!==issue.date))
          notes.push('Recheck '+row.model+' dates. Bundled '+evidence.bundledDate+' ('+evidence.snapshot+
            '), public '+evidence.publicDate+' ('+evidence.freshness+'). Plan against '+evidence.warningDate+'.');
      }
    }
    if(s.fundingDiscovery?.candidates?.length) notes.push('A possible balance reader needs a same-organization comparison.');
    if (s.notificationDiagnostic) notes.push(s.notificationDiagnostic);
    if (s.cacheDiagnostic) notes.push(s.cacheDiagnostic);
    if (s.settingsDiagnostic) notes.push(s.settingsDiagnostic);
    if (s.maintenanceOwner?.state === 'pid-absent')
      notes.push('Update refresh is blocked by a maintenance lock whose local PID is absent. Inspect update status and interrupted maintenance before recovering the lock.');
    if (s.lastInstallation?.state === 'switch-pending' || s.lastInstallation?.state === 'preparing') {
      if (!s.maintenanceLock)
        notes.push('Installation has no final receipt. Use update verify for fresh evidence.');
    } else if (s.lastInstallation?.state === 'failed') {
      notes.push('The last installation attempt failed. Use update status for the phase and recovery outcome.');
    }
    if (s.clientObservation?.drift?.state==='changed')
      notes.push('Files changed since MCP launch. Verify the installation and reconnect this client.');
    if (s.active && s.active !== s.installed)
      notes.push(
        'This process uses ' + s.installed + '. The launcher selects ' + s.active + ' for new clients.'
      );
    if (s.available === 'identity-conflict')
      notes.push('The published release identity differs at the same version. Review the installation.');
  }
  if (rows.some(row => row.kind === 'product'))
    notes.push(product.name + ' ' + s.latest + ' is available (installed ' + (s.active ?? s.installed) + ').');
  const changed = rows.filter(row => row.kind === 'dependency').map(row => row.name + ' ' + row.version);
  if(changed.length && rows.some(r=>r.kind==='dependency'&&r.name==='npm') &&
      s.dependencies?.some(r=>r.name==='npm'&&r.activeNodeSupport?.latest===false))
    notes.push('The newer npm requires a different Node.js. Use their shared installation channel.');
  if (changed.length) notes.push('Newer dependency versions: ' + changed.join(', ') + '.');
  if (!notes.length) return null;
  if (rows.some(row => row.kind === 'product' || row.kind === 'dependency'))
    notes.push('Tell the user. To skip or snooze only this version, see update help.');
  return notes.join(' ') + ' Use update plan for the installation route.';
}
const commands = {
  status: [],
  inspect: [],
  skip: ['version', 'dependency'],
  snooze: ['version', 'dependency', 'hours'],
  remind: ['version', 'dependency'],
  verify: ['to', 'expect'],
  check: ['only', 'fresh'],
  plan: ['fresh'],
  configure: ['mode', 'pin', 'unpin', 'inventory'],
  install: ['to', 'version'],
  apply: ['version', 'to'],
  rollback: ['expect','selection'],
  tick: [],
  schedule: [],
  help: []
};
export function parse(argv) {
  if (argv.length === 1 && argv[0] === '--help') argv = ['help'];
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
    (opts.version && !(choices.includes(cmd) && opts.dependency) && !validVersion(opts.version)) ||
    (opts.expect && !validVersion(opts.expect)) ||
    (opts.selection && !/^[a-zA-Z0-9_-]{1,128}$/.test(opts.selection)) ||
    (opts.unpin && opts.pin)
  )
    throw Error('Invalid or conflicting stable version');
  if (choices.includes(cmd)) validateChoice(cmd, opts);
  return { cmd, opts };
}
export async function execute(argv, root = source, managed = null, readCatalog) {
  const { cmd, opts } = parse(argv);
  if (cmd === 'help')
    return {
      default: 'notify',
      commands,
      notes:
        'status is cached. inspect probes local installation paths without upstream checks. skip, snooze --hours 1..8760 and remind require --version and accept --dependency NAME for an exact cached offer. Decisions follow this installation across CLI and MCP. Use update configure --mode manual to stop all passive checks. verify [--to ABSOLUTE_MANAGED_HOME] [--expect X.Y.Z] checks inventoried files where available and starts a fresh local CLI and MCP without network. check/plan refresh public metadata. install --to uses a new directory. apply and rollback require a managed installation. rollback [--expect X.Y.Z] [--selection ID] swaps the two retained releases. Supply the active version and selectionId from status to reject a replay. Use apply --to ABSOLUTE_MANAGED_HOME from a trusted copy to recover an older updater.'
    };
  if (cmd === 'install') return (await import('./managed.mjs')).bootstrap(opts.to, opts.version);
  if (cmd === 'verify' && (opts.to || managed)) {
    const home = opts.to ?? managed;
    if (!path.isAbsolute(home)) throw Error('Use an absolute managed installation directory');
    return (await import('./managed.mjs')).verifyManaged(
      await at('locate-managed-installation', () => realpath(home)),
      opts.expect
    );
  }
  if (cmd === 'apply' && opts.to) {
    if (!path.isAbsolute(opts.to)) throw Error('Use an absolute managed installation directory');
    managed = await at('locate-managed-installation', () => realpath(opts.to));
    const { active } = await at('read-selection', () => marker(managed));
    if (!active) throw fault('NO_ACTIVE_RELEASE', 'Finish the initial managed install before applying an update.');
    root = path.join(managed, 'releases', active);
  }
  const ctx = await context(root, managed);
  if (cmd==='inspect') {
    const rows=await dependencies(ctx,{force:true,offline:true});
    const sdk=rows.find(x=>x.name==='tiktoken');
    if (!legacyManager && sdk) {
      try { await (await import('../openai-tokens.mjs')).inspectTables(rows); }
      catch { sdk.encodingDiagnostic='Table inspection unavailable. Check the installed files and run tokens.local.'; }
    }
    return inspectRuntime(ctx,rows);
  }
  if (cmd === 'verify') {
    if (ctx.managed) return (await import('./managed.mjs')).verifyManaged(ctx.managed, opts.expect);
    const files = await (await import('./managed.mjs')).verifyArchive(ctx.root, ctx.local);
    if (files.state === 'unverified') return { ok: false, state: 'inventory-unverified', files, entries: 'not-started' };
    const health = await (await import('./process.mjs')).probeEntries(ctx.root, opts.expect ?? ctx.local);
    return {
      ...health, files,
      state: health.ok ? 'verified' : 'entry-verification-failed',
      root: ctx.root,
      scope: 'Fresh processes in this source copy. Use --to to verify a managed installation.'
    };
  }
  if (cmd === 'status') return status(ctx);
  if (cmd === 'schedule') return (await import('./schedule.mjs')).schedule(ctx);
  return lock(ctx.stateDir, async () => {
    const { config: cfg, settingsDiagnostic } = await policy(ctx),
      state = ctx.managed ? await marker(ctx.managed) : null;
    if (choices.includes(cmd))
      return choose(ctx, cmd, opts, await status(ctx, undefined, ctx.local, true));
    if (cmd === 'configure') {
      if (!Object.keys(opts).length) throw Error('Specify a mode or pin to change');
      if (settingsDiagnostic && !opts.mode) throw Error(settingsDiagnostic);
      if (opts.mode === 'auto' && !ctx.managed)
        throw Error('Automatic installation is available in a managed directory only');
      if (opts.inventory && opts.inventory !== 'none' && !path.isAbsolute(opts.inventory))
        throw Error('Use an absolute host inventory path, or none');
      const next = { ...cfg, mode: opts.mode ?? cfg.mode, pin: opts.unpin ? null : (opts.pin ?? cfg.pin) };
      if (opts.inventory) next.inventory = opts.inventory === 'none' ? null : opts.inventory;
      const file = path.join(ctx.stateDir, 'settings.json');
      const backup = settingsDiagnostic ? path.join(ctx.stateDir, 'invalid-settings-' + randomUUID() + '.json') : null;
      if (backup) await at('preserve-invalid-policy', () => copyFile(file, backup));
      const changed = Boolean(backup) || Object.keys(next).some((key) => next[key] !== cfg[key]);
      if (changed) await at('write-update-policy', () => atomic(file, next));
      if (opts.inventory && next.inventory !== cfg.inventory) {
        const cache = await cacheOf(ctx);
        if (cache.dependencies?.value) {
          for (const row of cache.dependencies.value) delete row.host;
          delete cache.dependencies.at;
          await at('invalidate-host-inventory', () => atomic(cacheFile(ctx), cache));
        }
      }
      if (opts.unpin && state?.rollbackHold) {
        try {
          await at('release-rollback-hold', () =>
            atomic(path.join(ctx.managed, 'managed.json'), { ...state, rollbackHold: false })
          );
        } catch (e) {
          if (changed) {
            try {
              if (backup) await copyFile(backup, file);
              else await atomic(file, cfg);
              e.recovery = { state: 'previous-policy-restored' };
            } catch (other) {
              e.recovery = { state: 'policy-recovery-failed', diagnostic: diagnostic(other) };
            }
          }
          throw e;
        }
      }
      return backup ? { ...next, previousInvalidSettings: backup } : next;
    }
    if (settingsDiagnostic && !['check', 'plan', 'rollback'].includes(cmd)) throw Error(settingsDiagnostic);
    if (['apply', 'rollback'].includes(cmd) && (!state || state.active !== ctx.local))
      throw Error('Use the active managed installation. This copy is owned by another installer.');
    if (cmd === 'rollback') return (await import('./managed.mjs')).rollback(ctx.managed, opts);
    if (
      cmd === 'tick' &&
      (cfg.mode === 'manual' || process.env[product.name.toUpperCase() + '_UPDATE_MODE'] === 'manual')
    )
      return { state: 'manual' };
    const cache = await refresh(ctx, {
      scope: cmd === 'apply' ? 'product' : (opts.only ?? 'all'),
      force: !!opts.fresh || cmd === 'apply', readCatalog
    });
    const s = await status(ctx, cache, ctx.local, true);
    if (cmd === 'check') return s;
    if (cmd === 'plan') {
      const { autoEligible } = await import('./managed.mjs');
      const target = cfg.pin ?? s.latest;
      const forward =
        validVersion(target) &&
        validVersion(s.latest) &&
        compare(target, ctx.local) > 0 &&
        compare(target, s.latest) <= 0;
      const action = settingsDiagnostic ? 'repair-update-settings' : !state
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
      const seriesEligible=forward && autoEligible(ctx.local,target);
      const automaticBlock=action!=='verified-side-by-side-install'?action:
        state.active!==ctx.local?'inactive-selection':
        s.automaticHold||(!seriesEligible?'outside-automatic-series':
          s.effectiveMode!=='auto'?'mode-not-auto':null);
      return {
        ...s,
        action,
        target,
        seriesEligible, automaticAllowed:automaticBlock===null, automaticBlock,
        automaticSeries: seriesEligible && !s.automaticHold && !state?.rollbackHold,
        verification:
          'signed release, exact inventory, candidate checks and fresh CLI/MCP verification through the selected launcher'
      };
    }
    if (
      cmd === 'tick' &&
      (cfg.mode !== 'auto' ||
        s.available !== 'newer' ||
        s.automaticHold ||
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
export async function cli(argv, root, managed, readCatalog) {
  try {
    const result = await execute(argv, root, managed, readCatalog);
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
