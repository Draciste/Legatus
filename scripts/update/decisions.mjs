import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rm } from 'node:fs/promises';
import { atomic, digest, json } from './core.mjs';
import { product } from './product.mjs';

export const choicesFile = ctx => path.join(ctx.stateDir, 'notifications.json');
export const choices = ['skip', 'snooze', 'remind'];
const identity = ({ kind, name, version }) => digest(JSON.stringify([product.repo, kind, name, version]));
const receipt = (ctx, key) => path.join(ctx.stateDir, 'shown', key);
const empty = () => ({ schema: 1, entries: {} });
const hour = 3600000;
const maxHours = 8760;

export function validateChoice(cmd, opts) {
  if (!opts.version || (opts.dependency !== undefined && (!opts.dependency.trim() ||
      /[\x00-\x1f\x7f]/.test(opts.dependency)))) throw Error('Specify the exact offered --version and optional --dependency name');
  if (cmd === 'snooze' && (!/^[1-9]\d{0,3}$/.test(opts.hours ?? '') || Number(opts.hours) > maxHours))
    throw Error('Specify --hours as an integer from 1 to 8760');
}

// Only explicit user decisions are stored here. Transport receipts are independent.
async function readChoices(ctx) {
  const saved = await json(choicesFile(ctx), empty());
  if (saved?.schema !== 1 || !saved.entries || typeof saved.entries !== 'object' ||
      Array.isArray(saved.entries)) throw Error('Invalid notification policy');
  for (const [key, row] of Object.entries(saved.entries)) {
    if (!/^[a-f0-9]{64}$/.test(key) || !choices.includes(row?.action) ||
        typeof row.token !== 'string' || !/^[a-f0-9-]{36}$/.test(row.token) ||
        (row.action === 'snooze' ? !Number.isSafeInteger(row.until) || row.until < 1 ||
          row.until > 8640000000000000 : row.until !== null)) throw Error('Invalid notification decision');
  }
  return saved;
}
function held(rule, now) {
  if (rule?.action === 'skip') return 'skipped';
  if (rule?.action === 'snooze' && rule.until > now) return 'snoozed';
  return null;
}
export function productOffer(version) {
  return { kind: 'product', name: product.name, version };
}

export async function notificationStatus(ctx, offers, target, now = Date.now()) {
  let saved, notificationDiagnostic = null;
  try { saved = await readChoices(ctx); }
  catch {
    saved = empty();
    notificationDiagnostic = 'Cannot read notifications.json. Review the saved choices before automatic installation.';
  }
  const unique = new Map(offers.map(item => [identity(item), item]));
  const notifications = await Promise.all([...unique].map(async ([id, item]) => {
    const rule = saved.entries[id];
    const key = digest(id + ':' + (rule?.token ?? 'initial'));
    let state = held(rule, now);
    if (!state) {
      const file = await lstat(receipt(ctx, key)).catch(() => null);
      state = file?.isFile() ? 'announced' : 'ready';
    }
    return { ...item, state, until: state === 'snoozed' ? rule.until : null, key };
  }));
  const rule = target ? saved.entries[identity(productOffer(target))] : null;
  return { notifications, notificationDiagnostic,
    automaticHold: notificationDiagnostic ? 'invalid-notifications' : held(rule, now) };
}

// Invoked under the install's writer lock. Never apply a stale request to a newer offer.
export async function choose(ctx, cmd, opts, status) {
  validateChoice(cmd, opts);
  const target = opts.dependency === undefined ? productOffer(opts.version)
    : {kind: 'dependency', name: opts.dependency, version: opts.version};
  const key = identity(target);
  const saved = await readChoices(ctx);
  if (!status.notifications.some(item => identity(item) === key) &&
      !(cmd === 'remind' && Object.hasOwn(saved.entries, key)))
    throw Error('No matching offer. Read update status for the exact name and version.');
  const until = cmd === 'snooze' ? Date.now() + Number(opts.hours) * hour : null;
  // A new token re-arms a reminder even after an earlier receipt, including across restarts.
  saved.entries[key] = {action: cmd, token: randomUUID(), until};
  if (Buffer.byteLength(JSON.stringify(saved, null, 2)) + 1 > 4 * 1024 * 1024)
    throw Error('Notification policy exceeds the metadata size limit. Review notifications.json.');
  await atomic(choicesFile(ctx), saved);
  return { ...target, action: cmd, until };
}

// An interrupted delivery must not create a permanent receipt. A short-lived
// reservation only serializes concurrent writers. A later time slot can retry
// without deleting another process's reservation or breaking a long-held lock.
async function directory(ctx) {
  const dir = path.join(ctx.stateDir, 'shown');
  await mkdir(dir, {recursive:true, mode:0o700});
  if (!(await lstat(dir)).isDirectory()) throw Error('Invalid notice receipt directory');
}

async function create(file) {
  try {
    await (await open(file, 'wx', 0o600)).close();
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}
export async function confirm(ctx, rows) {
  if (!rows.length) return;
  await directory(ctx);
  for (const row of rows) await create(receipt(ctx, row.key));
}

export async function claim(ctx, rows, now = Date.now()) {
  if (!rows.length) return [];
  await directory(ctx);
  const claimed = [];
  try {
    for (const row of rows) {
      const reservation = slot => receipt(ctx, digest('pending:' + row.key + ':' + slot));
      const slot = Math.floor(now / 60000);
      if (await lstat(reservation(slot - 1)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      })) continue;
      const file = reservation(slot);
      if (!await create(file)) continue;
      const item = {...row, reservation:file};
      claimed.push(item);
      // A caller may still have the snapshot it took just before delivery.
      const sent = await lstat(receipt(ctx, row.key)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (sent) {
        await rm(file, {force:true});
        claimed.pop();
      }
    }
    return claimed;
  } catch (error) {
    await release(claimed);
    throw error;
  }
}

export async function release(claimed) {
  await Promise.all(claimed.map(item => rm(item.reservation, {force:true})));
}
