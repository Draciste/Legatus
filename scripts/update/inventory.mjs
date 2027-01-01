import { createHash } from 'node:crypto';
import path from 'node:path';
import {portableRows,includesPortable} from './portable.mjs';
import {tmpdir} from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describe, npmScript, npmSupport } from './runtime.mjs';
import { product } from './product.mjs';
import { compare, digest, json, remoteJson, settings, validVersion } from './core.mjs';
const exec = promisify(execFile);
const packageURL = (name) => 'https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest';

const npmLatest = name => data => data?.name===name ? data.version : null;
const pythonReleases='https://www.python.org/api/v2/downloads/release/?is_published=true&pre_release=false';

export function stableLine(installed,kind) {
  const match=typeof installed==='string' && /^(\d+)\.(\d+)\.\d+(?:-[A-Za-z0-9.-]+)?$/.exec(installed);
  const prefix=match && match[1]+'.'+(kind==='python'?match[2]+'.':'');
  return v=>Boolean(prefix && validVersion(v) && v.startsWith(prefix));
}

export function lineVersion(data,installed,kind,platform=process.platform,arch=process.arch) {
  if(!Array.isArray(data)||!['node','python'].includes(kind))return null;
  const line=stableLine(installed,kind);
  const archive={win32:'win-'+arch+'-zip',darwin:'osx-'+arch+'-tar',linux:'linux-'+arch}[platform];
  let newest=null;
  for(const entry of data) {
    if(!entry)continue;
    let version;
    if(kind==='node'){
      if(typeof entry.version!=='string'||!entry.version.startsWith('v')||
          archive&&(!Array.isArray(entry.files)||!entry.files.includes(archive))) continue;
      version=entry.version.slice(1);
    }else{
      if(entry.is_published!==true||entry.pre_release!==false||entry.version!==3||
          typeof entry.name!=='string'||!entry.name.startsWith('Python '))continue;
      version=entry.name.slice(7);
    }
    if(line(version) && (!newest||compare(version,newest)>0))newest=version;
  }
  return newest;
}

