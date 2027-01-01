// Optional, explicitly requested local replay. Do not select a decoder
// or a command from a provider response or an untrusted JSON document.
import {portableMedia,portableFailure,compareMediaReads} from './portable-media.mjs';
import {selectDecoder,decodeAudio,formats} from './update/audio-decoder.mjs';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import {verifySpeech} from './openai-speech-structure.mjs';
import {requireOrdinaryWindowsPath} from './publish-openai-file.mjs';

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

// The stream parser can agree about duration even when one access mode
// retains end padding. Keep observed PCM spans separate from track metadata.
export function comparePcmSpan(primary,seekable) {
    for(const row of [primary,seekable]){
        if(row?.state!=='decoded'||row.output!=='24kHz-mono-s16le'||
            !Number.isSafeInteger(row.decodedBytes)||row.decodedBytes<=0||row.decodedBytes%2||
            !/^[0-9a-f]{64}$/.test(row.outputSha256))
            return {state:'unverified',reason:'unverified-pcm'};
    }
    const a=primary.decodedBytes/2,b=seekable.decodedBytes/2;
    return {state:a===b?'same-length':'different-length',
        nativePipeSamples:a,seekableWasmSamples:b,deltaSamples:a-b,rateHz:24000,
        sameDigest:primary.outputSha256===seekable.outputSha256,
        scope:'Output length only. Padding, resampling and rounding can change the bytes.'};
}

export async function verifyAudio(spec) {
    const {file,format,decode:strict=false,sha256,translation,provider='native',crossCheck=false}=spec??{};
    if(typeof file!=='string'||!file||typeof format!=='string'||!Object.hasOwn(formats,format)||
        typeof strict!=='boolean'||typeof crossCheck!=='boolean'||
        !['native','ffmpeg.wasm','mediabunny','auto'].includes(provider)||sha256!==undefined&&(typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))||
        translation!==undefined&&(format!=='pcm'||!sha256)||
        Object.keys(spec).some(k=>!['file','format','decode','sha256','translation','provider','crossCheck'].includes(k)))
        throw Error('Use file, format, optional sha256, decode, provider and crossCheck. A translation check requires pcm and sha256.');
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
    const native=strict && ['native','auto'].includes(provider)?await selectDecoder():null;
    const fallback=provider==='auto' && native?.reason==='not-found' &&
        process.env.LEGATUS_FFMPEG_EXECUTABLE===undefined && process.env.LEGATUS_FFMPEG_SHA256===undefined;
    const chosen=provider==='auto'?(fallback?'ffmpeg.wasm':'native'):provider;
    const route={requested:provider,provider:chosen,...(fallback?{reason:'host-decoder-absent',attemptedNative:false}:{})};
    let playback={state:'not-requested'},inspection,comparison,primary;
    const demuxer=structure.validation==='mp4-aac-sample-map'?'mov':formats[format];
    // The local structure check and any caller-supplied digest always precede either parser.
    if(chosen==='native'){
        if(strict)playback={...await decodeAudio(data,format,native,structure),access:'streaming-pipe'};
    }else{
        try{
            if(strict){
                const result=await portableMedia(chosen,data,{operation:'audio',demuxer});
                playback={...result.playback,identity:result.identity,permissions:result.permissions};
                if(result.info)primary=result;
            }else{
                primary=await portableMedia(chosen,data,{operation:'inspect'});
                inspection={state:'parsed',identity:primary.identity,info:primary.info,notes:primary.notes};
            }
        }catch(e){
            if(strict)playback={...portableFailure(e),decoder:chosen};
            else inspection=portableFailure(e);
        }
    }
    if(crossCheck){
        if((strict && playback.state!=='decoded') || inspection?.state==='unverified')
            comparison={state:'not-run',reason:'primary-read-failed'};
        else if(format==='pcm')comparison={state:'unverified',reason:'raw-pcm-has-no-container'};
        else try{
            // The native speech path is a pipe, with no companion metadata read.
            // Compare the two parsers on the same seekable bytes, never infer PCM equivalence.
            primary??=await portableMedia('ffmpeg.wasm',data,{operation:'inspect'});
            const other=primary.provider==='mediabunny'?'ffmpeg.wasm':'mediabunny';
            comparison=compareMediaReads(primary,await portableMedia(other,data,{operation:'inspect'}));
            if(strict && chosen==='native'){
                try{
                    const {playback:seekable}=await portableMedia('ffmpeg.wasm',data,{operation:'audio',demuxer});
                    comparison.pcmSpan=comparePcmSpan(playback,seekable);
                }catch(e){comparison.pcmSpan=portableFailure(e);}
            }
        }catch(e){comparison=portableFailure(e);}
    }
    const needsReview=Boolean(review?.concerns.length || inspection?.state==='unverified' ||
        (crossCheck && comparison.state!=='matched-observations') ||
        (comparison?.pcmSpan && comparison.pcmSpan.state!=='same-length'));
    return {format,bytes:data.length,sha256:digest,structure,playback,route,...(review?{translation:review}:{}),
        ...(inspection?{inspection}:{}),...(crossCheck?{crossCheck:comparison}:{}),
        state:needsReview?'review':strict?playback.state==='decoded'?'decoded':'review':'structure-only',
        sourceCompletenessVerified:false,contentVerified:false};
}
