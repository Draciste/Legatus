// Optional, explicitly requested local replay. Do not select a decoder
// or a command from a provider response or an untrusted JSON document.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {access,lstat,open} from 'node:fs/promises';
import path from 'node:path';
import {verifySpeech} from './openai-speech-structure.mjs';
import {requireOrdinaryWindowsPath} from './publish-openai-file.mjs';

const formats={mp3:'mp3',aac:'aac',opus:'ogg',flac:'flac',wav:'wav',pcm:'s16le'};
async function decoder() {
    const override=process.env.LEGATUS_FFMPEG_EXECUTABLE;
    const windows=process.platform==='win32';
    const paths=override!==undefined?[override]:(process.env.PATH??'').split(path.delimiter)
        .filter(p=>path.isAbsolute(p)&&path.resolve(p)!==process.cwd()).map(p=>path.join(p,windows?'ffmpeg.exe':'ffmpeg'));
    for(const file of paths){
        if(!path.isAbsolute(file)||windows&&!/\.exe$/i.test(file))continue;
        try{await access(file,constants.X_OK);return file;}catch{}
    }
}

// Decode stdin only, never ask the demuxer to identify a playlist or to
// resolve an input URL. Bound the sample count, process lifetime and heap.
async function decode(bytes,format,command,structure) {
    if(!command)return {state:'unavailable'};
    const args=['-nostdin','-hide_banner','-v','error','-xerror','-max_alloc','67108864',
        '-protocol_whitelist','pipe','-err_detect','explode','-threads','1','-f',structure.validation==='mp4-aac-sample-map'?'mov':formats[format],
        ...(format==='pcm'?['-ar','24000','-ac','1']:[]),'-i','pipe:0','-map','0:a:0',
        '-vn','-sn','-dn','-ac','1','-ar','24000','-f','s16le','pipe:1'];
    return new Promise(resolve=>{
        const worker=spawn(command,args,{windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false,
            env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{}});
        let fault,decodedBytes=0;
        function stop(reason){fault??=reason;if(!worker.killed)worker.kill('SIGKILL');}
        const timer=setTimeout(()=>stop('timeout'),30000);
        worker.on('error',()=>{fault??='unavailable';});
        worker.stderr.on('data',()=>stop('decode-error'));
        worker.stdout.on('data',chunk=>{
            decodedBytes+=chunk.length;
            if(decodedBytes>256*1024*1024)stop('output-limit');
        });
        worker.stdin.on('error',()=>{fault??='input-not-consumed';});
        worker.once('close',code=>{
            clearTimeout(timer);
            if(code!==0||!decodedBytes||decodedBytes%2)fault??='decode-error';
            resolve({state:fault??'decoded',decoder:'FFmpeg',decodedBytes,output:'24kHz-mono-s16le'});
        });
        worker.stdin.end(bytes);
    });
}

export async function verifyAudio(spec) {
    const {file,format,decode:strict=false,sha256}=spec??{};
    if(typeof file!=='string'||!file||typeof format!=='string'||!Object.hasOwn(formats,format)||
        typeof strict!=='boolean'||sha256!==undefined&&(typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))||
        Object.keys(spec).some(k=>!['file','format','decode','sha256'].includes(k)))
        throw Error('Use file, format (pcm/wav/mp3/aac/opus/flac), optional sha256 and decode (boolean).');
    requireOrdinaryWindowsPath(file);
    const ref=await lstat(file,{bigint:true});
    const same=f=>f.isFile()&&f.dev===ref.dev&&f.ino===ref.ino&&f.size===ref.size&&
        f.ctimeNs===ref.ctimeNs&&f.mtimeNs===ref.mtimeNs;
    if(!ref.isFile()||ref.size<=0n||ref.size>64n*1024n*1024n)throw Error('Use a regular audio file up to 64 MiB.');
    const fd=await open(file,constants.O_RDONLY|(constants.O_NONBLOCK??0)|(constants.O_NOFOLLOW??0));
    const data=Buffer.alloc(Number(ref.size));
    try{
        if(!same(await fd.stat({bigint:true})))throw Error('Audio identity changed.');
        for(let i=0;i<data.length;){
            const result=await fd.read(data,i,data.length-i,i);
            if(!result.bytesRead)throw Error('Short audio read.');
            i+=result.bytesRead;
        }
        if(!same(await fd.stat({bigint:true}))||!same(await lstat(file,{bigint:true})))throw Error('Audio changed during read.');
    }finally{await fd.close();}
    const digest=createHash('sha256').update(data).digest('hex');
    if(sha256!==undefined&&sha256!==digest)throw Error('Audio digest mismatch.');
    const memory={read:async(buffer,offset,count,at)=>({bytesRead:data.copy(buffer,offset,at,at+count)})};
    const structure=await verifySpeech(memory,format,data.length,AbortSignal.timeout(10000));
    const playback=strict?await decode(data,format,await decoder(),structure):{state:'not-requested'};
    return {format,bytes:data.length,sha256:digest,structure,playback,
        state:strict?playback.state==='decoded'?'decoded':'review':'structure-only',
        sourceCompletenessVerified:false,contentVerified:false};
}
