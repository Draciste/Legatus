import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildClient,runInvocation} from '../openai-agents.mjs';
import {verifyAudio} from '../openai-audio-check.mjs';
import {createHash} from 'node:crypto';
const digest=data=>createHash('sha256').update(data).digest('hex');

test('Translation waits for language, checks PCM and identity, drains tail and never replays',async t=>{
    const folder=await mkdtemp(join(tmpdir(),'legatus-řeč-'));
    const inputFile=join(folder,'元.pcm'),outputFile=join(folder,'cíl.pcm');
    t.after(()=>rm(folder,{recursive:true,force:true}));
    const request={model:'gpt-realtime-translate',language:'cs',safetyIdentifier:'public-fixture-value'};
    const fixture=Buffer.from([1,0,9,0]),audio=fixture.toString('base64');
    const before=process.exitCode;
    t.after(()=>process.exitCode=before);
    const client=await buildClient('test',new URL('../agents-sdk/',import.meta.url),()=>{throw Error('Unexpected HTTP');});
    for(const mode of ['truncated','header','denied','wrong-id','language','send-failed','disconnect','duplicate','channels','odd','noaudio','close-id','ok']){
        await writeFile(inputFile,mode==='truncated'?fixture.subarray(1):mode==='header'?Buffer.from('RIFF'):fixture);
        const sent=[],out=[];
        let starts=0,ix=0;
        const session={id:'a',type:'translation',model:request.model,audio:{output:{language:'en'}},expires_at:Math.floor(Date.now()/1000)+600};
        client.WebSocketTransport=class Peer extends EventTarget{
            constructor(url,options){
                super();starts++;
                assert.equal(url,'wss://api.openai.com/v1/realtime/translations?model='+request.model);
                assert.equal(options.headers['OpenAI-Safety-Identifier'],request.safetyIdentifier);
                queueMicrotask(()=>this.event('session.created',{session}));
            }
            close(){}
            event(type,p={}){
                const data=JSON.stringify({type,event_id:'ev_'+ix++,...p});
                this.dispatchEvent(new MessageEvent('message',{data}));
            }
            send(value){
                const m=JSON.parse(value);sent.push(m);
                if(m.type==='session.update'){
                    assert.equal(m.session.audio.output.language,'cs');
                    if(mode==='denied')return this.event('error');
                    this.event('session.updated',{session:{...session,id:mode==='wrong-id'?'b':'a',audio:mode==='language'?session.audio:m.session.audio}});
                }else if(m.type==='session.input_audio_buffer.append'){
                    assert.equal(m.audio,audio);
                    if(mode==='send-failed')throw Error('Socket refused input');
                    if(mode==='disconnect')return this.dispatchEvent(new Event('close'));
                    this.event('session.input_transcript.delta',{delta:'茶'});
                    if(mode==='duplicate')this.event('session.output_transcript.delta',{event_id:'ev_0',delta:'x'});
                }else if(m.type==='session.close'){
                    this.event('session.output_transcript.delta',{delta:'čaj'});
                    if(mode!=='noaudio')this.event('session.output_audio.delta',{delta:mode==='odd'?'Ag==':audio,channels:mode==='channels'?2:1,format:'pcm16'});
                    this.event('session.closed',mode==='close-id'?{session_id:'other'}:{});
                }
            }
        };
        process.exitCode=0;
        await runInvocation(client,{action:'realtime.translate',timeoutSeconds:2,inputFile,outputFile,request},x=>out.push(x));
        const result=out.at(-1);
        assert.equal(starts,['truncated','header'].includes(mode)?0:1,mode+JSON.stringify(result));
        if(['wrong-id','language','denied'].includes(mode))assert.deepEqual(sent.map(e=>e.type),['session.update']);
        if(mode==='ok'){
            assert.equal(process.exitCode,0,JSON.stringify(result));
            assert.equal(result.data.inputTranscript,'茶');
            assert.equal(result.data.outputTranscript,'čaj');
            assert.equal(result.receipt.translation.semanticQuality,'unverified');
            assert.deepEqual(await readFile(outputFile),fixture);
            assert.equal(result.receipt.translation.tailBytes,fixture.length);
            assert.equal(result.receipt.translation.outputSha256,digest(fixture));
            assert.equal(result.receipt.translation.transcriptSha256,digest('čaj'));
            for(const k of ['firstAudioMs','drainMs'])assert.ok(result.receipt.translation[k]>=0);
            const checked=await verifyAudio({file:outputFile,format:'pcm',sha256:digest(fixture),
                translation:{result,language:'cs',sourceSha256:digest(fixture),phrases:['C\u030caj']}});
            assert.deepEqual(checked.translation.concerns,[]);
            assert.equal(checked.translation.semanticQuality,'unverified');
        }else{
            assert.equal(process.exitCode,1,mode);
            if(mode==='send-failed')assert.equal(result.receipt.translation.submittedBytes,0);
            assert.deepEqual(await readdir(folder),['元.pcm']);
        }
    }
});

