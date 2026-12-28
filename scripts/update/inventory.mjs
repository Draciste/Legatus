import { createHash } from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { product } from './product.mjs';
import { compare, json, remoteJson, settings, validVersion } from './core.mjs';
const exec = promisify(execFile);
const packageURL = (name) => 'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest';

async function upstream(url, field, valid) {
  try {
    const latest = field(await remoteJson(url));
    if (!valid(latest)) return { latest: null, diagnostic: 'Source did not provide a usable version for this component' };
    return { latest };
  } catch (e) {
    return { latest: null, diagnostic: e.message, ...([403,429].includes(e.status) ? {rateLimited:true, retryAt:e.retryAt} : {}) };
  }
}
async function npmRows(directory, available) {
  const manifest = await json(path.join(directory, 'package.json'));
  const out = [],
    optional = manifest.optionalDependencies ?? {},
    entries = Object.entries({ ...manifest.dependencies, ...optional });
  for (let i = 0; i < entries.length; i += 4) {
    out.push(
      ...(await Promise.all(
        entries.slice(i, i + 4).map(async ([name, wanted]) => {
          const file = path.join(directory, 'node_modules', name, 'package.json');
          let installed;
          try {
            installed = (await json(file, null))?.version ?? null;
          } catch (e) {
            return {
              name,
              owner: 'project lockfile',
              source: file,
              required: !Object.hasOwn(optional, name),
              installed: null,
              wanted,
              latest: null,
              diagnostic: e.message
            };
          }
          const upstream = installed ? await available(packageURL(name), (x) => x.version) : { latest: null };
          return {
            name,
            owner: 'project lockfile',
            source: file,
            required: !Object.hasOwn(optional, name),
            installed,
            wanted,
            ...upstream
          };
        })
      ))
    );
  }
  return out;
}
async function doctorFile(relative) {
  if(process.platform!=='win32'||!path.isAbsolute(process.env.LOCALAPPDATA??''))return null;
  try {
    const file=path.join(process.env.LOCALAPPDATA,'Programs',relative);
    await access(file);
    return file;
  } catch { return null; }
}
export async function selectedCli(){
  return (await doctorFile('OpenAI-CLI/bin/openai.exe'))??binary('openai');
}
export async function selectedCompanion(name){
  if(name!=='codex'&&name!=='tunnel-client')throw Error('Unknown optional client.');
  return binary(name);
}
async function binary(name) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)) {
    const file = path.join(dir, process.platform === 'win32' ? name + '.exe' : name);
    try {
      await access(file);
      return await realpath(file);
    } catch {
      /* try next directory */
    }
  }
  return null;
}
async function output(file, args, probeEnv = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|SystemRoot|WINDIR|HOME|USERPROFILE|TMP|TEMP|LANG|LOCALAPPDATA|XDG_STATE_HOME)$/i.test(k)
    )
  );
  const result = await exec(file, args, {
    timeout: 8000,
    maxBuffer: 16384,
    windowsHide: true,
    env: { ...env, ...probeEnv, OPENAI_CLI_NO_UPDATE_CHECK: '1', OPENAI_CLI_NO_AUTO_UPDATE: '1' }
  });
  return result.stdout.trim();
}
function semver(text) {
  return text?.match(/(?:^|[^0-9])v?(\d+\.\d+\.\d+)(?:$|[^.0-9])/i)?.[1] ?? null;
}
export function versionText(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.+_:-]{0,95}$/.test(value) ? value : null;
}
function hostNewer(latest, installed) {
  const numeric = /^\d{1,8}(?:\.\d{1,8}){1,3}$/;
  if (!numeric.test(latest) || !numeric.test(installed)) return null;
  const a = latest.split('.').map(Number),
    b = installed.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}
