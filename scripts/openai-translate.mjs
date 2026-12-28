// File-to-file Realtime translation. One speaker, one language, one socket.
// Wait for the acknowledged language before sending PCM and drain the tail.
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {parseApiJson} from './openai-json.mjs';
import {checkPublicationTarget,discardStagedArtifact,openStagedArtifact,publishFile} from './publish-openai-file.mjs';

const endpoint='wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate';
const id=s=>typeof s==='string'&&/^[\w-]{1,256}$/.test(s);
const valid=(v,message='Unexpected Realtime translation event.')=>{if(!v)throw Error(message);};
export function checkTranslation(p,input,output){
    valid(Object.keys(p).every(k=>['model','language','safetyIdentifier'].includes(k))&&
        p.model==='gpt-realtime-translate'&&typeof p.language==='string'&&/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(p.language)&&
        (p.safetyIdentifier===undefined||typeof p.safetyIdentifier==='string'&&/^[\w.-]{16,128}$/.test(p.safetyIdentifier))&&
        [input,output].every(p=>typeof p==='string'&&path.extname(p).toLowerCase()==='.pcm'),
        'Use gpt-realtime-translate, one output language, optional pseudonymous safetyIdentifier and .pcm input/output at 24 kHz mono PCM16LE.');
}
export async function translate(Socket,key,p,handle,signal,receipt,target,destination,attempt,mediaTiming){
    const original=await handle.stat({bigint:true});
    const bytes=Number(original.size);
    valid(Socket&&original.isFile()&&bytes>0&&bytes<=48000*300&&bytes%2===0,'Use 1 sample to 300 seconds of PCM16.');
    const input=await handle.readFile({signal});
    const current=await handle.stat({bigint:true});
    valid(input.length===bytes&&current.size===original.size&&current.mtimeNs===original.mtimeNs&&
        !/^(?:RIFF|RIFX|RF64|OggS|fLaC|ID3)/.test(input.toString('latin1',0,4)),'Changed or encoded PCM input.');
    await checkPublicationTarget(target);
    const temporary=path.join(target.parent,'.legatus-translation-'+randomUUID());
    const output=await openStagedArtifact(temporary,'wx+',target);
    let staged,socket,stage='connecting',failure,received=0,inputText='',outputText='',allBytes=0;
    const chunks=[],seen=new Set(),ready=Promise.withResolvers(),end=Promise.withResolvers();
    let started,closing;
    const observation=receipt.translation={model:p.model,requestedLanguage:p.language,sourceBytes:bytes,submittedBytes:0,
        sourceSha256:createHash('sha256').update(input).digest('hex'),speakerIdentity:'unverified',semanticQuality:'unverified',
        closed:false,automaticReplay:false};
    function stop(e){
        if(!failure&&stage!=='closed')failure=e;
        ready.resolve();end.resolve();
    }
    const onAbort=()=>stop(signal.reason);
    const check=()=>{signal.throwIfAborted();if(failure)throw failure;};
    function send(event){
        check();
        valid((socket.bufferedAmount??0)<1024*1024,'Translation send buffer exceeded.');
        socket.send(JSON.stringify(event));
    }
    function ingest({data}){
        if(failure)return;
        try{
            check();
            valid(stage!=='closed'&&typeof data==='string'&&data.length<=1024*1024&&
                (allBytes+=Buffer.byteLength(data))<=64*1024*1024&&seen.size<32768);
            const e=parseApiJson(data);
            valid(id(e.event_id)&&!seen.has(e.event_id));
            seen.add(e.event_id);
            const s=e.session;
            if(e.type==='session.created'||e.type==='session.updated'){
                valid(s?.type==='translation'&&id(s.id)&&s.model===p.model&&Number.isSafeInteger(s.expires_at)&&
                    s.expires_at>Math.floor(Date.now()/1000));
                if(e.type==='session.created'){
                    valid(stage==='connecting');
                    observation.sessionId=s.id;stage='configuring';
                    send({type:'session.update',session:{audio:{output:{language:p.language}}}});
                }else{
                    valid(stage==='configuring'&&s.id===observation.sessionId&&s.audio?.output?.language===p.language);
                    observation.reportedLanguage=s.audio.output.language;
                    stage='streaming';ready.resolve();
                }
                return;
            }
            valid(['streaming','draining'].includes(stage)&&observation.submittedBytes>0&&
                (e.session_id===undefined||e.session_id===observation.sessionId));
            if(e.type==='session.closed'){
                valid(stage==='draining'&&observation.submittedBytes===bytes&&(!s||s.id===observation.sessionId));
                observation.drainMs=Math.round(performance.now()-closing);
                stage='closed';observation.closed=true;end.resolve();return;
            }
            valid(typeof e.delta==='string'&&e.delta.isWellFormed()&&
                (e.elapsed_ms==null||Number.isSafeInteger(e.elapsed_ms)&&e.elapsed_ms>=0));
            if(e.type==='session.output_audio.delta'){
                const pcm=Buffer.from(e.delta,'base64');
                valid(pcm.length>0&&pcm.length%2===0&&pcm.toString('base64')===e.delta&&
                    (e.sample_rate===undefined||e.sample_rate===24000)&&(e.channels===undefined||e.channels===1)&&
                    (e.format===undefined||e.format==='pcm16')&&(received+=pcm.length)<=32*1024*1024);
                observation.firstAudioMs??=Math.round(performance.now()-started);
                if(stage==='draining')observation.tailBytes+=pcm.length;
                chunks.push(pcm);
            }else if(e.type==='session.output_transcript.delta')outputText+=e.delta;
            else if(e.type==='session.input_transcript.delta')inputText+=e.delta;
            else throw Error('Unsupported translation response.');
            valid(inputText.length+outputText.length<=1000000);
        }catch(e){if(stage==='closed')failure=e;stop(e);}
    }
    try{
        staged=await output.stat({bigint:true});
        signal.addEventListener('abort',onAbort,{once:true});check();
        attempt();
        socket=new Socket(endpoint,{headers:{Authorization:'Bearer '+key,'X-Client-Request-Id':receipt.clientRequestId,
            ...(p.safetyIdentifier?{'OpenAI-Safety-Identifier':p.safetyIdentifier}:{})}});
        socket.addEventListener('message',ingest);
        socket.addEventListener('error',()=>stop(Error('Translation transport failure.')));
        socket.addEventListener('close',()=>stop(Error('Translation disconnected before session.closed.')));
        await ready.promise;check();
        started=performance.now();observation.tailBytes=0;
        for(let i=0;i<bytes;i+=4800){
            const frame=input.subarray(i,i+4800);
            observation.submittedBytes+=frame.length;
            try{send({type:'session.input_audio_buffer.append',audio:frame.toString('base64')});}
            catch(e){observation.submittedBytes-=frame.length;throw e;}
            await Promise.race([end.promise,delay(Math.max(0,started+observation.submittedBytes/48-performance.now()),undefined,{signal})]);
            check();
        }
        stage='draining';closing=performance.now();
        send({type:'session.close'});
        await end.promise;check();
        valid(observation.closed&&received>0,'Missing final translation audio.');
        receipt.resourceStatus='closed';
        const startedAt=performance.now();
        const body=Buffer.concat(chunks,received),sha256=createHash('sha256').update(body).digest('hex');
        Object.assign(observation,{outputSha256:sha256,outputBytes:received,
            transcriptSha256:outputText?createHash('sha256').update(outputText).digest('hex'):null});
        await output.writeFile(body);await output.sync();await output.close();
        const publication=await publishFile(temporary,destination,{expectedBytes:received,expectedSha256:sha256,target});
        mediaTiming(startedAt,'translation-publication');
        return {publication,outputFile:destination,bytes:received,sha256,format:'pcm16le',channels:1,rate:24000,
            language:p.language,inputTranscript:inputText||null,outputTranscript:outputText||null,sessionClosed:true,
            timing:'stream-order-only',diarization:'not-provided'};
    }finally{
        signal.removeEventListener('abort',onAbort);
        try{socket?.close();}catch{}
        await output.close().catch(()=>{});
        await discardStagedArtifact(temporary,staged,target);
    }
}
