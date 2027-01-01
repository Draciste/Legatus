// Child only. No path, URL, command line or callback supplied by the media producer.
// Node permissions, input validation and independent digests are complementary.
// The web context selects the upstream memory filesystem. It is not a security boundary.
import {createHash} from 'node:crypto';
import {createContext,runInContext} from 'node:vm';
import {readFileSync} from 'node:fs';

// Keep stderr clean on Node 22.0, where importing JSON emits a warning.
const lock=JSON.parse(readFileSync(new URL('./portable-media-lock.json',import.meta.url),'utf8'));
// Closed milestones only. Content, paths and third-party diagnostics stay private.
const stage=name=>process.stderr.write('media-stage:'+name+'\n');
const hash=b=>createHash('sha256').update(b).digest('hex');
const maxBytes=64*1024**2;
function fail(code,message,diagnostic) {throw Object.assign(Error(message),{code,diagnostic,known:true});}
const invalid=()=>fail('MEDIA_REQUEST','Invalid portable media parameters.');
const unsupported=reason=>fail('MEDIA_FEATURE_UNAVAILABLE',reason);
const limit=()=>fail('MEDIA_DERIVATIVE_LIMIT','Output reached the byte limit. Partial data discarded.');
const demuxers='aac,ac3,aiff,alac,ape,asf,avi,av1,eac3,flac,flv,h264,hevc,ivf,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,mpeg,mpegts,mpegvideo,ogg,mxf,wav,wv,gif,apng,bmp_pipe,jpeg_pipe,jpegxl_pipe,j2k_pipe,png_pipe,tiff_pipe,webp_pipe';
const extensions='aac ac3 aif aiff avi flac flv gif m2ts m4a m4v mka mkv mov mp2 mp3 mp4 mpeg mpg mxf oga ogg ogv opus srt ts vtt wav webm wv 3gp 3g2'.split(' ');
const natural=i=>Number.isSafeInteger(i)&&i>=0 && i<65536;
const positive=(i,cap)=>Number.isSafeInteger(i)&&i>0&&i<=cap;
const commands=['inspect','derive','audio','qualify'];

async function input() {
    const iterator=process.stdin[Symbol.asyncIterator]();
    let pending=Buffer.alloc(0);
    async function read(size) {
        const bytes=Buffer.alloc(size);
        for(let i=0;i<size;) {
            if(!pending.length){
                const chunk=await iterator.next();
                if(chunk.done)invalid();
                pending=chunk.value;
            }
            const n=pending.copy(bytes,i);
            pending=pending.subarray(n);
            i+=n;
        }
        return bytes;
    }
    const size=(await read(4)).readUInt32BE();
    if(!positive(size,16384))invalid();
    const q=JSON.parse((await read(size)).toString('utf8'));
    if(!q||!Object.hasOwn(lock.packages,q.provider)||!commands.includes(q.operation)||
       !positive(q.bytes,maxBytes)||!positive(q.outputBytes,maxBytes)||!positive(q.logBytes,4194304))invalid();
    const pkg=lock.packages[q.provider],modules=[];
    for(const spec of pkg.files){
        const data=await read(spec.bytes);
        if(hash(data)!==spec.sha256)fail('MEDIA_PACK_INTEGRITY','Unexpected portable dependency bytes.');
        modules.push(data);
    }
    const data=await read(q.bytes);
    if(pending.length || !(await iterator.next()).done)invalid();
    return {q,modules,data};
}

