// Same lock and byte protocol in DevAiAye and Legatus. This module never installs or fetches.
import {spawn} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {constants,readFileSync} from 'node:fs';
import {lstat, open, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Keep stderr clean on Node 22.0, where importing JSON emits a warning.
const lock=JSON.parse(readFileSync(new URL('./portable-media-lock.json',import.meta.url),'utf8'));
export const mediaHash = bytes => createHash('sha256').update(bytes).digest('hex');
const entries = Object.entries(lock.packages);
export const portableID = mediaHash(JSON.stringify(lock));
export const portableLimits = Object.freeze({input:64*1024**2, output:64*1024**2, log:4*1024**2, timeout:120000});
export const portableProviders = Object.freeze(entries.map(([name])=>name));
export const mediaFault = (code, message, fields={}) => Object.assign(new Error(message), {code,...fields});
const invalid = reason => mediaFault('MEDIA_PACK_INTEGRITY',reason);
const busyHint='Wait for the other process to release the files, then retry the check. No repair is needed for a lock.';
const ioHint='Check the storage and file handle limits, then retry the check before considering repair.';
const permission = e => ['ERR_ACCESS_DENIED','EPERM','EACCES'].includes(e?.code);

// Recovery can run without the update tree, and the bootstrap without this
// runtime. A contract test keeps this resolver identical in both entry points.
export function portableHome(env=process.env, platform=process.platform, home) {
    const local=(...parts)=>path.join(home??homedir(),...parts);
    let folder=env.DRACISTE_MEDIA_HOME;
    if(folder===undefined){
        const base=platform==='win32'?env.LOCALAPPDATA || local('AppData','Local'):
            platform==='darwin'?local('Library','Application Support'):
            path.isAbsolute(env.XDG_DATA_HOME||'')?env.XDG_DATA_HOME:local('.local','share');
        folder=path.join(base,'Draciste','media');
    }
    if(typeof folder!=='string'||!path.isAbsolute(folder) || /[\u0000-\u001f]/.test(folder) ||
       (platform==='win32' && !/^[a-z]:[\\/][^:*?<>|"]+$/i.test(folder)) ||
       path.resolve(folder)===path.parse(folder).root)
        throw Object.assign(Error('Use a private, absolute local media directory.'),{code:'MEDIA_PACK_PATH'});
    return path.resolve(folder);
}

export const portablePath = () => path.join(portableHome(),portableID);
const stats={bigint:true};
const same=(a,b)=>a.isFile() && b.isFile() && ['dev','ino','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
export async function readMediaBytes(file, limit, exact, deadline) {
    deadline?.remaining();
    const before=await lstat(file,stats);
    // For a regular pinned file, determine access before declaring it
    // repairable by length. Never read or allocate an out-of-range body.
    if(!before.isFile() || (!exact && (before.size<1n || before.size>BigInt(limit))))
        throw mediaFault('MEDIA_INPUT_LIMIT','Use a nonempty regular file within the byte limit.',
          {diagnostic:{field:'maxInputBytes',limit,observed:Number(before.size)}});
    const fd=await open(file,constants.O_RDONLY|(constants.O_NONBLOCK??0)|(constants.O_NOFOLLOW??0));
    try {
        if(!same(before,await fd.stat(stats)))throw mediaFault('SOURCE_CHANGED','File changed before reading.');
        if(exact && (before.size!==BigInt(exact) || before.size<1n || before.size>BigInt(limit)))
            throw invalid('Unexpected media dependency length.');
        const bytes=Buffer.alloc(Number(before.size));
        for(let i=0;i<bytes.length;){
            deadline?.remaining();
            const r=await fd.read(bytes,i,Math.min(1024**2,bytes.length-i),i);
            if(!r.bytesRead)throw mediaFault('SOURCE_CHANGED','Unexpected end of file.');
            i+=r.bytesRead;
        }
        if(!same(before,await fd.stat(stats)) || !same(before,await lstat(file,stats)))
            throw mediaFault('SOURCE_CHANGED','File changed during the read.');
        deadline?.remaining();
        return bytes;
    }finally{await fd.close();}
}

export async function verifyPackDirectory(dir) {
    const s=await lstat(dir);
    if(!s.isDirectory() || path.relative(dir,await realpath(dir))!=='')
        throw invalid('Use a physical media directory without links or aliases. Set DRACISTE_MEDIA_HOME to its absolute real path.');
    if(process.platform!=='win32' && (s.uid!==process.getuid() || (s.mode&0o022)!==0))
        throw invalid('Media directory must belong to this user and deny writes by group and others.');
}
export async function loadProvider(provider, dir=portablePath(),deadline) {
    if(!portableProviders.includes(provider))throw mediaFault('MEDIA_PROVIDER','Unknown portable provider.');
    const files=[];
    try {
        if(path.basename(dir)===portableID)await verifyPackDirectory(path.dirname(dir));
        await verifyPackDirectory(dir);
        // Don't start repairing a multifile provider until the other
        // members have also been checked for contention and I/O errors.
        let repair;
        for(const item of lock.packages[provider].files) {
            const file=path.join(dir,item.file);
            try {
                const bytes=await readMediaBytes(file,item.bytes,item.bytes,deadline);
                if(mediaHash(bytes)!==item.sha256)throw invalid('Media dependency digest mismatch.');
                files.push(bytes);
            } catch(error) {
                if(!['ENOENT','MEDIA_INPUT_LIMIT','MEDIA_PACK_INTEGRITY'].includes(error.code))throw error;
                repair??=error;
            }
        }
        if(repair)throw repair;
        return files;
    }catch(error){
        if(permission(error))throw mediaFault('MEDIA_PERMISSION','The host denied access to the portable media pack.');
        if(error.code==='ENOENT')throw mediaFault('MEDIA_PACK_MISSING','Install the required portable media pack.');
        if(error.code==='MEDIA_TOOL_TIMEOUT'||error.code==='MEDIA_PACK_INTEGRITY')throw error;
        if(['EBUSY','ETXTBSY','EAGAIN','SOURCE_CHANGED'].includes(error.code))
            throw mediaFault('MEDIA_PACK_BUSY','Media files are busy or changing. '+busyHint);
        // An empty or oversized pinned file is invalid. A failed read
        // alone cannot establish that the dependency needs replacement.
        if(error.code==='MEDIA_INPUT_LIMIT')throw invalid('Invalid pinned media file type or size.');
        throw mediaFault('MEDIA_PACK_IO','Cannot read the media pack. '+ioHint);
    }
}
export function providerInfo(provider) {
    const p=lock.packages[provider];
    if(!portableProviders.includes(provider))throw mediaFault('MEDIA_PROVIDER','Unknown portable provider.');
    return {provider,name:p.name,version:p.version,license:p.license,pack:portableID,
        ...(p.engine?{engine:p.engine}:{}),files:p.files.map(({file,sha256,bytes})=>({file,sha256,bytes}))};
}
export const portableTimeout=diagnostic=>mediaFault('MEDIA_TOOL_TIMEOUT','Portable media deadline expired.',
    {killed:true,...(diagnostic?{diagnostic}:{})});
const timeoutHint='Check the last worker phase, available resources and time budget. No partial result was accepted.';
const childPath=fileURLToPath(new URL('./portable-media-child.mjs',import.meta.url));
const lockPath=fileURLToPath(new URL('./portable-media-lock.json',import.meta.url));
function launch(provider, request, modules, data, remaining) {
    const header=Buffer.from(JSON.stringify({...request,provider,bytes:data.length}));
    if(header.length>16384)throw mediaFault('MEDIA_REQUEST_LIMIT','Portable request exceeds its byte limit.');
    const lead=Buffer.alloc(4);
    lead.writeUInt32BE(header.length);
    // Permission flags take patterns. Do not turn a literal install path into a wider grant.
    if([childPath,lockPath].some(p=>p.includes('*') || /[,\r\n]/.test(p)))
        throw mediaFault('MEDIA_PERMISSION','Unsupported character in media worker location.');
    const permissionFlag=process.allowedNodeEnvironmentFlags.has('--permission')?'--permission':'--experimental-permission';
    const args=[permissionFlag,'--allow-fs-read='+childPath,'--allow-fs-read='+lockPath,
        // Only this disposable child runs V8 without background tasks. On
        // affected runtimes shutdown can hang even after the last write and
        // the JS exit event (see nodejs/node#67596). Keep the hard deadline.
        '--single-threaded','--max-old-space-size=192','--wasm-max-mem-pages=8192',childPath];
    const env=process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{};
    const budget=(request.operation==='derive'?request.outputBytes:0)+portableLimits.log+65536;
    const timeout=remaining();
    return new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,args,{env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
        let fault,bytes=0,diagnosticBytes=0;
        const output=[],diagnostics=[];
        let exited=false;
        child.once('exit',()=>{exited=true;});
        function timeoutError(){
            // The diagnostic pipe may also carry runtime warnings. Keep only a
            // closed set of worker milestones, never native stderr or media data.
            const phases=Buffer.concat(diagnostics).toString('utf8').matchAll(
                /^media-stage:(reading|input-verified|loading|processing|reply|flushed)$/gm);
            return portableTimeout({kind:'media-timeout',provider,lastPhase:[...phases].at(-1)?.[1]??'starting',
                inputFlushed:child.stdin.writableFinished,replyStarted:bytes>0,exited});
        }
        function stop(error){
            if(fault)return;
            fault=error;
            child.stdin.destroy();
            child.kill('SIGKILL');
        }
        const timer=setTimeout(()=>stop(timeoutError()),timeout);
        const bad=()=>mediaFault('MEDIA_WORKER_FAILED','Portable media process did not return a valid result.');
        child.on('error',e=>stop(permission(e)?e:bad()));
        child.stdout.on('error',()=>stop(bad()));
        child.stderr.on('error',()=>stop(bad()));
        child.stderr.on('data',chunk=>{
            if((diagnosticBytes+=chunk.length)>65536)stop(bad());
            else if(!fault)diagnostics.push(chunk);
        });
        child.stdin.on('error',e=>{if(e.code!=='EPIPE')stop(bad());});
        child.stdout.on('data',chunk=>{
            if((bytes+=chunk.length)>budget)stop(mediaFault('MEDIA_OUTPUT_LIMIT','Portable worker output limit.'));
            else if(!fault)output.push(chunk);
        });
        child.once('close',code=>{
            clearTimeout(timer);
            if(fault)return reject(fault);
            try{
                remaining();
                if(code!==0||bytes<4)throw bad();
                const raw=Buffer.concat(output,bytes),size=raw.readUInt32BE();
                if(size<2||size>bytes-4||size>portableLimits.log+65532)throw bad();
                const result=JSON.parse(raw.toString('utf8',4,4+size)),body=raw.subarray(4+size);
                if(result.ok!==true)throw mediaFault(result.code??'MEDIA_WORKER_FAILED',result.reason??'Portable media failed.',
                    result.diagnostic?{diagnostic:result.diagnostic}:{});
                if(result.provider!==provider || result.inputSha256!==mediaHash(data) ||
                   (request.operation==='derive' ? !body.length || body.length>=request.outputBytes ||
                    result.outputSha256!==mediaHash(body) : body.length!==0))throw bad();
                remaining();
                resolve({...result,identity:providerInfo(provider),...(body.length?{body}:{})});
            }catch(e){reject(e instanceof SyntaxError?bad():e.code==='MEDIA_TOOL_TIMEOUT'?timeoutError():e);}
        });
        // A single Wasm module exceeds host pipe buffers by orders of magnitude.
        // Respect backpressure and do not enqueue the whole file in one write.
        function* chunks(){
            for(const part of [lead,header,...modules,data])
                for(let i=0;i<part.length;i+=65536)yield part.subarray(i,i+65536);
        }
        pipeline(chunks(),child.stdin).catch(e=>{
            if(!['EPIPE','ERR_STREAM_PREMATURE_CLOSE'].includes(e.code))stop(bad());
        });
    });
}
export async function portableMedia(provider, data, request, {timeoutMs=30000,dir=portablePath(),deadline}={}) {
    if(!Buffer.isBuffer(data)||data.length<1||data.length>portableLimits.input)
        throw mediaFault('MEDIA_INPUT_LIMIT','Portable input must contain 1 byte to 64 MiB.');
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1 || !request ||
        !['inspect','derive','audio','qualify'].includes(request.operation))
        throw mediaFault('MEDIA_REQUEST','Invalid portable media request.');
    const end=performance.now()+Math.min(timeoutMs,portableLimits.timeout);
    const remaining=()=>{
        const ms=Math.min(Math.floor(end-performance.now()),deadline?.remaining()??Infinity);
        if(ms<1)throw portableTimeout({kind:'media-timeout',provider,lastPhase:'preparation'});
        return ms;
    };
    const spec={...request};
    for(const [key,limit] of [['outputBytes',portableLimits.output],['logBytes',portableLimits.log]]){
        if(spec[key]!==undefined && (!Number.isSafeInteger(spec[key])||spec[key]<1))
            throw mediaFault('MEDIA_REQUEST','Invalid portable byte budget.');
        spec[key]=Math.min(spec[key]??limit,limit);
    }
    try{
        const modules=await loadProvider(provider,dir,{remaining});
        if(process.permission && (!process.permission.has('child') ||
            ![childPath,lockPath].every(p=>process.permission.has('fs.read',p))))
            throw mediaFault('MEDIA_PERMISSION','Permission required for the scoped media subprocess and its local code.');
        return await launch(provider,spec,modules,data,remaining);
    }catch(error){
        if(permission(error))throw mediaFault('MEDIA_PERMISSION','Host policy denied the media subprocess.');
        throw error;
    }
}

export function mediaFixture() {
    const pcm=Buffer.alloc(4800);
    for(let i=0;i<2400;i++)pcm.writeInt16LE(((i*263)%65536)-32768,i*2);
    const wav=Buffer.alloc(44+pcm.length);
    wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);
    wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(pcm.length,40);pcm.copy(wav,44);
    return {pcm,wav};
}
export async function portableStatus({probe=false,dir=portablePath()}={}) {
    const providers=[];
    for(const provider of portableProviders){
        const id=providerInfo(provider);
        try{
            if(!probe){
                await loadProvider(provider,dir);
                providers.push({...id,state:'verified-files'});
                continue;
            }
            const {wav,pcm}=mediaFixture();
            const row=await portableMedia(provider,wav,{operation:'qualify'},{dir});
            if(row.playback?.decoder!==provider || row.playback?.state!=='decoded' ||
               row.playback?.output!=='24kHz-mono-s16le' ||
               row.playback?.outputSha256!==mediaHash(pcm)||row.playback.decodedBytes!==pcm.length ||
               row.info?.streams?.length!==1 || row.info.streams[0].codec_name!=='pcm_s16le' ||
               Number(row.info.streams[0].sample_rate)!==24000 || row.info.streams[0].channels!==1 ||
               row.info.format?.format_name!=='wav' || (id.engine && row.engine!==id.engine))
                throw mediaFault('MEDIA_PACK_SAMPLE','Incorrect WAV stream or PCM output.');
            providers.push({...id,state:'verified-sample',sample:row.playback,permissions:row.permissions});
        }catch(error){
            providers.push({...id,state:'unverified',code:error.code??'MEDIA_PACK_FAILURE',reason:error.message,
              ...(error.code==='MEDIA_TOOL_TIMEOUT'&&{diagnostic:error.diagnostic}),
              next:error.code==='MEDIA_TOOL_TIMEOUT'?timeoutHint:
                error.code==='MEDIA_PACK_BUSY'?busyHint:
                error.code==='MEDIA_PACK_IO'?ioHint:
                error.code==='MEDIA_PERMISSION'?'Check local read and scoped subprocess permissions.':
                'Run setup-portable-media.mjs for this release. Check the directory and pinned file digests.'});
        }
    }
    const ready=providers.every(p=>p.state===(probe?'verified-sample':'verified-files'));
    return {required:true,ready,pack:portableID,dir,providers,
        scope:probe?'Pinned files, actual WAV probe and exact 24 kHz mono PCM per provider.':'Pinned files only. Run check for actual samples.'};
}

// Compare observations of one byte string, not guesses about which ordinal a
// second parser used. Chapters, subtitles and language defaults are not portable.
export function compareMediaReads(first,second) {
    if(!first?.inputSha256 || first.inputSha256!==second?.inputSha256)
        throw mediaFault('SOURCE_CHANGED','Cannot compare different media inputs.');
    if(first.provider===second.provider || ![first.provider,second.provider].includes('mediabunny'))
        throw mediaFault('MEDIA_PROVIDER','This cross-check requires two distinct parser families.');
    const differences=[],unknown=[];
    const field=(key,a,b)=>{
        if(a==null||b==null||a===''||b==='')unknown.push(key);
        else if(String(a)!==String(b))differences.push({field:key,primary:a,second:b});
    };
    const f=first.info.format,g=second.info.format;
    if(!f.format_name||!g.format_name)unknown.push('container');
    else if(!f.format_name.split(',').some(t=>g.format_name.split(',').includes(t)))
        field('container',f.format_name,g.format_name);
    const duration=v=>v!=null && v!=='' && Number.isFinite(Number(v))?Number(v):null;
    const d=duration(f.duration),e=duration(g.duration);
    const deltaSeconds=d===null||e===null?null:Math.abs(d-e);
    if(deltaSeconds===null)unknown.push('duration');
    else if(deltaSeconds>0.1)field('duration',d,e);
    for(const kind of ['audio','video']){
        const tracks=r=>r.info.streams.filter(t=>t.codec_type===kind);
        const a=tracks(first),b=tracks(second);
        field(kind+'.count',a.length,b.length);
        const keys=kind==='audio'?['codec_name','channels','sample_rate']:['codec_name','width','height'];
        for(let i=0;i<Math.min(a.length,b.length);i++){
            for(const k of keys)field(kind+'['+i+'].'+k,a[i][k],b[i][k]);
            if(a[i].tags?.language && b[i].tags?.language)
                field(kind+'['+i+'].language',a[i].tags.language,b[i].tags.language);
        }
    }
    if(!first.info.streams.some(t=>['audio','video'].includes(t.codec_type)))unknown.push('av-streams');
    return {state:differences.length?'disagreement':unknown.length?'partial':'matched-observations',
        inputSha256:first.inputSha256,primary:first.provider,second:second.provider,
        secondIdentity:second.identity,deltaSeconds,differences,unknown,
        scope:'Container family, A/V tracks by kind and order, reported language and timelines within 100 ms. No content, completeness, chapter, subtitle or cross-parser index guarantee.'};
}
export function portableFailure(e) {
    if(e.code==='MEDIA_TOOL_TIMEOUT')return {state:'unverified',code:e.code,diagnostic:e.diagnostic,reason:timeoutHint};
    return {state:'unverified',code:e.code??'MEDIA_READ_FAILED',
        reason:e.code==='MEDIA_PACK_BUSY'?busyHint:e.code==='MEDIA_PACK_IO'?ioHint:
            e.code==='MEDIA_PERMISSION'?'Check the host permissions. No retry.':
            'Inspect the selected media provider, input and budget. No substitution was made.'};
}
