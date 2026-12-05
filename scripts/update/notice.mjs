import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { watchFile, unwatchFile } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { context, digest, settings } from './core.mjs';
import { product } from './product.mjs';
import { announcement, cacheOf, needsRefresh, passiveDisabled, status } from './cli.mjs';

export async function cachedStatus(root, managed, loadedVersion) {
  return status(await context(root, managed, { allowUnselected: true }), undefined, loadedVersion);
}
// Called after MCP initialization. Observe the worker's atomic cache replacement,
// including the first check in this process, without blocking ordinary calls.
export async function monitor(deliver, initial = null) {
  if (passiveDisabled()) return () => {};
  const ctx = await context(),
    file = path.join(ctx.stateDir, 'cache.json');
  if ((await settings(ctx)).mode === 'manual') return () => {};
  let last = initial;
  const observe = async () => {
    try {
      if ((await settings(ctx)).mode === 'manual') return;
      const note = announcement(await status(ctx));
      if (note && note !== last) {
        last = note;
        await deliver(note);
      }
      if (!note) last = null;
    } catch {
      /* The explicitly readable update status preserves diagnostics. */
    }
  };
  watchFile(file, { persistent: false, interval: 2500 }, observe);
  await observe();
  const hourly = setInterval(() => startup({ protocol: true }).catch(() => {}), 3600000);
  hourly.unref();
  return () => {
    clearInterval(hourly);
    unwatchFile(file, observe);
  };
}
export async function startup({ root, managed, protocol = false } = {}) {
  if (passiveDisabled()) return null;
  try {
    const ctx = await context(root, managed);
    const cache = await cacheOf(ctx);
    const state = await status(ctx, cache),
      note = announcement(state);
    if (state.effectiveMode === 'manual' && !state.settingsDiagnostic) return null;
    if (state.passiveChecksEnabled && needsRefresh(cache) && !state.maintenanceLock) {
      // The worker serializes check/apply and rechecks freshness after acquiring the lock.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) =>
          /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramW6432|ProgramFiles(?:\(x86\))?|TEMP|TMP|TMPDIR|LANG|LC_ALL|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS|XDG_(?:CACHE|STATE)_HOME|DEVAIAYE_(?:UPDATE_DIR|VERIFIER_NODE|UPDATE_CHROME(?:_CHANNEL)?)|LEGATUS_(?:UPDATE_DIR|VERIFIER_NODE|UPDATE_PYTHON)|CHROME_DEVTOOLS_MCP_PACKAGE_DIR)$/i.test(
            k
          )
        )
      );
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('cli.mjs', import.meta.url)), '--background', ctx.root, ctx.managed ?? ''],
        { env, stdio: 'ignore', windowsHide: true, detached: true }
      );
      child.on('error', () => {});
      child.unref();
    }
    if (note && !protocol) {
      const seen = path.join(ctx.stateDir, 'shown');
      await mkdir(seen, { recursive: true, mode: 0o700 });
      try {
        await writeFile(path.join(seen, digest(note)), note, { flag: 'wx', mode: 0o600 });
        process.stderr.write(JSON.stringify({ notice: note, product: product.name }) + '\n');
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    return note;
  } catch {
    return null;
  } // An unavailable maintenance directory must not block ordinary work.
}
