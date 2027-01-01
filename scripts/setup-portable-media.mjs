// Installer and offline qualification only. Media reads never call the downloader.
import {lstat,mkdir,mkdtemp,open,readdir,realpath,rename,rmdir,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {portableHome,portableID,portablePath,portableStatus,readMediaBytes,
    verifyPackDirectory,mediaFault,mediaHash} from './portable-media.mjs';
import {makeSeed,unpackSeed,pinnedFiles,fetchPinnedMedia,checkBytes} from './portable-media-source.mjs';

const absent=async file=>{try{await lstat(file);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}};
const absolute=file=>{
    if(typeof file!=='string'||!path.isAbsolute(file)||!file.toLowerCase().endsWith('.zip')||
        (process.platform==='win32'&&!/^[a-z]:[\\/][^:*?<>|"]+$/i.test(file)))
        throw mediaFault('MEDIA_SEED_PATH','Use an absolute local ZIP file path.');
    return file;
};
async function fresh(file,bytes) {
    const fd=await open(file,'wx',0o600);
    try{await fd.writeFile(bytes);await fd.sync();}finally{await fd.close();}
}
const repairable=code=>code==='MEDIA_PACK_INTEGRITY'||code==='MEDIA_PACK_MISSING';
function checkFailures(result,allowRepair=false){
    if(result.ready)return;
    // A missing file in one provider must not hide a lock or access
    // failure in another. Recheck this before moving the old directory.
    const fault=result.providers.find(p=>p.code && !repairable(p.code)) ??
        result.providers.find(p=>p.code);
    if(!fault)throw mediaFault('MEDIA_PACK_IO','The media check returned no reliable status.');
    if(allowRepair && repairable(fault.code))return;
    const hint=fault.reason.includes(fault.next)?'':' '+fault.next;
    throw mediaFault(fault.code,fault.provider+': '+fault.reason+hint,{status:result,diagnostic:fault.diagnostic});
}
async function qualified(dir){
    const result=await portableStatus({probe:true,dir});
    checkFailures(result);
    return result;
}
async function directory(dir) {
    await verifyPackDirectory(dir);
    const names=await readdir(dir,{withFileTypes:true});
    if(names.some(e=>!e.isFile() || !pinnedFiles.some(item=>item.file===e.name)))
        throw mediaFault('MEDIA_PACK_INTEGRITY','Unexpected entry in the portable media directory. Inspect it before repair.');
}
export async function exportMediaSeed(file) {
    absolute(file);
    const dir=portablePath();
    await qualified(dir);
    const files=new Map();
    for(const spec of pinnedFiles)files.set(spec.file,checkBytes(await readMediaBytes(path.join(dir,spec.file),spec.bytes),spec));
    const zip=makeSeed(files);
    await fresh(file,zip);
    const written=await readMediaBytes(file,zip.length,zip.length);
    unpackSeed(written);
    return {file,pack:portableID,bytes:zip.length,sha256:mediaHash(written),scope:'Local offline copy. Review upstream licenses before redistribution.'};
}

export async function installPortableMedia({offline=false,from,repair=false}={}) {
    const home=portableHome(),dir=portablePath();
    const explicit=from!==undefined;
    const seed=from??process.env.DRACISTE_MEDIA_SEED;
    const readSeed=async()=>unpackSeed(await readMediaBytes(absolute(seed),48*1024**2));
    let payload=explicit?await readSeed():undefined;
    const exists=!await absent(dir);
    if(exists){
        await verifyPackDirectory(home);
        await directory(dir);
        try{return {...await qualified(dir),installation:'reused'};}
        catch(e){
            if(!repair || !repairable(e.code))throw e;
        }
    }
    if(!payload && seed!==undefined)payload=await readSeed();
    if(!payload && offline)throw mediaFault('MEDIA_PACK_MISSING','Offline setup requires the matching installed pack or a verified export ZIP.');
    await mkdir(home,{recursive:true,mode:0o700});
    await verifyPackDirectory(home);
    if(!payload)payload=await fetchPinnedMedia();
    const stage=await mkdtemp(path.join(home,'.stage-'));
    let owned=true,retained;
    try{
        await verifyPackDirectory(stage);
        for(const spec of pinnedFiles)await fresh(path.join(stage,spec.file),checkBytes(payload.get(spec.file),spec));
        await qualified(stage);
        if(exists){
            await directory(dir);
            const current=await portableStatus({dir});
            if(current.ready)return {...await qualified(dir),installation:'reused'};
            checkFailures(current,repair);
            retained=path.join(home,'.unverified-'+randomUUID());
            await rename(dir,retained);
        }
        try{
            try{await rename(stage,dir);owned=false;}
            catch(e){
                // Simultaneous setup in another product may have published the same pack.
                if(!['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(e.code)||await absent(dir))throw e;
            }
            await directory(dir);
            return {...await qualified(dir),installation:owned?'reused':retained?'repaired':'installed',retained};
        }catch(e){
            if(retained && await absent(dir))await rename(retained,dir);
            else if(retained)e.retained=retained;
            throw e;
        }
    }finally{
        if(owned && !await absent(stage)){
            await verifyPackDirectory(stage);
            for(const item of pinnedFiles)
                await unlink(path.join(stage,item.file)).catch(e=>{if(e.code!=='ENOENT')throw e;});
            await rmdir(stage);
        }
    }
}

async function main(args){
    if(args.length===1 && args[0]==='check')return portableStatus({probe:true});
    if(args.length===1 && args[0]==='status')return portableStatus();
    if(args.length===2 && args[0]==='export')return exportMediaSeed(args[1]);
    if(args[0]==='install')args.shift();
    const opts={};
    while(args.length){
        const key=args.shift();
        if(key==='--offline'&&!opts.offline)opts.offline=true;
        else if(key==='--repair'&&!opts.repair)opts.repair=true;
        else if(key==='--from' && opts.from===undefined)opts.from=absolute(args.shift());
        else throw mediaFault('MEDIA_ARGUMENT','Use install [--from ABSOLUTE.zip] [--offline] [--repair], check, status or export ABSOLUTE.zip.');
    }
    return installPortableMedia(opts);
}
if(process.argv[1] && pathToFileURL(await realpath(process.argv[1]).catch(()=>process.argv[1])).href===import.meta.url){
    try{
        const result=await main(process.argv.slice(2));
        console.log(JSON.stringify(result));
        if(result.ready===false)process.exitCode=1;
    }catch(error){
        console.error(JSON.stringify({ready:false,code:error.code??error.cause?.code??'MEDIA_INSTALL',
            reason:error.message,retained:error.retained,diagnostic:error.diagnostic,
            next:['MEDIA_PACK_BUSY','MEDIA_PACK_IO','MEDIA_PERMISSION'].includes(error.code)?
                error.status?.providers.find(p=>p.code===error.code)?.next??'Resolve the read failure before retrying.':
                error.code==='MEDIA_TOOL_TIMEOUT'?'Check the last worker phase, available resources and time budget.':
                'Check storage, permissions, the pinned npm source or an offline export. Use --repair only to replace damaged media files.'}));
        process.exitCode=1;
    }
}
