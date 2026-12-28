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

// A closed session and a decodable file say nothing about omitted names
// or extra words. Compare the receipt with a separately pinned source,
// required literal phrases and optionally a transcription of the playback.
function checkTranslation(review,pcm,digest) {
    const {result,sourceSha256,language,phrases=[],heard}=review??{};
    const {receipt:r,data:d}=result??{},s=r?.translation;
    const text=(x,max=100000)=>typeof x==='string'&&x.length<=max&&x.isWellFormed()&&x.trim().length>0;
    if(!text(sourceSha256,64)||!/^[a-f0-9]{64}$/.test(sourceSha256)||!text(language,32)||
        !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language)||
        !Array.isArray(phrases)||phrases.length>64||!phrases.every(x=>text(x,256))||
        heard!==undefined&&!text(heard)||Object.keys(review).some(k=>!['result','sourceSha256','language','phrases','heard'].includes(k)))
        throw Error('Use translation with a saved result, sourceSha256, language, optional phrases and heard text.');
    if(r?.action!=='realtime.translate'||r.resourceStatus!=='closed'||s?.model!=='gpt-realtime-translate'||
        s.closed!==true||!text(s.sessionId,256)||s.sourceSha256!==sourceSha256||
        !Number.isSafeInteger(s.sourceBytes)||s.sourceBytes<2||s.sourceBytes>14400000||s.sourceBytes%2||s.sourceBytes!==s.submittedBytes||
        s.requestedLanguage!==language||s.reportedLanguage!==language||d?.language!==language||
        d.sessionClosed!==true||d.format!=='pcm16le'||d.rate!==24000||d.channels!==1||
        d.bytes!==pcm.length||d.sha256!==digest||pcm.length>32*1024*1024||
        d.outputTranscript!==null&&!text(d.outputTranscript))
        throw Error('Translation receipt, audio, language or source mismatch.');
    const transcript=d.outputTranscript;
    const bound=['outputSha256','outputBytes','transcriptSha256'].some(k=>Object.hasOwn(s,k));
    if(bound&&(s.outputSha256!==digest||s.outputBytes!==pcm.length||
        s.transcriptSha256!==(transcript===null?null:createHash('sha256').update(transcript).digest('hex'))))
        throw Error('Translation receipt changed.');
    const normalize=x=>x.normalize('NFC').trim().toLowerCase().replace(/\s+/gu,' ').replace(/[’‘]/gu,"'");
    const reported=normalize(transcript??'');
    const playback=heard===undefined?null:normalize(heard);
    // Keep numbers, units and symbols intact. Do not count part of a word
    // or part of a number as the supplied phrase.
    const starts=/^[\p{L}\p{M}\p{N}_]/u,ends=/[\p{L}\p{M}\p{N}_]$/u;
    function missing(str) {
        return phrases.filter(phrase=>{
            const needle=normalize(phrase);
            for(let at=str.indexOf(needle);at!==-1;at=str.indexOf(needle,at+1)){
                const end=at+needle.length;
                const left=str.slice(Math.max(0,at-2),at),right=str.slice(end,end+2);
                if(starts.test(needle)&&ends.test(left)||ends.test(needle)&&starts.test(right))continue;
                if(/^\d/.test(needle)&&/[\d][.,]$/.test(left)||/\d$/.test(needle)&&/^[.,]\d/.test(right))continue;
                return false;
            }
            return true;
        });
    }
    let peak=0,last=-1,first=-1,gap=0;
    for(let i=0;i<pcm.length;i+=2){
        const n=Math.abs(pcm.readInt16LE(i));
        peak=Math.max(peak,n);
        if(n<=256)continue;
        if(first===-1)first=i;
        if(last!==-1)gap=Math.max(gap,i-last-2);
        last=i;
    }
    const missingReported=missing(reported),missingHeard=playback===null?null:missing(playback);
    const matchesPlayback=playback===null||!reported?null:reported===playback;
    const concerns=[];
    if(!bound)concerns.push('legacy-unbound-transcript');
    if(!reported)concerns.push('missing-transcript');
    if(missingReported.length)concerns.push('phrases-missing-from-transcript');
    if(missingHeard?.length)concerns.push('phrases-missing-from-playback');
    if(matchesPlayback===false)concerns.push('playback-transcript-difference');
    if(!peak)concerns.push('digital-silence');
    return {language,sourceSha256,matchedReceiptDigests:bound,missingReported,missingHeard,matchesPlayback,concerns,
        signal:{durationMs:pcm.length/48,peak,threshold:256,
            firstAboveMs:first<0?null:first/48,lastAboveMs:last<0?null:last/48,longestInternalQuietMs:gap/48},
        semanticQuality:'unverified',automaticReplay:false};
}

export async function verifyAudio(spec) {
    const {file,format,decode:strict=false,sha256,translation}=spec??{};
    if(typeof file!=='string'||!file||typeof format!=='string'||!Object.hasOwn(formats,format)||
        typeof strict!=='boolean'||sha256!==undefined&&(typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))||
        translation!==undefined&&(format!=='pcm'||!sha256)||
        Object.keys(spec).some(k=>!['file','format','decode','sha256','translation'].includes(k)))
        throw Error('Use file, format, optional sha256 and decode. A translation check requires pcm and sha256.');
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
    const review=translation===undefined?undefined:checkTranslation(translation,data,digest);
    const playback=strict?await decode(data,format,await decoder(),structure):{state:'not-requested'};
    return {format,bytes:data.length,sha256:digest,structure,playback,...(review?{translation:review}:{}),
        state:review?.concerns.length?'review':strict?playback.state==='decoded'?'decoded':'review':'structure-only',
        sourceCompletenessVerified:false,contentVerified:false};
}