// Version distance is context for choosing a check. It cannot grant capabilities,
// change a lock, or turn the absence of an optional component into a failure.
export function versionRelation(actual, reference) {
  const numeric = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){1,3}$/;
  if (typeof actual !== 'string' || typeof reference !== 'string' ||
      !numeric.test(actual) || !numeric.test(reference)) return 'unknown';
  const a = actual.split('.').map(Number), b = reference.split('.').map(Number);
  const i = [0,1,2,3].find(k => (a[k] ?? 0) !== (b[k] ?? 0));
  return i === undefined ? 'same' : ((a[i] ?? 0) > (b[i] ?? 0) ? 'newer-' : 'older-') +
    ['major','minor','patch','build'][i];
}
export function annotateVersions(row) {
  if (row.wanted) {
    row.matchesPin = row.wanted === row.installed;
    row.relativeToPin = versionRelation(row.installed, row.wanted);
    if (row.powerShell) row.powerShell.relativeToPin = versionRelation(row.powerShell.installed, row.wanted);
  }
  if (row.latest) row.relativeToLatest = versionRelation(row.installed, row.latest);
  if (row.host?.latest) row.host.relativeToLatest = versionRelation(row.host.installed, row.host.latest);
  return row;
}
async function npmTool(name, bin, extra = []) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute);
  const candidates = [...extra];
  for (const dir of dirs) {
    const wrapper = path.join(dir, bin + (process.platform === 'win32' ? '.cmd' : ''));
    try {
      await access(wrapper);
    } catch {
      continue;
    }
    candidates.push(path.join(dir, 'node_modules', name), path.join(dir, '../lib/node_modules', name));
  }
  for (const dir of candidates.filter((d) => d && path.isAbsolute(d))) {
    const pkg = await json(path.join(dir, 'package.json'), null);
    if (pkg?.name === name)
      return {
        source: dir,
        installed: pkg.version,
        presence: 'installed',
        owner: 'selected npm installation'
      };
  }
  return null;
}
const host = (name, owner, required) => ({
  name,
  owner,
  required,
  presence: 'host-managed / unknown',
  installed: null,
  latest: null
});
export async function dependencies(ctx, {now = Date.now(), force = false, prior = {}, sources = {}} = {}) {
  async function observe(key, read, valid = () => true) {
    const cached = prior[key];
    if (cached?.until > now && (cached.value?.diagnostic || valid(cached.value?.latest)) && (!force || cached.value?.rateLimited)) {
      sources[key] = cached;
      return cached.value;
    }
    const value = await read();
    if (value.latest) value.upstreamObservedAt = now;
    sources[key] = {value, until: value.diagnostic ? Math.max(now + 3600000, Math.min(now + 7 * 86400000, value.retryAt || 0)) : now + 7 * 86400000};
    return value;
  }
  const available = (url, field, valid = validVersion) => observe(url, () => upstream(url, field, valid), valid);
  const runtime = path.join(ctx.root, product.runtime),
    rows = await npmRows(runtime, available);
  const versions = await available(
    'https://nodejs.org/dist/index.json',
    (data) =>
      data
        .find((x) => x.version.startsWith('v' + process.versions.node.split('.')[0] + '.'))
        ?.version.slice(1) ?? null
  );
  rows.push({
    name: 'Node.js',
    installed: process.versions.node,
    minimum: product.minimum,
    source: process.execPath,
    owner: 'runtime installation channel',
    ...versions
  });
  if (product.name === 'Legatus') {
    for (const [name, repo, req] of [
      ['openai', 'openai/openai-cli', true],
      ['codex-security', 'openai/codex-security', false],
      ['tunnel-client', 'openai/tunnel-client', false]
    ]) {
      const active=name==='openai'?await doctorFile('OpenAI-CLI/bin/openai.exe'):null;
      const pathFile=await binary(name);
      const file=active??pathFile;
      const row = {
        name: name === 'openai' ? 'OpenAI CLI' : name,
        owner: active?'OpenAI-CLI user installation':'selected executable on PATH',
        ...(active && pathFile && active.toLowerCase()!==pathFile.toLowerCase()?{alternateOnPath:pathFile}:{}),
        required: req,
        source: file,
        installed: null,
        latest: null
      };
      if (file) {
        try {
          const banner = await output(file, ['--version']);
          if (name !== 'openai' || /^openai version /i.test(banner)) row.installed = semver(banner);
          else row.diagnostic = 'Another executable named openai; official CLI version unconfirmed';
        } catch (e) {
          row.diagnostic = 'Version unavailable: ' + (e.code ?? 'unknown');
        }
        if (row.installed)
          Object.assign(
            row,
            await available('https://api.github.com/repos/' + repo + '/releases/latest', (r) =>
              semver(r.tag_name)
            )
          );
      } else {
        const pkg = name === 'codex-security' ? await npmTool('@openai/codex-security', name) : null;
        if (pkg)
          Object.assign(row, pkg, await available(packageURL('@openai/codex-security'), (p) => p.version));
        else row.presence = 'not found on PATH; other client or WSL routes may exist';
      }
      rows.push(row);
    }
    const tokenizer=await doctorFile('OpenAI-Tiktoken/.venv/Scripts/python.exe');
    const interpreter =
      process.env.LEGATUS_UPDATE_PYTHON || tokenizer ||
      (await binary(process.platform === 'win32' ? 'python' : 'python3'));
    const py = {
      name: 'tiktoken',
      owner: tokenizer && interpreter===tokenizer?'OpenAI-Tiktoken user installation':'selected Python environment',
      ...(tokenizer && tokenizer!==interpreter?{doctorInterpreter:tokenizer,selection:'explicit-override'}:{}),
      probe: 'isolated distribution metadata, not tokenizer execution',
      doctorScope: process.platform === 'win32' ? 'OpenAI-Tiktoken private venv, cached o200k_base known answer' : 'not probed',
      required: false,
      source: interpreter,
      installed: null,
      latest: null
    };
    if (interpreter && path.isAbsolute(interpreter) && !/\\Microsoft\\WindowsApps\\/i.test(interpreter)) {
      try {
        py.installed =
          (await output(interpreter, [
            '-I',
            '-c',
            "import importlib.metadata as m; print(next((d.version for d in m.distributions(name='tiktoken')), ''))"
          ])) || null;
        if (py.installed)
          Object.assign(py, await available('https://pypi.org/pypi/tiktoken/json', (v) => v.info.version, value => /^\d{1,8}(?:\.\d{1,8}){1,3}(?:(?:a|b|rc|\.post|\.dev)\d+)?$/.test(value ?? '')));
        else py.presence = 'absent in selected environment';
      } catch {
        py.presence = 'interpreter unavailable';
      }
    } else py.presence = 'no selected interpreter';
    rows.push(
      py,
      host('OpenAI Developers / OpenAI Platform', 'Codex plugin manager', true),
      host('Daybreak Defense Factory', 'Codex plugin manager', false),
      host('OpenAI Plugin Eval', 'Codex plugin manager (optional static review)', false)
    );
  } else {
    const { chromeVersion, mediaUpstream } = await import(product.nativeInventory);
    const { resolveMediaTool, installedMediaDirectory, mediaPlatform, mediaBuild } = await import(
      pathToFileURL(path.join(ctx.root, 'tools/media-toolchain.mjs'))
    );
    let feed;
    for (const name of ['ffmpeg', 'ffprobe']) {
      const row = { name, required: true, owner: 'release media toolchain', installed: null, latest: null };
      try {
        row.source = await resolveMediaTool(null, name, runtime);
        if (path.dirname(row.source) !== installedMediaDirectory(runtime))
          row.owner = 'configured external installation';
        row.installed = (await output(row.source, ['-version'])).split(/\r?\n/)[0].slice(0, 200);
        if (row.owner === 'release media toolchain') {
          feed ??= observe('media/' + mediaPlatform + '/' + mediaBuild.archives.map(a => a.sha256).join('-'), () => mediaUpstream(mediaPlatform, mediaBuild).catch(e => ({diagnostic:e.message, rateLimited:[403,429].includes(e.status), retryAt:e.retryAt})));
          Object.assign(row, await feed);
        } else row.availability = 'Compare through the owner of the configured external executable.';
      } catch (e) {
        row.diagnostic = e.code ?? 'version unknown';
      }
      rows.push(row);
    }
    rows.push(
      await chromeVersion(output, available),
      host('Microsoft Playwright Extension', 'selected Chrome profile', true),
      host('uBlock', 'selected browser profile', false)
    );
    const native = host('chrome-devtools-mcp', 'configured MCP host or npm installation', true);
    const candidates = [
      process.env.CHROME_DEVTOOLS_MCP_PACKAGE_DIR,
      path.join(runtime, 'node_modules', 'chrome-devtools-mcp')
    ].filter((s) => s && path.isAbsolute(s));
    const detected = await npmTool('chrome-devtools-mcp', 'chrome-devtools-mcp', candidates);
    if (detected)
      Object.assign(native, detected, await available(packageURL('chrome-devtools-mcp'), (v) => v.version));
    rows.push(native);
  }
  const npmNames = [
    path.join(path.dirname(process.execPath), 'node_modules/npm/package.json'),
    path.join(path.dirname(process.execPath), '../lib/node_modules/npm/package.json'),
    path.join(path.dirname(process.execPath), '../share/nodejs/npm/package.json')
  ];
  const npmRow = host('npm', 'Node.js installation channel', true);
  for (const name of npmNames) {
    const pkg = await json(name, null);
    if (pkg?.name === 'npm') {
      Object.assign(
        npmRow,
        { installed: pkg.version, source: name, presence: 'installed' },
        await available(packageURL('npm'), (p) => p.version)
      );
      break;
    }
  }
  rows.push(npmRow);
  if (product.name === 'Legatus') {
    const shell = await binary('pwsh');
    const row = {
      name: 'PowerShell',
      source: shell,
      installed: null,
      latest: null,
      required: false,
      owner: 'OS package manager'
    };
    if (shell) {
      try {
        row.installed = semver(await output(shell, ['--version']));
      } catch {
        row.diagnostic = 'Cannot read PowerShell version';
      }
      const state = process.env.LEGATUS_STATE_DIR;
      try {
        const selected = JSON.parse(await output(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & $env:LEGATUS_SELECTOR -ManifestDirectory $env:LEGATUS_MANIFEST -ResolveSelected | ConvertTo-Json -Compress'],
        { LEGATUS_SELECTOR: path.join(ctx.root, 'scripts', 'Get-OpenAiRuntime.ps1'), LEGATUS_MANIFEST: runtime,
          ...(state ? { LEGATUS_STATE_DIR: state } : {}) }));
        if (!path.isAbsolute(selected.Runtime)) throw Error('SDK selector returned no path');
        const packages = await npmRows(selected.Runtime, async () => ({ latest: null }));
        for (const sdk of rows.filter(dep => dep.owner === 'project lockfile')) {
          const observed = packages.find(dep => dep.name === sdk.name);
          sdk.powerShell = { state: observed?.installed ? 'observed' : 'missing', source: observed?.source ?? null,
            installed: observed?.installed ?? null, matchesPin: sdk.wanted === observed?.installed };
        }
      } catch {
        for (const sdk of rows.filter(dep => dep.owner === 'project lockfile')) {
          sdk.powerShell = { state: 'selection-unverified', installed: null, matchesPin: null };
        }
      }
      Object.assign(
        row,
        await available('https://api.github.com/repos/PowerShell/PowerShell/releases/latest', (r) =>
          semver(r.tag_name)
        )
      );
    } else row.presence = 'absent on PATH';
    rows.push(row);
  }
  const supplied = (await settings(ctx)).inventory;
  if (supplied) applyHostInventory(rows, await json(supplied), supplied, now);
  for (const row of rows) {
    row.localObservedAt = now;
    if (validVersion(row.latest) && validVersion(row.installed))
      row.newer = compare(row.latest, row.installed) > 0;
    annotateVersions(row);
  }
  return rows;
}

