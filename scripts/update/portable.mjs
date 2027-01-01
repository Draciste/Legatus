// Release-managed shared media. Never infer an installed FFmpeg version
// from the npm version, and never install an arbitrary registry "latest".
import path from 'node:path';
import {lstat} from 'node:fs/promises';
import {portableHome} from './media-paths.mjs';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {product} from './product.mjs';
import {compare,validVersion,json,digest} from './core.mjs';
const folder=product.name==='Legatus'?'scripts':'tools';
const first=product.name==='Legatus'?'0.1.44':'0.5.68';
export const includesPortable=version=>validVersion(version)&&compare(version,first)>=0;
export const mediaSetup=root=>path.join(root,folder,'setup-portable-media.mjs');
const mediaLock=root=>path.join(root,folder,'portable-media-lock.json');
const names=['@ffmpeg/core','mediabunny'];
const role=['ffmpeg.wasm','mediabunny'];
const invalid=()=>{throw Object.assign(Error('Missing or inconsistent required portable media evidence.'),{code:'MEDIA_QUALIFICATION_FAILED'});};

// Never echo failed probe stdout into the update journal. Preserve only
// recognized facts from the exact kind of report requested by this parent.
const mediaReasons=new Set([
    'MEDIA_PACK_MISSING','MEDIA_PACK_BUSY','MEDIA_PACK_INTEGRITY','MEDIA_PACK_PATH',
    'MEDIA_PACK_IO','MEDIA_PACK_FAILURE','MEDIA_PACK_SAMPLE','MEDIA_ENGINE_MISMATCH',
    'MEDIA_PERMISSION','MEDIA_WORKER_FAILED','MEDIA_TOOL_TIMEOUT'
]);
export function mediaFailure(report,stdout) {
    if(report!=='media-check'&&report!=='doctor')return null;
    let data;
    try{data=JSON.parse(stdout);}catch{return null;}
    const files=report==='media-check'?data:data?.portableMedia??data?.result?.checks?.portableMedia?.evidence;
    if(files?.required!==true||files.ready!==false||!Array.isArray(files.providers)||
        files.providers.length!==role.length||!role.every((provider,i)=>
            files.providers[i]?.provider===provider&&files.providers[i].name===names[i]))return null;
    const portableMedia=files.providers.filter(p=>p.state==='unverified'&&mediaReasons.has(p.code))
        .map(({provider,code})=>({provider,code}));
    if(!portableMedia.length)return null;
    const detail=portableMedia.map(p=>p.provider+' '+p.code).join(', ');
    return {detail:detail+'. Run node '+folder+'/setup-portable-media.mjs check.',observed:{portableMedia}};
}

