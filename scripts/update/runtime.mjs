// Process evidence is independent of cached release metadata, PATH and access to a service.
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import { realpath } from 'node:fs/promises';
import { compare, digest, isCurrentVerifier, json, metadataBytes, validVersion } from './core.mjs';
import { product } from './product.mjs';

export function nodeSupport(v = process.versions.node) {
  const applies = (a,b,c,upper = false) => validVersion(v) &&
    ((v.startsWith('22.') && compare(v,a) >= 0) || (v.startsWith('24.') && compare(v,b) >= 0) ||
     (compare(v,c) >= 0 && (!upper || v.startsWith('26.'))));
  return {
    core: validVersion(v) && compare(v,product.minimum) >= 0,
    verifier: isCurrentVerifier(v),
    npm11: validVersion(v) && ((v.startsWith('20.') && compare(v,'20.17.0')>=0) || compare(v,'22.9.0') >= 0),
    npm12: applies('22.22.2','24.15.0','26.0.0'),
    inspector221: applies('22.23.4','24.22.1','26.12.1'),
    codexSecurity017: applies('22.22.2','24.15.0','26.0.0',true),
    windowsIdentity: 'Test this process on the destination volume. A version cannot prove identity.'
  };
}
export function localProcess() {
  const {node,uv,icu,tz} = process.versions;
  return {pid:process.pid,node,libuv:uv,icu,zoneData:tz,platform:process.platform,
    arch:process.arch,executable:process.execPath, support:nodeSupport(node)};
}

// Observe the entry and key inputs at connection start. This is a drift check,
// not a substitute for checking every file against a qualified release.
export async function capture(root) {
  root = await realpath(root);
  const scope = [product.meta, product.mcp, product.cli, 'scripts/openai-workbench.mjs',
    'scripts/update/cli.mjs','scripts/update/runtime.mjs',product.runtime+'/package.json',
    product.runtime+'/package-lock.json','scripts/tokenizer-files.json','scripts/portable-media-lock.json','scripts/portable-media.mjs','scripts/portable-media-child.mjs'];
  const files = Object.fromEntries(await Promise.all(scope.map(async key => {
    try { return [key,digest(await metadataBytes(path.join(root,key)))]; }
    catch { return [key,null]; }
  })));
  return {root,at:Date.now(),files};
}

export async function clientObservation(root, version, selection, reconnectRequired, before) {
  const result={pid:process.pid, version, reconnectRequired, root, selection,
    process:localProcess(), scope: before?'responding-mcp':'current-process',
    otherConnections:'unverified'};
  if (!before) return result;
  const after = await capture(root);
  const names = Object.keys(after.files);
  const unreadable = names.filter(name=>!after.files[name] || !before.files[name]);
  const changed = names.filter(name=>before.files[name] && after.files[name] && before.files[name]!==after.files[name]);
  const relocated = path.relative(before.root,after.root)!=='';
  result.drift = {compared:names.length-unreadable.length,changed,unreadable,relocated,
    startedAt:before.at, inspectedAt:after.at,
    state:changed.length||relocated?'changed':unreadable.length?'unverified':'unchanged'};
  if (result.drift.state==='changed') result.reconnectRequired=true;
  result.next = unreadable.length ? 'verify-installation-before-reconnect' :
    result.reconnectRequired ? 'reconnect-client-and-check-process' :
    selection==='no-active-release' ? 'finish-installation' : 'no-drift-observed';
  return result;
}

