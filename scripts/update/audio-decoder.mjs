// Optional, host-owned helper. Paths and digests come only from the local
// environment. Never inherit provider credentials, URLs or options from a plan.
import {spawn,execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {access,lstat,open,realpath} from 'node:fs/promises';
import {promisify} from 'node:util';
import path from 'node:path';
const exec=promisify(execFile);
const digest=b=>createHash('sha256').update(b).digest('hex');
export const formats=Object.freeze({mp3:'mp3',aac:'aac',opus:'ogg',flac:'flac',wav:'wav',pcm:'s16le'});
const windows=process.platform==='win32';
const safeEnv=()=>windows?{SystemRoot:process.env.SystemRoot}:{};
const stats={bigint:true};
const same=(a,b)=>a.isFile()&&b.isFile()&&a.ino!==0n&&['dev','ino','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
const ordinary=p=>path.isAbsolute(p)&&!(/[\0-\x1f]/.test(p))&&(!windows||/^[a-z]:[\\/][^:]*\.exe$/i.test(p));

function machine(header) {
    if (header.length<64) return 'unverified';
    const cpu=id=>({0xaa64:'arm64',0x8664:'x64',0x014c:'ia32',62:'x64',183:'arm64',
        0x01000007:'x64',0x0100000c:'arm64'})[id]??'unverified';
    if (header.readUInt16LE()===0x5a4d) {
        const offset=header.readUInt32LE(60);
        if(offset+6<=header.length&&header.readUInt32LE(offset)===0x4550) return cpu(header.readUInt16LE(offset+4));
    }
    if(header.readUInt32BE()===0x7f454c46&&header[5]===1)return cpu(header.readUInt16LE(18));
    if(header.readUInt32LE()===0xfeedfacf)return cpu(header.readUInt32LE(4));
    if([0xcafebabe,0xcafebabf].includes(header.readUInt32BE()))return 'universal';
    return 'unverified';
}

async function observe(selected,source,info) {
    const fd=await open(source,constants.O_RDONLY|(constants.O_NONBLOCK??0)|(constants.O_NOFOLLOW??0));
    try {
        if(!same(info,await fd.stat(stats)))throw Error('changed');
        const hash=createHash('sha256');
        let bytes=0,arch;
        for await(const part of fd.createReadStream({autoClose:false,end:Number(info.size)-1})){
            arch??=machine(part);bytes+=part.length;hash.update(part);
        }
        if(bytes!==Number(info.size)||!same(info,await fd.stat(stats)))throw Error('changed');
        return {source,selected,info,sha256:hash.digest('hex'),bytes,arch};
    } finally {await fd.close();}
}
async function unchanged(ref) {
    try {return await realpath(ref.selected)===ref.source&&same(ref.info,await lstat(ref.source,stats));}
    catch {return false;}
}
const no=reason=>({reason});
export async function selectDecoder(env=process.env) {
    const override=env.LEGATUS_FFMPEG_EXECUTABLE, pin=env.LEGATUS_FFMPEG_SHA256;
    if(pin!==undefined&&!/^[a-f0-9]{64}$/.test(pin))return no('invalid-sha256-pin');
    const paths=override!==undefined?[override]:(env.PATH??'').split(path.delimiter)
        .filter(p=>path.isAbsolute(p)&&path.relative(p,process.cwd())!=='')
        .map(p=>path.join(p,windows?'ffmpeg.exe':'ffmpeg'));
    if(override!==undefined&&!ordinary(override))return no('invalid-explicit-path');
    let denied=false;
    for(const selected of paths){
        if(!ordinary(selected))continue;
        let source;
        try {
            source=await realpath(selected);
            if(!ordinary(source)||override===undefined&&!path.relative(path.dirname(source),process.cwd()))continue;
            await access(source,constants.X_OK);
        } catch (e){if(!['ENOENT','ENOTDIR'].includes(e.code))denied=true;continue;}
        try {
            const info=await lstat(source,stats);
            if(!info.isFile()||info.size<1n||info.size>536870912n)return no('unsupported-executable');
            if(process.platform!=='win32'&&(info.mode&2n)!==0n)return no('world-writable-executable');
            const ref=await observe(selected,source,info);
            if(!await unchanged(ref))return no('executable-changed');
            if(pin && pin!==ref.sha256)return no('sha256-mismatch');
            return {...ref,selection:override!==undefined?'explicit':'PATH',pinned:pin!==undefined};
        }catch{return no('identity-unverified');}
    }
    return no(override!==undefined?'explicit-executable-unavailable':denied?'access-unverified':'not-found');
}

const publicEvidence=ref=>({selection:ref.selection,sha256:ref.sha256,pinned:ref.pinned,
    bytes:ref.bytes,binaryArchitecture:ref.arch,hostPlatform:process.platform,hostArchitecture:process.arch});
const whenAbsent=reason=>({state:'unavailable',reason,next:'Check the trusted FFmpeg installation, absolute path and optional SHA-256 pin.'});

// Decode stdin only, never ask the demuxer to identify a playlist or to
// resolve an input URL. Bound the sample count, process lifetime and heap.
export async function decodeAudio(bytes,format,ref,structure={},expected) {
    if(!ref?.source)return whenAbsent(ref?.reason??'not-found');
    if(!Object.hasOwn(formats,format)||!await unchanged(ref))return whenAbsent('executable-changed');
    const args=['-nostdin','-hide_banner','-v','error','-xerror','-max_alloc','67108864',
        '-protocol_whitelist','pipe','-err_detect','crccheck+explode','-threads','1','-f',structure.validation==='mp4-aac-sample-map'?'mov':formats[format],
        ...(format==='pcm'?['-ar','24000','-ac','1']:[]),'-i','pipe:0','-map','0:a:0',
        '-vn','-sn','-dn','-ac','1','-ar','24000','-f','s16le','pipe:1'];
    const row=await new Promise(resolve=>{
        const worker=spawn(ref.source,args,{windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false,
            cwd:path.dirname(ref.source),env:safeEnv()});
        let fault,decodedBytes=0;
        const hash=createHash('sha256');
        function stop(reason){fault??=reason;if(!worker.killed)worker.kill('SIGKILL');}
        const timer=setTimeout(()=>stop('timeout'),expected?8000:30000);
        worker.on('error',()=>{fault??='unavailable';});
        worker.stderr.on('data',()=>stop('decode-error'));
        worker.stdout.on('data',chunk=>{
            decodedBytes+=chunk.length;
            if(decodedBytes>(expected?.length??256*1024*1024))stop('output-limit');
            else hash.update(chunk);
        });
        worker.stdin.on('error',()=>{fault??='input-not-consumed';});
        worker.once('close',code=>{
            clearTimeout(timer);
            if(code!==0||!decodedBytes||decodedBytes%2)fault??='decode-error';
            const outputSha256=hash.digest('hex');
            if(expected&&outputSha256!==digest(expected))fault??='wrong-output';
            resolve({state:fault??'decoded',decoder:'FFmpeg',decodedBytes,output:'24kHz-mono-s16le',
                format, ...(!fault?{outputSha256}:{}),executable:publicEvidence(ref)});
        });
        worker.stdin.end(bytes);
    });
    return await unchanged(ref)?row:whenAbsent('executable-changed');
}

export function decoderFixture() {
    const pcm=Buffer.alloc(4800);
    for(let i=0;i<pcm.length;i+=2)pcm.writeInt16LE((i*37)%60000-30000,i);
    const head=Buffer.from('524946460000000057415645666d74201000000001000100c05d000080bb0000020010006461746100000000','hex');
    head.writeUInt32LE(36+pcm.length,4);head.writeUInt32LE(pcm.length,40);
    return {wav:Buffer.concat([head,pcm]),pcm};
}

export function decoderBanner(text,license) {
    const build=/^ffmpeg version ([A-Za-z0-9_.+-]{1,140})(?:\s|$)/.exec(text)?.[1];
    if(!build)return null;
    const version=/^n?(\d{1,6}\.\d{1,6}(?:\.\d{1,6})?)(?:-|$)/.exec(build)?.[1]??null;
    const conditions=license?.replace(/\s+/g,' ').match(/GNU (Lesser )?General Public License.*?either version ([\d.]+)\b/i);
    const distributionLicense=conditions?(conditions[1]?'LGPL-':'GPL-')+conditions[2]+(conditions[2].includes('.')?'':'.0')+'-or-later':'unverified';
    return {build,version,distributionLicense};
}

async function inspectCompanion(ref,env,probe,details,wav) {
    const file=env.LEGATUS_FFPROBE_EXECUTABLE, pin=env.LEGATUS_FFPROBE_SHA256;
    if(file===undefined && pin===undefined) return {state:'not-requested'};
    if(file===undefined) return noPair('explicit-path-required');
    const mate=await selectDecoder({LEGATUS_FFMPEG_EXECUTABLE:file,LEGATUS_FFMPEG_SHA256:pin});
    if(!mate.source) return noPair(mate.reason);
    const companion={...publicEvidence(mate),source:mate.source,via:mate.selected};
    if(mate.source===ref.source || mate.sha256===ref.sha256) return noPair('same-executable',companion);
    if(!probe&&!mate.pinned) return {state:'observed-only',companion};
    if(mate.arch==='unverified'||ref.arch!==mate.arch||!details.build)
        return noPair('architecture-or-decoder-unverified',companion);
    try {
        const output=async(args,bytes)=>{
            if(!await unchanged(mate))throw Error('changed');
            const proc=exec(mate.source,args,{maxBuffer:65536,timeout:6000,killSignal:'SIGKILL',
                cwd:path.dirname(mate.source),windowsHide:true,env:safeEnv()});
            proc.child.stdin.on('error',()=>{});
            proc.child.stdin.end(bytes);
            return (await proc).stdout;
        };
        const version=await output(['-version']);
        if(!version.startsWith('ffprobe version '))return noPair('not-ffprobe',companion);
        const info=decoderBanner('ffmpeg'+version.slice(7),await output(['-L']).catch(()=>''));
        if(!info)return noPair('missing-build',companion);
        Object.assign(companion,info,{licenseSource:'ffprobe -L'});
        if(details.build!==info.build)return noPair('different-build',companion);
        const sample=JSON.parse(await output(['-v','error','-max_alloc','67108864','-protocol_whitelist','pipe',
            '-f','wav','-show_entries','stream=codec_name,channels,sample_rate:format=format_name','-of','json','pipe:0'],wav));
        const first=sample?.streams?.[0];
        if(sample?.streams?.length!==1 || first?.codec_name!=='pcm_s16le' || first.channels!==1||
            first.sample_rate!=='24000' || sample.format?.format_name!=='wav')return noPair('wrong-metadata',companion);
        if(!await unchanged(mate)||!await unchanged(ref))return noPair('executable-changed',companion);
        if(details.state!=='verified-sample')return noPair('decoder-unverified',companion);
        return {state:'verified-sample',companion,sample,
            scope:'Matching build and architecture, one WAV stream, observed metadata and decoded PCM.'};
    } catch { return noPair('probe-failed',companion); }
}
function noPair(reason,companion) {
    return {state:'unverified',reason,companion,
        next:'Check the optional ffprobe path, pin and matching build. Decoder evidence is separate.'};
}

export async function decoderInfo({probe=true,env=process.env}={}) {
    const ref=await selectDecoder(env);
    if(!ref.source)return whenAbsent(ref.reason);
    const details={...publicEvidence(ref),source:ref.source,via:ref.selected,version:null,
        owner:'host media installation',licenseSource:'ffmpeg -L',distributionLicense:'unverified'};
    if(!probe&&!ref.pinned)return {...details,state:'observed-only',next:'Use audio.decoder for a local WAV decode test.'};
    const run=async arg=>{
        if(!await unchanged(ref))throw Error('executable changed');
        return (await exec(ref.source,[arg],{maxBuffer:65536,timeout:6000,killSignal:'SIGKILL',
            cwd:path.dirname(ref.source),windowsHide:true,env:safeEnv()})).stdout;
    };
    try {
        const text=await run('-version');
        const meta=decoderBanner(text,await run('-L').catch(()=>''));
        if(!meta)return {...details,state:'unidentified'};
        const {wav,pcm}=decoderFixture();
        const sample=await decodeAudio(wav,'wav',ref,{},pcm);
        if(!await unchanged(ref))return whenAbsent('executable-changed');
        const decoder={...details,...meta,state:sample.state==='decoded'?'verified-sample':'probe-failed',
            sample,scope:'100 ms signed 16-bit mono WAV at 24 kHz. Verify the actual file separately.'};
        const pair=await inspectCompanion(ref,env,probe,decoder,wav);
        if(!await unchanged(ref))return whenAbsent('executable-changed');
        return {...decoder,pair};
    }catch{return {...details,state:'probe-failed'};}
}