export function checkPortableReports(files,probe) {
    if(files?.ready!==true || probe?.ready!==true ||
       files.required!==true || probe.required!==true || !/^[a-f0-9]{64}$/.test(files.pack) ||
       files.pack!==probe.pack || !Array.isArray(files.providers)||files.providers.length!==2 ||
       !Array.isArray(probe.providers)||probe.providers.length!==2)invalid();
    for(const [i,name] of names.entries()){
        const a=files.providers[i],b=probe.providers[i];
        if(a?.state!=='verified-files' || b?.state!=='verified-sample' ||
            a.name!==name || a.provider!==role[i] || a.pack!==files.pack || !validVersion(a.version) ||
            b.sample?.state!=='decoded' || b.sample?.decoder!==role[i] || b.sample?.decodedBytes!==4800 ||
            b.sample?.output!=='24kHz-mono-s16le' || b.sample?.access!=='seekable-memory' ||
            b.sample?.sourceCompletenessVerified!==false || b.sample?.contentVerified!==false ||
            b.sample?.outputSha256!=='0f26ae938101372c9822b499924ec3e4b47ee15d719b28236b77c6eb3d4ca7bc' ||
            b.permissions?.mode!=='scoped-child' || b.permissions?.node!==process.version ||
            b.permissions?.transport!=='stdin-only' || b.permissions?.network!=='no network loader' ||
            ['child','worker','write','addons'].some(k=>b.permissions?.[k]!==false))invalid();
        const {state,sample,permissions,...identity}=b;
        if(!isDeepStrictEqual({...identity,state:'verified-files'},a))invalid();
    }
    return {pack:files.pack,providers:files.providers};
}
export async function bindPortable(root,evidence) {
    const lock=await json(mediaLock(root));
    if(!lock || lock.schema!==1 || !evidence || digest(Buffer.from(JSON.stringify(lock)))!==evidence.pack)invalid();
    for(const [i,name] of names.entries()){
        const pkg=lock.packages?.[role[i]],observed=evidence.providers?.[i];
        if(pkg?.name!==name || observed?.name!==name || observed?.provider!==role[i] ||
           observed.pack!==evidence.pack || observed.state!=='verified-files' ||
           pkg.license!==observed.license || pkg.version!==observed.version ||
           pkg.engine!==observed.engine || !Array.isArray(pkg.files) ||
           pkg.files.length!==(i===0?2:1) ||
           !isDeepStrictEqual(pkg.files.map(({file,bytes,sha256})=>({file,bytes,sha256})),observed.files))invalid();
    }
}
export function enginePatch(tags,engine) {
    if(!Array.isArray(tags)||!validVersion(engine))return null;
    const prefix=engine.split('.').slice(0,2).join('.')+'.';
    let latest=null;
    for(const tag of tags){
        if(!/^n\d+\.\d+\.\d+$/.test(tag?.name??''))continue;
        const v=tag.name.slice(1);
        if(validVersion(v)&&v.startsWith(prefix)&&(!latest||compare(v,latest)>0))latest=v;
    }
    return latest;
}
// Invalidate observations, never certify file integrity from metadata.
// Hash the current selection and stat only fixed local members from this
// release. Discard paths, ignore the seed, never open a path from the cache.
async function selection(lock,pack) {
    let dir;
    try{dir=portableHome();}catch(e){return digest('unavailable:'+e.code);}
    const fields=[process.platform,process.arch,dir,pack];
    async function sample(file){
        try{
            const s=await lstat(file,{bigint:true});
            return [s.dev,s.ino,s.size,s.mode,s.uid,s.gid,s.mtimeNs,s.ctimeNs].map(String);
        }catch(e){return e.code||'unknown';}
    }
    if(pack){
        const store=path.join(dir,pack);
        const names=role.flatMap(k=>lock?.packages?.[k]?.files?.map?.(r=>r?.file)??[]);
        if(names.length===3&&names.every(s=>typeof s==='string'&&/^[a-z0-9][a-z0-9._-]+$/i.test(s)))
            fields.push(...await Promise.all([dir,store,...names.map(s=>path.join(store,s))].map(sample)));
    }
    return digest(JSON.stringify(fields));
}
export async function reconcileMedia(section,root) {
    if(!Array.isArray(section?.value))return;
    const rows=section.value.filter(row=>row.owner==='shared media pack');
    if(!rows.length)return;
    const lock=await json(mediaLock(root),null).catch(()=>null);
    const pack=lock?digest(JSON.stringify(lock)):null;
    const current=await selection(lock,pack);
    const required=pack?[...names,'ffmpeg.wasm engine']:names;
    if(rows.length===required.length && required.every(name=>rows.some(row=>row.name===name)) &&
       rows.every(row=>row.selection===current && row.pack===pack))return;
    section.at=0;
    for(const row of rows){
        if(row.pack!==pack)for(const key of ['source','license','wanted'])delete row[key];
        for(const key of ['newer','lastKnownAt','lastKnownLatest','upstreamObservedAt','presence',
            'localObservedAt','selection','host','pack'])delete row[key];
        Object.assign(row,{installed:null,latest:null,verification:'unverified',matchesPin:null,
            relativeToPin:'unknown',relativeToLatest:'unknown',observation:'unverified',selectionChanged:true,
            diagnostic:'Shared media selection changed. Refresh dependencies.'});
    }
}
export async function portableRows(root,available) {
    const lock=await json(mediaLock(root),null);
    const selected=await selection(lock,lock?digest(JSON.stringify(lock)):null);
    if(!lock){
        const version=(await json(path.join(root,product.meta),null))?.version;
        if(!includesPortable(version))return [];
        return names.map(name=>({name,required:true,owner:'shared media pack',installed:null,selection:selected,pack:null,
            latest:null,diagnostic:'Missing portable media lock. Verify the release.'}));
    }
    const pack=digest(Buffer.from(JSON.stringify(lock)));
    let status;
    try{
        const api=await import(pathToFileURL(path.join(root,folder,'portable-media.mjs')));
        status=await api.portableStatus();
    }catch{ /* Return two missing/unverified rows and the pinned expectations. */ }
    const rows=await Promise.all(names.map(async (name,i)=>{
        const dep=lock.packages[role[i]],observed=status?.providers?.[i];
        const installed=status?.pack===pack && observed?.name===name &&
            observed.version===dep.version && observed.state==='verified-files'?observed.version:null;
        return {name,provider:role[i],owner:'shared media pack',pack,selection:selected,required:true,installed,wanted:dep.version,
            license:dep.license,source:dep.url,verification:installed?'file-sha256':'unverified',
            guidance:'Use the next verified product release for new pins. Run setup-portable-media.mjs check to test both readers.',
            ...await available('https://registry.npmjs.org/'+encodeURIComponent(name)+'/latest',
                p=>p?.name===name?p.version:null),
            ...(!installed?{diagnostic:observed?.code??'Required media dependency could not be verified.'}:{})};
    }));
    const wanted=lock.packages['ffmpeg.wasm'].engine;
    const tags='https://api.github.com/repos/FFmpeg/FFmpeg/tags?per_page=100';
    rows.push({name:'ffmpeg.wasm engine',owner:'shared media pack',required:true,pack,selection:selected,wanted,
        installed:rows[0].installed?wanted:null,source:tags,verification:rows[0].installed?'pinned-build':'unverified',
        guidance:'Same-line upstream patch signal only. Check applicability and wait for a verified WebAssembly build.',
        ...await available(tags,v=>enginePatch(v,wanted),v=>validVersion(v)&&v.split('.').slice(0,2).join('.')===wanted.split('.').slice(0,2).join('.'))});
    return rows;
}