// This module also runs in the standalone updater, outside the installed SDK.
export const inventoryNames = product.name === 'Legatus'
  ? ['OpenAI Developers / OpenAI Platform', 'Daybreak Defense Factory', 'OpenAI Plugin Eval',
    'OpenAI CLI', 'codex-security', 'tunnel-client', 'PowerShell', 'tiktoken', 'npm']
  : ['Microsoft Playwright Extension', 'uBlock', 'chrome-devtools-mcp', 'npm'];
export const inventorySource = file => file ? createHash('sha256').update(file).digest('hex') : null;

export function hostFreshness(value, now = Date.now()) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value))
    return 'invalid';
  const date = value.slice(0, 10);
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp) || new Date(date).toISOString().slice(0, 10) !== date || stamp > now + 300000)
    return 'invalid';
  return now - stamp >= 7 * 86400000 ? 'stale' : 'fresh';
}

export function applyHostInventory(rows, snapshot, supplied, now = Date.now()) {
  if (
    !Array.isArray(snapshot?.components) ||
    snapshot.components.length > 128 ||
    hostFreshness(snapshot.observedAt, now) === 'invalid'
  )
    throw Error('Invalid host inventory. Supply a zoned observedAt in the past and a components array.');
  const seen = new Set();
  for (const entry of snapshot.components) {
    if (!entry || typeof entry.name !== 'string' || seen.has(entry.name))
      throw Error('Invalid or duplicate host inventory component');
    seen.add(entry.name);
    const row = rows.find((r) => r.name === entry.name);
    if (!row || row.owner === 'project lockfile' || row.name === 'Node.js')
      throw Error('Unsupported inventory name. Use: ' + inventoryNames.join(', '));
    if (entry.present !== true && entry.present !== false)
      throw Error('Host inventory needs an explicit present boolean');
    // Keep direct observations; the host can use a different profile or installation.
    row.host = {
      observedAt: snapshot.observedAt,
      sourceId: inventorySource(supplied),
      present: entry.present,
      installed: entry.present ? versionText(entry.installed) : null,
      latest: entry.present ? versionText(entry.latest) : null
    };
    if (row.host.installed && row.host.latest)
      row.host.newer = hostNewer(row.host.latest, row.host.installed);
  }
}