const ownerRoles = new Map([
  ['Node.js',['core','CLI, MCP and local workbench']],
  ['npm',['installation','locked installation, repair and updater preparation']],
  ['OpenAI CLI',['codex-profile','official CLI diagnostics, commands and CLI token count']],
  ['OpenAI Developers / OpenAI Platform',['codex-profile','connected account and project views']],
  ['PowerShell',['feature','PowerShell entry points and local queue']],
  ['Python',['feature','interpreter selected for the primary local tokenizer']],
  ['tiktoken',['feature','preferred offline token count with matching cached data']],
  ['FFmpeg',['feature','native audio.verify decoding']],
  ['@ffmpeg/core',['core','portable FFmpeg and ffprobe']],
  ['ffmpeg.wasm engine',['core','embedded FFmpeg patch line']],
  ['mediabunny',['core','independent media metadata and WAV PCM']],
  ['Codex CLI',['feature','separate Codex CLI workflows and diagnostics']],
  ['codex-security',['feature','Codex Security CLI, separate from the hosted service and GitHub Action']],
  ['tunnel-client',['feature','local tunnel client']],
  ['OpenAI Plugin Eval',['feature','optional static review']],
  ['Daybreak Defense Factory',['feature','connected hosted workflow']],
  ['openai',['core','OpenAI SDK transport']],
  ['saxes',['core','SVG XML validation']],
  ['ajv',['core','JSON Schema validation']],
  ['gpt-tokenizer',['core','required backup for offline token counting']]
]);
export function describe(row) {
  const [scope,purpose] = ownerRoles.get(row.name) ?? ['feature','selected integration'];
  row.scope=scope;
  row.purpose??=purpose;
  if (row.installed && (!row.presence || row.presence==='host-managed / unknown')) row.presence='installed';
  row.observation = row.wanted ? !row.installed ? row.diagnostic?'unverified':'missing' :
    row.wanted===row.installed?'version-matches':'different-version'
    : row.installed?'version-observed':row.presence==='installed'?'version-unverified':
    row.diagnostic?'unverified':row.host?.present && row.host.freshness==='fresh'?'reported-only':'not-observed';
  if (row.name==='Node.js') {
    row.required=true;
    row.meetsMinimum=nodeSupport(row.installed).core;
  }
  if (row.name==='npm') {
    const support=nodeSupport();
    const available=v=>!validVersion(v)?null:v.startsWith('11.')?support.npm11:
      v.startsWith('12.')?support.npm12:null;
    row.activeNodeSupport={installed:Object.hasOwn(row,'engineSupport')?row.engineSupport:available(row.installed),
      latest:available(row.latest)};
    if(row.activeNodeSupport.latest===false) row.guidance='Update Node.js through its owner before changing npm.';
  }
  if (row.name==='PowerShell') {
    row.launcherMinimum=process.platform==='win32'?'7.2.0':'7.4.0';
    row.meetsLauncherMinimum=validVersion(row.installed)?compare(row.installed,row.launcherMinimum)>=0:null;
    row.guidance='Use a supported patched line such as 7.6 LTS. The newest stable release can belong to another channel.';
  }
  if (row.name==='codex-security') row.platformNote=process.platform==='win32'
    ? 'A Windows executable or package does not establish support. Inspect WSL separately when used.'
    : 'Assess platform and access separately.';
  return row;
}