function scope(globals, wasm=false){
    return createContext({performance,TextEncoder,TextDecoder,URL,atob,btoa,
        console:{log(){},warn(){},error(){},debug(){},info(){}},...globals},
        {codeGeneration:{strings:false,wasm}});
}
function selected(q,streams){
    const indices=q.streamIndices??streams.filter(t=>['video','audio'].includes(t.codec_type)).map(s=>s.index);
    if(!Array.isArray(indices)||indices.length>256||!indices.every(natural)||
        new Set(indices).size!==indices.length)invalid();
    if(indices.some(i=>streams.filter(t=>t.index===i).length!==1))
        fail('MEDIA_STREAM_ABSENT','Selected stream absent or ambiguous.');
    return indices;
}
function logLimit(q,observed) {
    fail('ERR_CHILD_PROCESS_STDIO_MAXBUFFER','Portable media diagnostics exceeded the byte limit.',
        {kind:'media-budget',field:'maxOutputBytes',limit:q.logBytes,observed});
}
function checkWave(data) {
    if(data.toString('latin1',0,4)==='RIFF' && data.toString('latin1',8,12)==='WAVE' &&
       data.readUInt32LE(4)!==0xffffffff && data.readUInt32LE(4)+8>data.length)
        fail('MEDIA_TRUNCATED','WAV declares unavailable bytes.');
}
function playback(provider,length,sha256) {
    return {state:'decoded',decoder:provider,output:'24kHz-mono-s16le',decodedBytes:length,outputSha256:sha256,
        access:'seekable-memory',sourceCompletenessVerified:false,contentVerified:false};
}