export function stableRelease(release) {
  if (release?.prerelease !== false || release?.draft !== false ||
      typeof release.tag_name !== 'string') return null;
  const version=release.tag_name.replace(/^v/,'');
  return validVersion(version)?version:null;
}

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
            const pkg=await json(file,null);
            if(pkg && (pkg.name!==name || !versionText(pkg.version) ||
               path.relative(path.dirname(file),await realpath(path.dirname(file))) ||
               path.relative(file,await realpath(file)))) throw Error('Package location or identity differs from the runtime lock.');
            installed = pkg?.version ?? null;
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
          const upstream = installed ? await available(packageURL(name), npmLatest(name)) : { latest: null };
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
// Keep a venv's symlink path. Resolving bin/python3 to the base interpreter
// can select a different installation even with an otherwise correct PATH.
export async function selectedPython() {
  const preferred=await doctorFile('OpenAI-Tiktoken/.venv/Scripts/python.exe');
  const override=process.env.LEGATUS_UPDATE_PYTHON;
  const interpreter=override || preferred ||
    (await binary(process.platform==='win32'?'python':'python3',false));
  const selected=override?'explicit':preferred?'user-venv':'PATH';
  const fallback=preferred ? path.resolve(path.dirname(preferred),'../../encodings') : path.join(tmpdir(),'data-gym-cache');
  const cache=process.env.TIKTOKEN_CACHE_DIR ?? process.env.DATA_GYM_CACHE_DIR ?? fallback;
  const valid=p=>Boolean(p&&path.isAbsolute(p)&&
    (process.platform!=='win32' || /^[A-Za-z]:[\\/]/.test(p) && !/\\Microsoft\\WindowsApps\\/i.test(p)));
  return {interpreter:valid(interpreter)?interpreter:null,preferred,selected,cache:valid(cache)?cache:null};
}
async function binary(name,resolve = true) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)) {
    const file = path.join(dir, process.platform === 'win32' ? name + '.exe' : name);
    try {
      await access(file,constants.X_OK);
      if(!(await stat(file)).isFile())continue;
      return resolve ? await realpath(file) : file;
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
    const pkg = await json(path.join(dir, 'package.json'), null).catch(()=>null);
    if (pkg?.name === name && versionText(pkg.version))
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
// A shared maintenance directory can outlive a release or a user's
// explicit selections. Bind observations to their inputs, not to the cache
// file. Do not copy paths, credentials or other environment values into keys.
const targetKey=(...values)=>digest(JSON.stringify(values));
export function inventoryBasis(ctx) {
  const env=process.env;
  const key=(...keys)=>targetKey(...keys.map(k=>env[k]));
  return {
    release:targetKey(product.name,ctx.local,process.platform,process.arch),
    runtime:targetKey(process.version,process.execPath),
    search:key('PATH','PATHEXT','LOCALAPPDATA','HOME','USERPROFILE'),
    media:key('LEGATUS_FFMPEG_EXECUTABLE','LEGATUS_FFMPEG_SHA256','LEGATUS_FFPROBE_EXECUTABLE','LEGATUS_FFPROBE_SHA256'),
    python:key('LEGATUS_UPDATE_PYTHON','TIKTOKEN_CACHE_DIR','DATA_GYM_CACHE_DIR'),
    sdk:key('LEGATUS_STATE_DIR','LEGATUS_NODE_EXECUTABLE')
  };
}
export function reconcileInventory(section,ctx) {
  if(!Array.isArray(section?.value))return;
  const old=section.basis;
  // A full pre-binding inventory is not evidence for the active version.
  if(!old && !section.value.some(row=>row.name==='Node.js'&&row.owner==='runtime installation channel'))return;
  const key=inventoryBasis(ctx);
  const release=old?.release!==key.release;
  const runtime=old?.runtime!==key.runtime;
  const search=old?.search!==key.search;
  section.value=section.value.map(row=>{
    const name=row.name;
    const stale=release || (runtime && ['Node.js','npm'].includes(name)) ||
      ((old?.media!==key.media || search) && name==='FFmpeg') ||
      ((old?.python!==key.python || search) && ['Python','tiktoken'].includes(name)) ||
      ((old?.sdk!==key.sdk || search || runtime) && name==='openai') ||
      (search && ['OpenAI CLI','Codex CLI','codex-security','tunnel-client','npm','PowerShell'].includes(name));
    if(!stale)return row;
    section.at=0;
    // A configured host's timestamped report has its own freshness rules.
    return {name,owner:'pending selection check',required:row.required,scope:row.scope,
      ...(row.host?{host:row.host}:{}),
      installed:null,latest:null,observation:'unverified',selectionChanged:true,
      diagnostic:'Dependency selection changed. Refresh dependencies.'};
  });
  if(includesPortable(ctx.local)&&!section.value.some(row=>row.owner==='shared media pack')){
    section.at=0;
    for(const name of ['@ffmpeg/core','mediabunny','ffmpeg.wasm engine']){
      if(!section.value.some(row=>row.name===name))
        section.value.push({name,owner:'shared media pack',required:true,installed:null,latest:null,
          observation:'unverified',verification:'unverified',selectionChanged:true,
          diagnostic:'Shared media selection changed. Refresh dependencies.'});
    }
  }
}

export async function dependencies(ctx, {now = Date.now(), force = false, prior = {}, sources = {}, offline=false} = {}) {
  async function observe(key, read, valid = () => true) {
    if (offline) return {latest:null};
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
  rows.push(...await portableRows(ctx.root, available));
  const versions = await available(
    'https://nodejs.org/dist/index.json',
    data=>lineVersion(data,process.versions.node,'node'),
    stableLine(process.versions.node,'node')
  );
  rows.push({
    name: 'Node.js',
    installed: process.versions.node, libuv:process.versions.uv, platform:process.platform, arch:process.arch,
    minimum: product.minimum,
    source: process.execPath,
    owner: 'runtime installation channel', reference:'stable releases in the active major and archive family',
    ...versions
  });
  if (product.name === 'Legatus') {
    for (const [name, repo, req] of [
      ['openai', 'openai/openai-cli', true],
      ['codex', null, false],
      ['codex-security', null, false],
      ['tunnel-client', 'openai/tunnel-client', false]
    ]) {
      const active=name==='openai'?await doctorFile('OpenAI-CLI/bin/openai.exe'):null;
      const pathFile=await binary(name);
      const file=active??pathFile;
      const row = {
        name: name === 'openai' ? 'OpenAI CLI' : name==='codex'?'Codex CLI':name,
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
          const pattern = name==='openai' ? /^openai version (\d+\.\d+\.\d+)$/i
            : name==='codex' ? /^codex-cli (\d+\.\d+\.\d+(?:-[\w.-]+)?)$/
            : name==='codex-security' ? /^(?:codex-security(?: version)? )?v?(\d+\.\d+\.\d+)$/i
            : /^(?:tunnel-client(?: version)? )?v?(\d+\.\d+\.\d+)(?:\s+\([^)]+\))?$/i;
          row.installed = banner.match(pattern)?.[1]??null;
          if (!row.installed) row.diagnostic = 'Unrecognized '+name+' version banner. Check the selected executable.';
        } catch (e) {
          row.diagnostic = 'Version unavailable: ' + (e.code ?? 'unknown');
        }
        if (row.installed)
          Object.assign(
            row,
            !repo ? await available(packageURL('@openai/'+name), npmLatest('@openai/'+name)) :
            await available('https://api.github.com/repos/' + repo + '/releases/latest', stableRelease)
          );
      } else {
        const pkg = !repo ? await npmTool('@openai/'+name, name) : null;
        if (pkg)
          Object.assign(row, pkg, {probe:'package metadata only'}, await available(packageURL('@openai/'+name), npmLatest('@openai/'+name)));
        else row.presence = 'not found on PATH; other client or WSL routes may exist';
      }
      rows.push(row);
    }
    // A background check can inspect the resolved file. Run a known input
    // only on explicit refresh or with a matching user-specified file digest.
    const {decoderInfo}=await import('./audio-decoder.mjs');
    const info=await decoderInfo({probe:force});
    const media={...host('FFmpeg','host media installation',false),
      source:info.source??null, installed:info.version??null, presence:info.state,
      evidence:info, purpose:'audio.verify with decode enabled', maintenance:'host package manager'};
    if(info.state==='verified-sample' && info.version && /-(?:essentials|full)_build-www\.gyan\.dev$/.test(info.build)){
      media.versionFamily='Gyan stable Windows';
      Object.assign(media,await available('https://api.github.com/repos/GyanD/codexffmpeg/releases/latest',
        r=>!r.draft&&!r.prerelease&&/^v?\d{1,6}\.\d{1,6}(?:\.\d{1,6})?$/.test(r.tag_name)
          ? r.tag_name.replace(/^v/,'') : null, v=>typeof v==='string'&&/^\d{1,6}\.\d{1,6}(?:\.\d{1,6})?$/.test(v)));
    }
    rows.push(media);
    const {interpreter,preferred:tokenizer,selected}=await selectedPython();
    const python={...host('Python','selected Python environment',false),source:interpreter,selection:selected};
    const py = {
      name: 'tiktoken', selection: selected,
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
        const result = JSON.parse(await output(interpreter, ['-I','-B','-c',
          'import importlib.metadata as m,json,sys,sysconfig; d=next(iter(m.distributions(name="tiktoken")),None); '+
          'print(json.dumps(dict(program=sys.executable,platform=sysconfig.get_platform(),implementation=sys.implementation.name,version=".".join(map(str,sys.version_info[:3])), '+
          'release=sys.version_info.releaselevel,tiktoken=d.version if d else None,package=str(d.locate_file("tiktoken")) if d else None)))']));
        if(!validVersion(result.version)||!path.isAbsolute(result.program)) throw Error('Invalid interpreter evidence');
        Object.assign(python,{installed:result.version, executable:result.program, platform:result.platform, channel:result.release,
          implementation:result.implementation});
        if(result.implementation==='cpython' && result.release==='final')
          Object.assign(python,{reference:'published CPython source releases in the selected minor line, check the installation owner for builds'},
            await available(pythonReleases, data=>lineVersion(data,python.installed,'python'),stableLine(python.installed,'python')));
        py.installed = versionText(result.tiktoken);
        py.package = py.installed?result.package:null;
        if (py.installed)
          Object.assign(py, await available('https://pypi.org/pypi/tiktoken/json', (v) => v.info?.name==='tiktoken'?v.info.version:null, value => /^\d{1,8}(?:\.\d{1,8}){1,3}(?:(?:a|b|rc|\.post|\.dev)\d+)?$/.test(value ?? '')));
        else py.presence = 'absent in selected environment';
      } catch {
        python.presence = py.presence = 'interpreter unavailable';
      }
    } else py.presence = 'no selected interpreter';
    // Describe the tested wheel gap without inferring the interpreter's architecture from Node.
    if(python.platform==='win-arm64'||(!python.platform&&process.platform==='win32'&&process.arch==='arm64')){
      py.platformNote='tiktoken 0.14.0 has no win_arm64 wheel on PyPI. Check the selected interpreter and current wheels. A working local build remains usable.';
    }
    if(!py.installed || py.platformNote)
      py.alternatives='tokens.local uses required gpt-tokenizer when necessary. cli.tokens is separate for matching encodings up to 1 MiB.';
    rows.push(
      python, py,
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
  const npmRow = host('npm', 'Node.js installation channel', true);
  try {
    const script=await npmScript(), name=path.resolve(path.dirname(script),'../package.json');
    const pkg=await json(name);
    if(pkg?.name!=='npm' || !validVersion(pkg.version)) throw Error('Unexpected npm package.');
    Object.assign(npmRow,{installed:pkg.version,source:name,script,presence:'installed',engine:pkg.engines?.node,
      engineSupport:await npmSupport(pkg.engines?.node)},
      await available(packageURL('npm'), npmLatest('npm')));
  } catch { npmRow.presence='No usable npm-cli.js and version metadata in the selected locations.'; }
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
        const observed=JSON.parse(await output(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',
          '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); @{version=$PSVersionTable.PSVersion.ToString();'+
          'edition=$PSVersionTable.PSEdition;executable=[Environment]::ProcessPath} | ConvertTo-Json -Compress']));
        if(observed.edition!=='Core' || !path.isAbsolute(observed.executable) || !versionText(observed.version))
          throw Error('Insufficient PowerShell evidence.');
        Object.assign(row,{installed:observed.version,edition:observed.edition,executable:observed.executable});
      } catch {
        row.diagnostic = 'Cannot read PowerShell version';
      }
      const state = process.env.LEGATUS_STATE_DIR;
      try {
        const selected = JSON.parse(await output(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference="Stop";'+
          '$s=& $env:LEGATUS_SELECTOR -ManifestDirectory $env:LEGATUS_MANIFEST -ResolveSelected; '+
          '. (Join-Path (Split-Path -LiteralPath $env:LEGATUS_SELECTOR) OpenAiPlatform.ps1);'+
          '@{Runtime=$s.Runtime;Node=(Get-LegatusNode)} | ConvertTo-Json -Compress'],
        { LEGATUS_SELECTOR: path.join(ctx.root, 'scripts', 'Get-OpenAiRuntime.ps1'), LEGATUS_MANIFEST: runtime,
          ...(process.env.LEGATUS_NODE_EXECUTABLE ? {LEGATUS_NODE_EXECUTABLE:process.env.LEGATUS_NODE_EXECUTABLE}:{}),
          ...(state ? { LEGATUS_STATE_DIR: state } : {}) }));
        if (!path.isAbsolute(selected.Runtime)) throw Error('SDK selector returned no path');
        row.sdkRoot=selected.Runtime;
        row.selectedNode=selected.Node;
        if(offline && path.isAbsolute(selected.Node)) {
          try {
            const actual=JSON.parse(await output(selected.Node,['-p',
              'JSON.stringify({node:process.versions.node,libuv:process.versions.uv,executable:process.execPath,arch:process.arch})']));
            if(!validVersion(actual.node)||!path.isAbsolute(actual.executable))throw Error('Insufficient node evidence.');
            row.nodeProbe={...actual,state:'observed',sameExecutable:!path.relative(actual.executable,process.execPath)};
          } catch { row.nodeProbe={state:'unverified'}; }
        }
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
        await available('https://api.github.com/repos/PowerShell/PowerShell/releases/latest', stableRelease)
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
    describe(row);
  }
  return rows;
}