export async function inspectRuntime(ctx, rows) {
  const runtime = path.join(ctx.root,product.runtime);
  const components = rows.filter(r=>r.scope==='core' || r.scope==='codex-profile' || r.scope==='installation');
  const locks = [];
  const pins=await json(path.join(ctx.root,product.updater,'verifier-files.json')).catch(()=>null);
  const roots={'runtime':'runtime','verifier':'libraries','portable-verifier-node':'node'};
  for (const [where,dir] of [['runtime',runtime],['verifier',path.join(ctx.root,product.updater)],
            ['portable-verifier-node',path.join(ctx.root,product.updater,'portable-node')]]) {
    try {
      const file=path.join(dir,'package-lock.json');
      const lockBytes=await metadataBytes(file), lock=JSON.parse(lockBytes.toString('utf8'));
      const bytes=await metadataBytes(path.join(dir,'package.json'));
      const manifest=JSON.parse(bytes.toString('utf8')), expectedPin=pins?.[roots[where]];
      const target = process.platform==='win32'?'win':process.platform;
      const packages=Object.entries({...manifest.dependencies,...manifest.optionalDependencies}).map(([name,version])=>{
        const entry=lock.packages?.['node_modules/'+name];
        const pin=(lock.packages?.['']?.dependencies??{})[name]??lock.packages?.['']?.optionalDependencies?.[name];
        const selected=where!=='portable-verifier-node' || name.endsWith('-'+target+'-'+process.arch);
        return {name,version,selected,consistent:pin===version&&entry?.version===version&&/^sha512-[\w+/=]+$/.test(entry.integrity)};
      });
      const expected=Object.keys({...lock.packages?.['']?.dependencies,...lock.packages?.['']?.optionalDependencies});
      const verified=expectedPin?.manifest===digest(bytes) && expectedPin?.lock===digest(lockBytes);
      const consistent=verified && packages.length>0&&expected.length===packages.length&&packages.every(x=>x.consistent&&expected.includes(x.name));
      locks.push({where,file,sha256:digest(lockBytes),packages,
        manifestSha256:digest(bytes),matchesReviewedPins:verified,
        state:consistent?'pins-consistent':'repair'});
    } catch { locks.push({where,state:'unverified'}); }
  }
  const action = ({name,scope,observation,required,host,installed,meetsMinimum,activeNodeSupport})=> {
    if(meetsMinimum===false || activeNodeSupport?.installed===false) return {name,action:'select-compatible-runtime'};
    if (scope==='core' && !['version-matches','version-observed'].includes(observation))
      return {name,action:'verify-selected-runtime-and-repair-if-incomplete'};
    if (required && !installed && host) {
      if (host.freshness!=='fresh') return {name,action:'refresh-host-observation'};
      if (host.present && host.agentSignal==='reported-unavailable') return {name,action:'check-agent-exposure'};
      if (host.present || host.agentSignal==='reported-available') return {name,action:'verify-host-selection'};
    }
    if (required&&!installed) return {name,action:'check-owner-installation'};
    return null;
  };
  const next=components.map(action).filter(Boolean);
  if(rows.some(row=>row.name==='FFmpeg'&&row.evidence?.pair?.state==='unverified'))
    next.push({name:'FFmpeg',action:'check-selected-ffprobe'});
  let installedTree;
  try {
    const {inspectSdk}=await import('./verifier-cache.mjs');
    installedTree=await inspectSdk(runtime);
  } catch(error) {
    installedTree={state:'unverified',reason:error.code??'RUNTIME_CONTENT_UNAVAILABLE'};
    next.push({name:'runtime',action:'verify-selected-runtime-and-repair-if-incomplete'});
  }
  for(const lock of locks) if(lock.state!=='pins-consistent') next.push({name:lock.where,action:'verify-lock-files'});
  return {
    product:product.name,installed:ctx.local,owner:ctx.ownership,root:ctx.root,
    observedAt:new Date().toISOString(),process:localProcess(),scope:'fresh-local-inventory',
    locks,installedTree,dependencies:rows,next,
    account:{authentication:'unverified',permission:'unverified',credits:'unknown',requestSent:false},
    verification:'Use doctor and qualify for loaded modules. Check update_status in the actual MCP connection after a switch.'
  };
}

export const npmHostSource=fileURLToPath(new URL(path.basename(path.dirname(fileURLToPath(import.meta.url)))==='bootstrap' ?
  './npm-host.mjs' : '../npm-host.mjs', import.meta.url));

export async function npmSupport(range) {
  const {supports}=await import(pathToFileURL(npmHostSource).href);
  return supports(range,process.versions.node);
}

export async function npmScript() {
  const {packages,searchDirs,supports}=await import(pathToFileURL(npmHostSource).href);
  let first;
  for await (const pkg of packages(searchDirs())){
    if(supports(pkg.engine,process.versions.node)===true)return pkg.script;
    first??=pkg;
  }
  if(first)return first.script;
  throw Error('Cannot locate npm-cli.js for the installed Node.js. Install npm using the same runtime channel.');
}