async function ffmpeg(q,modules,data){
    const [loader,wasm]=modules;
    const context=scope({window:{},document:{currentScript:{src:'mem:/ffmpeg-core.js'}},crypto:globalThis.crypto,
        fetch(url){
            if(url!=='mem:/ffmpeg-core.wasm')invalid();
            return Promise.resolve(new Response(wasm,{headers:{'Content-Type':'application/wasm'}}));
        }},true);
    runInContext(loader.toString('utf8'),context,{filename:'ffmpeg-core.js'});
    const core=await context.createFFmpegCore({locateFile:name=>'mem:/'+name});
    core.setThreads(1);
    stage('processing');
    async function command(name,args,bound=q.logBytes) {
        const lines=[];
        let size=0,errors=false;
        core.reset();
        core.setLogger(({type,message})=>{
            size+=Buffer.byteLength(message)+1;
            if(size<=bound){
                if(type==='stdout')lines.push(message);
                else if(message.trim())errors=true;
            }
        });
        let rc;
        try{rc=await core[name](...args);}
        catch{fail('MEDIA_CORE_FAILED','Portable engine stopped. No partial data accepted.');}
        if(size>bound)logLimit(q,size);
        if(rc!==0||errors)fail(name==='ffprobe'?'MEDIA_PROBE_FAILED':'MEDIA_DECODE_FAILED',
            'FFmpeg returned errors or did not support the requested media operation. Partial data discarded.');
        return lines.join('\n');
    }
    const engine=/^ffmpeg version ([^\s]+)/.exec(await command('exec',['-version'],16384))?.[1];
    if(engine!==lock.packages['ffmpeg.wasm'].engine)
        fail('MEDIA_ENGINE_MISMATCH','Unexpected FFmpeg engine in the pinned module.');
    // Set dav1d's frame cap explicitly. Its automatic reduction in 32-bit
    // Wasm logs at error level even when a small, valid AV1 stream succeeds.
    const args=['-v','error','-max_pixels','67108864','-max_alloc','67108864','-protocol_whitelist','file',
        '-format_whitelist',demuxers,'-threads','1'];
    // 'explode' for all streams also rejects valid TIFF resolution tags.
    const execArgs=['-xerror','-abort_on','empty_output+empty_output_stream','-err_detect:a','crccheck+explode'];
    const src='input.bin';
    core.FS.writeFile(src,data);
    async function probe(name){
        const raw=await command('ffprobe',[...args,'-show_streams','-show_format','-show_chapters','-of','json','-i',name]);
        const obj=JSON.parse(raw);
        if(!obj.format?.format_name||!obj.streams?.length||obj.streams.length>1024 ||
            !obj.streams.every(t=>natural(t.index)))fail('MEDIA_PROBE_FAILED','No usable stream inventory.');
        const {filename,tags,...format}=obj.format;
        const streams=obj.streams.map(({tags,...rest})=>({...rest,...(tags?.language?{tags:{language:tags.language}}:{})}));
        const chapters=(obj.chapters??[]).map(({tags,...rest})=>rest);
        return {streams,format,chapters};
    }
    if(q.operation==='audio'||q.operation==='qualify'){
        const format=q.operation==='qualify'?'wav':q.demuxer;
        if(!['mp3','aac','ogg','flac','wav','s16le','mov'].includes(format))invalid();
        if(format==='s16le'&&data.length%2)invalid();
        await command('exec',[...execArgs,'-v','error','-max_alloc','67108864','-protocol_whitelist','file',
            '-threads','1','-f',format,...(format==='s16le'?['-ar','24000','-ac','1']:[]),'-i',src,
            '-map','0:a:0','-vn','-sn','-dn','-ac','1','-ar','24000','-f','s16le','-fs',String(q.outputBytes),'out.pcm']);
        const length=core.FS.stat('out.pcm').size;
        if(length>=q.outputBytes)limit();
        if(!length||length%2)fail('MEDIA_DECODE_FAILED','No complete samples.');
        const pcm=core.FS.readFile('out.pcm');
        return {engine,playback:playback(q.provider,length,hash(pcm)),
            ...(q.operation==='qualify'?{info:await probe(src)}:{})};
    }
    const info=await probe(src),indices=selected(q,info.streams);
    const maps=indices.flatMap(i=>['-map','0:'+i]);
    const convert=[...execArgs,...args,'-i',src,...maps];
    if(q.operation==='derive'){
        const {extension,mode,videoCodec,audioCodec}=q;
        if(!indices.length||!q.streamIndices||!extensions.includes(extension)||!['remux','transcode'].includes(mode))invalid();
        if(mode==='transcode'){
            if(![videoCodec,audioCodec].every(x=>typeof x==='string' && /^[a-zA-Z0-9_-]{1,64}$/.test(x)))invalid();
            const encoders=await command('exec',['-hide_banner','-encoders'],524288);
            const names=[...encoders.matchAll(/^\s*([VA])[A-Z.]{5}\s+([\w-]+)\s/gm)].map(m=>m[1]+':'+m[2]);
            if(!names.includes('V:'+videoCodec)||!names.includes('A:'+audioCodec))
                unsupported('Requested encoder unavailable in ffmpeg.wasm.');
        }
        const target='result.'+extension;
        await command('exec',[...convert,...(mode==='remux'?['-c','copy']:['-c:v',videoCodec,'-c:a',audioCodec]),
            '-threads','1','-fs',String(q.outputBytes),target]);
        const size=core.FS.stat(target).size;
        if(!size||size>=q.outputBytes)limit();
        const result=await probe(target);
        // FFmpeg can materialize extra chapter tracks. Never imply that packets,
        // timing or subtitles survived merely because the A/V layout agrees.
        const av=t=>t.codec_type==='audio'||t.codec_type==='video';
        const wanted=indices.map(i=>info.streams.find(t=>t.index===i)).filter(av);
        const observed=result.streams.filter(av);
        if(wanted.length!==observed.length || wanted.some((t,i)=>t.codec_type!==observed[i].codec_type ||
            (mode==='remux'&&t.codec_name!==observed[i].codec_name)))
            fail('MEDIA_MAPPING_CHANGED','Unexpected output stream layout.');
        const body=Buffer.from(core.FS.readFile(target));
        return {engine,outputSha256:hash(body),body,outputStreams:result.streams.map(t=>[t.index,t.codec_type,t.codec_name]),
            sourceChapters:info.chapters.length,outputChapters:result.chapters.length};
    }
    let decode={state:'not-requested'};
    if(q.decode===true){
        if(!indices.length)decode={state:'unverified-no-decodable-selection'};
        else if(indices.some(i=>!['audio','video'].includes(info.streams.find(t=>t.index===i).codec_type)))
            decode={state:'decode-error-or-unsupported',exitCode:'MEDIA_FEATURE_UNAVAILABLE',streamIndices:indices};
        else try{
            await command('exec',[...convert,'-f','null','-']);
            decode={state:'selected-decode-complete',streamIndices:indices,
                uninspected:info.streams.filter(s=>!indices.includes(s.index)).map(s=>({index:s.index,type:s.codec_type}))};
        }catch(e){
            if(e.code!=='MEDIA_DECODE_FAILED')throw e;
            decode={state:'decode-error-or-unsupported',exitCode:e.code,streamIndices:indices};
        }
    }
    return {engine,info,decode};
}