test('A complete translation can omit a city or add words absent from playback',async t=>{
    const folder=await mkdtemp(join(tmpdir(),'legatus-řeč-'));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    const pcm=Buffer.alloc(9600),file=join(folder,'en.pcm');
    pcm.writeInt16LE(-300,0);pcm.writeInt16LE(768,9598);
    await writeFile(file,pcm);
    const sha256=digest(pcm),sourceSha256=digest('source'),outputTranscript='Good day, today is lovely. I’m here';
    const data={bytes:pcm.length,sha256,format:'pcm16le',channels:1,rate:24000,language:'en',sessionClosed:true,outputTranscript};
    const s={model:'gpt-realtime-translate',sessionId:'u',sourceBytes:160800,submittedBytes:160800,sourceSha256,
        requestedLanguage:'en',reportedLanguage:'en',closed:true,outputBytes:data.bytes,outputSha256:sha256,transcriptSha256:digest(outputTranscript)};
    const result={data,receipt:{action:'realtime.translate',resourceStatus:'closed',translation:s}};
    const spec={file,sha256,format:'pcm',translation:{result,sourceSha256,language:'en',phrases:['PRAGUE','day','love'],heard:'Good day, today is lovely.'}};
    const v=await verifyAudio(spec);
    assert.equal(v.state,'review');
    assert.deepEqual(v.translation.missingReported,['PRAGUE','love']);
    assert.deepEqual(v.translation.missingHeard,['PRAGUE','love']);
    assert.equal(v.translation.matchesPlayback,false);
    assert.equal(v.translation.signal.durationMs,200);
    assert.equal(v.translation.signal.longestInternalQuietMs,9596/48);
    assert.equal(v.contentVerified,false);
    for(const change of [
        a=>a.translation.result.data.outputTranscript='Prague',
        a=>a.translation.result.data.bytes++,
        a=>a.translation.result.receipt.translation.submittedBytes--,
        a=>a.translation.result.receipt.translation.outputSha256=sourceSha256,
        a=>a.translation.sourceSha256=sha256,a=>a.translation.language='cs',
        a=>a.translation.result.receipt.translation.reportedLanguage='fr',
        a=>a.translation.phrases=[''],a=>delete a.sha256]){
        const x=structuredClone(spec);change(x);
        await assert.rejects(verifyAudio(x),/translation/i);
    }
    data.outputTranscript='In Prague, 120.45 kg';s.transcriptSha256=digest(data.outputTranscript);
    spec.translation.phrases=['Prague','20','120','45','120.45'];
    delete spec.translation.heard;
    assert.deepEqual((await verifyAudio(spec)).translation.missingReported,['20','120','45']);
    delete s.outputSha256;delete s.outputBytes;delete s.transcriptSha256;
    spec.translation.phrases=['Prague'];
    assert.deepEqual((await verifyAudio(spec)).translation.concerns,['legacy-unbound-transcript']);
    pcm.fill(0);await writeFile(file,pcm);
    data.sha256=spec.sha256=digest(pcm);
    assert.ok((await verifyAudio(spec)).translation.concerns.includes('digital-silence'));
});