// This module also runs in the standalone updater, outside the installed SDK.
export const inventoryNames = product.name === 'Legatus'
  ? ['OpenAI Developers / OpenAI Platform', 'Daybreak Defense Factory', 'OpenAI Plugin Eval',
    'OpenAI CLI', 'Codex CLI', 'codex-security', 'tunnel-client', 'PowerShell', 'Python', 'tiktoken', 'npm', 'FFmpeg']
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

// A host report can describe a connected agent separately from a local
// installation. It never authenticates an account or authorizes a request.
export function hostObservation(host, now = Date.now()) {
  const freshness = hostFreshness(host.observedAt, now);
  const agentSignal = freshness !== 'fresh' || typeof host.agentAvailable !== 'boolean'
    ? 'unknown' : host.agentAvailable ? 'reported-available' : 'reported-unavailable';
  return { ...host, freshness, agentSignal };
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
    if (!row || row.owner === 'project lockfile' || row.owner === 'shared media pack' || row.name === 'Node.js')
      throw Error('Unsupported inventory name. Use: ' + inventoryNames.join(', '));
    if (entry.present !== true && entry.present !== false)
      throw Error('Host inventory needs an explicit present boolean');
    // Keep direct observations; the host can use a different profile or installation.
    if (Object.hasOwn(entry,'agentAvailable') && typeof entry.agentAvailable !== 'boolean')
      throw Error('Host inventory agentAvailable must be a boolean when supplied');
    row.host = hostObservation({
      observedAt: snapshot.observedAt,
      ...(Object.hasOwn(entry,'agentAvailable') && {agentAvailable: entry.agentAvailable}),
      sourceId: inventorySource(supplied),
      present: entry.present,
      installed: entry.present ? versionText(entry.installed) : null,
      latest: entry.present ? versionText(entry.latest) : null
    }, now);
    if (row.host.installed && row.host.latest)
      row.host.newer = hostNewer(row.host.latest, row.host.installed);
  }
}