const containers=new Map([['WAVE','wav'],['MP4','mov,mp4,m4a,3gp,3g2,mj2'],['QuickTime File Format','mov,mp4,m4a,3gp,3g2,mj2'],
    ['MPEG-4','mov,mp4,m4a,3gp,3g2,mj2'],['Matroska','matroska,webm'],['WebM','matroska,webm'],
    ['MPEG Transport Stream','mpegts'],['MP3','mp3'],['FLAC','flac'],['ADTS','aac'],['Ogg','ogg']]);
const codecs=new Map([['avc','h264'],['hevc','hevc'],['pcm-s16','pcm_s16le'],['pcm-s24','pcm_s24le'],
    ['pcm-s32','pcm_s32le'],['pcm-f32','pcm_f32le'],['pcm-u8','pcm_u8']]);
async function bunny(q,[source],data) {
    if(q.operation==='derive')unsupported('Mediabunny is a reader here. Select FFmpeg for derivation.');
    const context=scope({AbortController,AbortSignal,DOMException,ReadableStream,WritableStream,setTimeout,clearTimeout,queueMicrotask});
    const mb=runInContext(source.toString('utf8')+'\n;Mediabunny',context,{filename:'mediabunny.min.cjs'});
    const Bytes=runInContext('Uint8Array',context);
    stage('processing');
    const input=new mb.Input({formats:mb.ALL_FORMATS,source:new mb.BufferSource(new Bytes(data))});
    try{
        const container=(await input.getFormat()).name;
        if(!containers.has(container))unsupported('Container not qualified for the independent reader.');
        // Some MPEG program streams contain a later MP3 sync word.
        if(container==='MP3' && (data.readUInt32BE(0)===0x1ba || data.readUInt32BE(0)===0x1b3))
            fail('MEDIA_AMBIGUOUS','MPEG program/video header conflicts with MP3 detection.');
        const tracks=await input.getTracks();
        if(!tracks.length||tracks.length>256)unsupported('No usable track inventory.');
        const streams=[];
        for(const t of tracks){
            const codec=await t.getCodec();
            const row={index:streams.length,trackId:t.id,codec_type:t.type,codec_name:codecs.get(codec)??codec??null,
                providerCodec:codec??null};
            if(t.isAudioTrack()){
                row.channels=await t.getNumberOfChannels();
                row.sample_rate=String(await t.getSampleRate());
            }
            if(t.isVideoTrack()){
                row.width=await t.getCodedWidth();
                row.height=await t.getCodedHeight();
            }
            const lang=await t.getLanguageCode();
            if(lang&&lang!=='und')row.tags={language:lang};
            streams.push(row);
        }
        let duration;
        try{duration=await input.computeDuration();}catch{} // Absence is explicit below.
        const info={format:{format_name:containers.get(container),providerName:container,
            duration:Number.isFinite(duration)&&duration>=0?String(duration):null},streams};
        if(Buffer.byteLength(JSON.stringify(info))>q.logBytes)logLimit(q,Buffer.byteLength(JSON.stringify(info)));
        const notes=['Track ordinals are local to Mediabunny. Resolve FFmpeg indices separately.',
            'Chapters and unreported tracks are unknown. Duration may cover a partial timeline.'];
        if(streams.some(s=>!s.codec_name))notes.push('Unknown codec on at least one reported track.');
        const isPcm=container==='WAVE' && streams.length===1 && streams[0].codec_name==='pcm_s16le' &&
            streams[0].channels===1 && streams[0].sample_rate==='24000';
        const wantAudio=q.operation==='audio'||q.operation==='qualify';
        const indices=selected(q,streams);
        if(!wantAudio && !q.decode)return {info,notes,decode:{state:'not-requested'}};
        if(!isPcm || (q.operation==='audio'&&q.demuxer!=='wav') || indices.length!==1||indices[0]!==0){
            if(wantAudio)unsupported('Use ffmpeg.wasm or native for this decode. Mediabunny PCM requires 24 kHz mono s16le WAV.');
            return {info,notes,decode:{state:'decode-error-or-unsupported',exitCode:'MEDIA_FEATURE_UNAVAILABLE',streamIndices:indices}};
        }
        const sink=new mb.AudioSampleSink(tracks[0]),sum=createHash('sha256');
        let total=0;
        for await(const sample of sink.samples()) {
            try{
                if(sample.sampleRate!==24000||sample.numberOfChannels!==1)unsupported('PCM parameters changed.');
                const layout={planeIndex:0,format:'s16'};
                const size=sample.allocationSize(layout);
                if(!positive(size,maxBytes)||(total+=size)>=q.outputBytes)limit();
                const bytes=new Bytes(size);
                sample.copyTo(bytes,layout);
                sum.update(bytes);
            }finally{sample.close();}
        }
        if(!total||total%2||!Number.isFinite(duration)||Math.round(duration*24000)*2!==total)
            fail('MEDIA_DECODE_FAILED','Decoded sample count differs from the WAV timeline.');
        return {info,notes,playback:playback(q.provider,total,sum.digest('hex')),
            decode:{state:'selected-decode-complete',streamIndices:indices,uninspected:[]}};
    }finally{input.dispose();}
}
function send(result,body) {
    const header=Buffer.from(JSON.stringify(result));
    if(header.length>4194304+65532)fail('MEDIA_OUTPUT_LIMIT','Portable metadata exceeded the result limit.');
    const size=Buffer.alloc(4);
    size.writeUInt32BE(header.length);
    stage('reply');
    process.stdout.write(size);
    // A runtime handle can outlive a complete reply. This dedicated, single-use
    // process owns no external files. Exit only after the last write (including
    // a binary result) has drained, independently of platform and event-loop state.
    const flushed=error=>{
        if(!error)stage('flushed');
        process.exit(error?1:0);
    };
    if(body){
        process.stdout.write(header);
        process.stdout.write(body,flushed);
    }else process.stdout.write(header,flushed);
}
try {
    const allowed=scope=>process.permission?.has(scope);
    if(!process.permission || ['child','fs.write','addons','worker','fs.read'].some(allowed))
        fail('MEDIA_PERMISSION','The media worker requires scoped Node permissions.');
    stage('reading');
    const {q,modules,data}=await input();
    stage('input-verified');
    checkWave(data);
    stage('loading');
    const {body,...result}=await (q.provider==='ffmpeg.wasm'?ffmpeg:bunny)(q,modules,data);
    send({...result,ok:true,provider:q.provider,inputSha256:hash(data),permissions:{
        node:process.version,mode:'scoped-child',worker:false,child:false,write:false,addons:false,
        transport:'stdin-only',network:'no network loader'}},body);
}catch(e){
    // No upstream exceptions, untrusted metadata, content or paths in the diagnostic channel.
    if(e?.known===true)send({ok:false,code:e.code,reason:e.message,diagnostic:e.diagnostic});
    else send({ok:false,code:'MEDIA_PARSER_FAILED',reason:'The selected provider could not process this input.'});
}
