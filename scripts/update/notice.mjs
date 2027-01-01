import { mediaEnvironment } from './media-paths.mjs';
import path from 'node:path';
import { claim, confirm, release } from './decisions.mjs';
import { watchFile, unwatchFile } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { capture,localProcess } from './runtime.mjs';
import { context, digest,source } from './core.mjs';
import { product } from './product.mjs';
import { announcement, cacheOf, passiveDisabled, status } from './cli.mjs';

export const captureServer=()=>capture(source);
export async function cachedStatus(root, managed, loadedVersion, before) {
  try {
    return await status(await context(root, managed, {allowUnselected:true}), undefined, loadedVersion, false, before);
  } catch (error) {
    if(!before) throw error;
    return {product:product.name,installed:null,offline:true,
      clientObservation:{pid:process.pid,version:loadedVersion,root:before.root,process:localProcess(),
        scope:'responding-mcp',selection:'unverified',reconnectRequired:null,otherConnections:'unverified',
        next:'verify-installation-before-reconnect'},
      diagnostic:'Installation or maintenance state unreadable. Check the physical root and run update verify.'};
  }
}
// Receipts describe transport handoff, never user consent. Do not mark a suppressed
// log, failed write or uninitialized MCP connection as a delivered update.
export async function publish(ctx, state, deliver, previousDiagnostic = null) {
  // A decision or a new release may have arrived after the caller read its cache.
  state = await status(ctx);
  if (state.effectiveMode === 'manual' && !state.settingsDiagnostic) return previousDiagnostic;
  const diagnostic = announcement(state, []);
  const rows = state.notifications.filter(row => row.state === 'ready');
  if (diagnostic && diagnostic !== previousDiagnostic)
    rows.push({kind:'diagnostic', key:digest('diagnostic:' + diagnostic)});
  const owned = await claim(ctx, rows);
  if (!owned.length) return diagnostic;
  try {
    const current = await status(ctx);
    if (current.effectiveMode === 'manual' && !current.settingsDiagnostic) return previousDiagnostic;
    const keys = new Set(current.notifications.filter(row => row.state === 'ready').map(row => row.key));
    const active = owned.filter(row => row.kind === 'diagnostic'
      ? diagnostic === announcement(current, []) : keys.has(row.key));
    if (!active.length) return previousDiagnostic;
    const note = announcement(current, active, active.some(row => row.kind === 'diagnostic'));
    const sent = (await deliver(note)) !== false;
    if (sent) await confirm(ctx, active);
    return sent ? diagnostic : previousDiagnostic;
  } finally {
    await release(owned);
  }
}

// Re-read decisions on changes and at expiry even if upstream metadata is still fresh.
export async function monitor(deliver, initial = null) {
  if (passiveDisabled()) return () => {};
  const ctx = await context();
  let stopped = false, timer, last = initial?.diagnostic ?? null;

  let observing = false, again = false;
  const observe = async () => {
    if (observing) { again = true; return; }
    observing = true;
    try {
      do {
        again = false;
        clearTimeout(timer);
        const state = await status(ctx);
        if (stopped || !state.passiveChecksEnabled) continue;
        const until = Math.min(...state.notifications.filter(row => row.state === 'snoozed').map(row => row.until));
        if (Number.isFinite(until)) {
          timer = setTimeout(observe, Math.max(1, Math.min(2147483647, until - Date.now())));
          timer.unref();
        }
        last = await publish(ctx, state, deliver, last);
      } while (again && !stopped);
    } catch {
      // Maintenance cannot block the host. Explicit status retains diagnostics.
    } finally { observing = false; }
  };
  const files = ['cache.json','settings.json','notifications.json'].map(name => path.join(ctx.stateDir, name));
  for (const file of files) watchFile(file, { persistent: false, interval: 2500 }, observe);
  await observe();
  const hourly = setInterval(async () => {
    await startup({ protocol: true }).catch(() => {});
    await observe();
  }, 3600000);
  hourly.unref();
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(hourly);
    for (const file of files) unwatchFile(file, observe);
  };
  stop.refresh = observe;
  return stop;
}
export const workerEnvironment = (source=process.env) => ({
  ...mediaEnvironment(source),
  ...Object.fromEntries(
    Object.entries(source).filter(([k]) =>
      /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramW6432|ProgramFiles(?:\(x86\))?|TEMP|TMP|TMPDIR|LANG|LC_ALL|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS|XDG_(?:CACHE|STATE)_HOME|DEVAIAYE_(?:UPDATE_DIR|VERIFIER_NODE|UPDATE_CHROME(?:_CHANNEL)?)|LEGATUS_(?:UPDATE_DIR|VERIFIER_NODE|UPDATE_PYTHON|FF(?:MPEG|PROBE)_(?:EXECUTABLE|SHA256)|STATE_DIR|NODE_EXECUTABLE)|TIKTOKEN_CACHE_DIR|DATA_GYM_CACHE_DIR|CHROME_DEVTOOLS_MCP_PACKAGE_DIR)$/i.test(
        k
      )
    )
  )
});

export async function startup({ root, managed, protocol = false, deliver } = {}) {
  if (passiveDisabled()) return null;
  try {
    const ctx = await context(root, managed);
    const cache = await cacheOf(ctx);
    const state = await status(ctx, cache),
      note = announcement(state);
    if (state.effectiveMode === 'manual' && !state.settingsDiagnostic) return null;
    if (state.passiveRefreshEligible) {
      // The worker serializes check/apply and rechecks freshness after acquiring the lock.
      const env = workerEnvironment();
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('cli.mjs', import.meta.url)), '--background', ctx.root, ctx.managed ?? ''],
        { env, stdio: 'ignore', windowsHide: true, detached: true }
      );
      child.on('error', () => {});
      child.unref();
    }
    if (!note) return null;
    if (protocol) {
      if (!deliver) return null; // scheduled refresh only
      return { diagnostic:await publish(ctx, state, deliver) };
    }
    await publish(ctx, state, message => new Promise((resolve, reject) => {
      process.stderr.write(JSON.stringify({notice: message, product: product.name}) + '\n',
        error => error ? reject(error) : resolve());
    }));
    return note;
  } catch {
    return null;
  } // An unavailable maintenance directory must not block ordinary work.
}
