// Release-managed shared media. Never infer an installed FFmpeg version
// from the npm version, and never install an arbitrary registry "latest".
import path from 'node:path';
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
export async function portableRows(root,available) {
    const lock=await json(mediaLock(root),null);
    if(!lock){
        const version=(await json(path.join(root,product.meta),null))?.version;
        if(!includesPortable(version))return [];
        return names.map(name=>({name,required:true,owner:'shared media pack',installed:null,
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
        return {name,provider:role[i],owner:'shared media pack',pack,required:true,installed,wanted:dep.version,
            license:dep.license,source:dep.url,verification:installed?'file-sha256':'unverified',
            guidance:'Use the next verified product release for new pins. Run setup-portable-media.mjs check to test both readers.',
            ...await available('https://registry.npmjs.org/'+encodeURIComponent(name)+'/latest',
                p=>p?.name===name?p.version:null),
            ...(!installed?{diagnostic:observed?.code??'Required media dependency could not be verified.'}:{})};
    }));
    const wanted=lock.packages['ffmpeg.wasm'].engine;
    const tags='https://api.github.com/repos/FFmpeg/FFmpeg/tags?per_page=100';
    rows.push({name:'ffmpeg.wasm engine',owner:'shared media pack',required:true,pack,wanted,
        installed:rows[0].installed?wanted:null,source:tags,verification:rows[0].installed?'pinned-build':'unverified',
        guidance:'Same-line upstream patch signal only. Check applicability and wait for a verified WebAssembly build.',
        ...await available(tags,v=>enginePatch(v,wanted),v=>validVersion(v)&&v.split('.').slice(0,2).join('.')===wanted.split('.').slice(0,2).join('.'))});
    return rows;
}
