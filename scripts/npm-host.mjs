// Installer-only selection. Do not execute npm or any alternate Node on passive inventory.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {realpath,readFile,stat} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const stable=v=>typeof v==='string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(v);
const minimum=(v,floor)=>{
  const left=v.split('.').map(Number), right=floor.split('.').map(Number);
  for(let i=0;i<3;i++) if(left[i]!==right[i])return left[i]>right[i];
  return true;
};
// npm 10 through 12 publish disjunctions of caret ranges and lower bounds.
// An unfamiliar range is an unknown constraint, not proof of compatibility.
export function supports(engine,v) {
  if(typeof engine!=='string'||!stable(v))return null;
  let unknown=false;
  for(const entry of engine.split('||')){
    const parts=/^(\^|>=)\s*(\S+)$/.exec(entry.trim());
    if(!parts||!stable(parts[2])||parts[2].startsWith('0.')){unknown=true;continue;}
    if(minimum(v,parts[2])&&(parts[1]==='>='||v.split('.')[0]===parts[2].split('.')[0]))return true;
  }
  return unknown?null:false;
}

export async function* packages(dirs) {
  const seen=new Set();
  for(const dir of dirs){
    if(!path.isAbsolute(dir))continue;
    const paths=[
      'node_modules/npm/bin/npm-cli.js','../lib/node_modules/npm/bin/npm-cli.js',
      '../share/nodejs/npm/bin/npm-cli.js',...(process.platform==='win32'?[]:['npm'])
    ];
    for(const name of paths) {
      try {
        const script=await realpath(path.join(dir,name));
        if(seen.has(script)||path.basename(script)!=='npm-cli.js'||!(await stat(script)).isFile())continue;
        const source=path.resolve(path.dirname(script),'../package.json');
        const info=await stat(source);
        if(!info.isFile()||info.size>1024*1024)continue;
        const pkg=JSON.parse(await readFile(source,'utf8'));
        if(pkg.name!=='npm'||!stable(pkg.version))continue;
        seen.add(script);
        yield {script,source,dir,version:pkg.version,engine:pkg.engines?.node??null};
      }catch{ /* Try the next package location. */ }
    }
  }
}

function environment() {
  return Object.fromEntries(Object.entries(process.env).filter(([name])=>
    /^(?:SYSTEMROOT|WINDIR|COMSPEC|PATH|PATHEXT|HOME|USERPROFILE|LANG|TEMP|TMP|TMPDIR|LOCALAPPDATA|APPDATA)$/i.test(name)));
}
const nodeInfo='JSON.stringify({name:process.release.name,version:process.versions.node,'+
  'arch:process.arch,os:process.platform,file:process.execPath})';

async function observe(node) {
  const file=await realpath(node);
  if(file===await realpath(process.execPath))return {node:file,version:process.versions.node};
  const {stdout}=await exec(file,['-p',nodeInfo],{timeout:10000,env:environment(),windowsHide:true,maxBuffer:16384});
  const result=JSON.parse(stdout);
  if(result.name!=='node'||result.os!==process.platform||result.arch!==process.arch||
      !stable(result.version)||!minimum(result.version,'22.0.0')||file!==await realpath(result.file))
    throw Error('Incompatible installer host');
  return {node:file,version:result.version};
}

export const searchDirs=(node=process.execPath)=>[...new Set([path.dirname(node),path.dirname(process.execPath),
  ...(process.env.PATH??'').split(path.delimiter).filter(path.isAbsolute)])];

export async function chooseNpm(preferred=process.execPath,dirs=searchDirs(preferred)) {
  const runtime=await observe(preferred);
  const seen=[];
  let unknown=null;
  for await (const candidate of packages(dirs)){
    const state=supports(candidate.engine,runtime.version);
    if(state===true)return {...candidate,node:runtime.node,nodeVersion:runtime.version,paired:true};
    if(state===null)unknown??=candidate;
    seen.push(candidate);
  }
  // An old standalone Node may have only a newer npm on PATH. Use that
  // installation's own host just for npm. Keep the requested Node for Legatus.
  for(const pkg of seen){
    if(!path.isAbsolute(pkg.dir))continue;
    try {
      const file=path.join(pkg.dir,process.platform==='win32'?'node.exe':'node');
      const host=await observe(file);
      if(supports(pkg.engine,host.version)===true)
        return {...pkg,node:host.node,nodeVersion:host.version,paired:true};
    }catch{ /* This installation cannot serve as the alternate host. */ }
  }
  if(unknown) return {...unknown,node:runtime.node,nodeVersion:runtime.version,paired:null};
  const version=seen[0]?.version;
  const note=version?'npm '+version+' requires Node.js '+seen[0].engine+'.':'npm-cli.js was not found.';
  throw Object.assign(Error(note+' Install npm alongside a compatible Node.js.'),{code:'NPM_HOST_UNAVAILABLE'});
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try { console.log(JSON.stringify(await chooseNpm())); }
  catch(e){ console.log(JSON.stringify({error:e.code??'NPM_HOST_UNAVAILABLE',message:e.message}));process.exitCode=1; }
}
