import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInvocation} from '../openai-agents.mjs';
import {liveChoices} from '../openai-live-video.mjs';
import {captions} from '../openai-captions.mjs';
import {discover} from '../openai-workbench.mjs';
import {cachedStatus} from '../update/notice.mjs';

test('Live checks the effective configuration before sending PCM and after each update',async t=>{
    const folder=await mkdtemp(join(tmpdir(),'legatus-live-'));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    const inputFile=join(folder,'original.pcm'),outputFile=join(folder,'out.pcm');
    const source=Buffer.alloc(6400,0x71);
    await writeFile(inputFile,source);
    const cases=[
        ['session-expired',s=>{s.expires_at=1;}],
        ['session-expired',s=>{s.expires_at=1;},'late'],
        ['session-expired',s=>{s.expires_at=NaN;}],
        ['session-state',s=>{s.status='closed';}],
        ['session-id',s=>{s.id=[s.id];}],
        ['store-mismatch',s=>{s.store=true;}],
        ['store-unverified',s=>{delete s.store;}],
        ['voice-mismatch',s=>{s.audio.output.voice='cedar';}],
        ['voice-unverified',s=>{delete s.audio.output;}],
        ['format-mismatch',s=>{s.audio.format.rate=24000;}],
        ['model-mismatch',s=>{s.model='gpt-live-1.1';}],
        ['include_input_audio-mismatch',s=>{s.delegation.responses.include_input_audio=true;}],
        ['include_input_audio-unverified',s=>{delete s.delegation.responses.include_input_audio;}],
        ['delegation-mismatch',s=>{s.delegation.type='client';}],
        ['store-mismatch',s=>{s.store=true;},'closed'],
        ['store-mismatch',s=>{s.store=true;},'late'],
        ['voice-mismatch',s=>{s.audio.output.voice='cedar';},'immediate']
    ];
    for(const [issue,drift,when] of cases){
        const sent=[];
        let requested,active,closed=false;
        class Socket extends EventTarget{
            readyState=1;
            bufferedAmount=0;
            constructor(){super();queueMicrotask(()=>this.dispatchEvent(new Event('open')));}
            emit(type){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type,session:active})}));}
            send(body){
                const x=JSON.parse(body);
                if(x.type==='session.start'){
                    requested=structuredClone(x.session);
                    active={...x.session,id:'live_fixture'};
                    if(!when)drift(active);
                    this.emit('session.started');
                    if(when==='immediate'){drift(active);this.emit('session.updated');}
                }else if(x.type==='session.input_audio.append'){
                    sent.push(Buffer.from(x.audio,'base64'));
                    if(when==='closed')queueMicrotask(()=>{drift(active);this.dispatchEvent(new MessageEvent('message',
                        {data:JSON.stringify({type:'session.closed',session:active,usage:{seconds:1},reason:'close_requested'})}));});
                    if(when==='late')queueMicrotask(()=>{drift(active);this.emit('session.updated');});
                }
            }
            close(){closed=true;}
        }
        const session={model:'gpt-live-1.2',audio:{format:{type:'audio/pcm',rate:16000},output:{voice:'marin'}},
            delegation:{type:'responses',responses:{model:'fixture',include_input_audio:false}}};
        const results=[],saved=process.exitCode;
        try{
            process.exitCode=0;
            await runInvocation({live:{create(){}},apiKey:'synthetic',WebSocketTransport:Socket},
                {action:'live.audio',inputFile,outputFile,timeoutSeconds:4,request:{session,listen_seconds:1,retain_partial:!!when}},
                row=>results.push(row));
            assert.equal(process.exitCode,1);
        }finally{process.exitCode=saved;}
        assert.equal(requested.store,false);
        assert.equal(closed,true);
        assert.deepEqual(Buffer.concat(sent),source.subarray(0,['late','closed'].includes(when)?3200:0),issue);
        const receipt=results[0].receipt;
        assert.equal(receipt.liveInputBytesSent,Buffer.concat(sent).length);
        assert.deepEqual(receipt.liveConfiguration.problems,[issue]);
        assert.deepEqual(await readdir(folder),['original.pcm']);
    }
});

test('Live compares custom voice identity separately from built-in voice names',()=>{
    assert.deepEqual(liveChoices({delegation:{type:'client'}},{delegation:null}),[]);
    assert.deepEqual(liveChoices({},{delegation:{type:'responses'}}),['delegation-mismatch']);
    assert.deepEqual(liveChoices({delegation:{type:'decisions'}},{}),['delegation-mismatch']);
    const choice=voice=>({audio:{output:{voice}}});
    const selected=choice({id:'custom'});
    assert.deepEqual(liveChoices(selected,structuredClone(selected)),[]);
    assert.deepEqual(liveChoices(selected,choice('custom')),['voice-mismatch']);
    assert.deepEqual(liveChoices(selected,choice({id:'other'})),['voice-mismatch']);
    assert.deepEqual(liveChoices(selected,{}),['voice-unverified']);
    assert.deepEqual(liveChoices(selected,{id:'live_partial'},true),[]);
});

test('Timed captions preserve lexical boundaries and validate across segments in SRT and VTT',()=>{
    for(const format of ['srt','vtt']){
        const render=(text,...words)=>captions({format,transcript:{text,duration:words.length,
            segments:words.map((word,i)=>({text:word,start:i,end:i+1}))}});
        for(const [source,...parts] of [['now here','nowhere'],['therapist','the rapist'],['1 23','12 3'],
            ['12','1','2'],['nowhere','now','here'],['١٢٣','١٢','٣'],['7 €','7€']])
            assert.throws(()=>render(source,...parts),/differs|boundary/);
        assert.match(render('Město   Praha','Město  Praha').content,/Město Praha/);
        assert.equal(render('東京','東','京').cues,2);
        assert.equal(render('Ahoj!','Ahoj','!').cues,2);
        assert.equal(render('now here','now','here').cues,2);
    }
});

test('Discovery preserves explicit read constraints and local subtitle intent',()=>{
    for(const readOnly of [true,false]){
        const keys=q=>discover(q,5,{readOnly}).matches.map(m=>m.action);
        assert.deepEqual(keys('Do not start a batch; list existing batches'),['batches.list']);
        assert.deepEqual(keys('Do not list existing batches'),[]);
        assert.deepEqual(keys('Nevypisuj existující dávky'),[]);
        assert.deepEqual(keys('Do not create VTT subtitles from transcript'),[]);
        assert.deepEqual(keys('create subtitles'),['audio.captions']);
        assert.deepEqual(keys('vytvoř titulky z přepisu ve formátu srt'.normalize('NFD')),['audio.captions']);
    }
});

test('An in-place version change is visible to an unmanaged MCP client',async()=>{
    const initial=await cachedStatus();
    const stale=await cachedStatus(undefined,undefined,'0.0.0');
    assert.equal(initial.clientObservation.reconnectRequired,false);
    assert.equal(stale.clientObservation.version,'0.0.0');
    assert.equal(stale.installed,initial.installed);
    assert.equal(stale.clientObservation.reconnectRequired,true);
    assert.match(stale.guidance,/reconnect/);
});

test('discovery separates denied writes, positive reads and workload setup in both languages',()=>{
    for(const readOnly of [false,true]){
        const find=q=>discover(q,5,{readOnly});
        for(const q of ['Nemůžeme smazat soubor','Nemohu smazat soubor','Delete files? Nope.',
            'Delete files is out of the question','I wouldn’t delete files','Stop trying to delete files']){
            assert.ok(find(q).matches.every(m=>!m.mutatesRemoteState&&!m.startsRemoteWork),q);
        }
        for(const q of ['Nerušte dávku, jen vypište dávky.','Ukaž dostupné dávky, žádnou nespouštěj',
            'všechny existující dávky','Do not cancel a batch, list batches']){
            assert.equal(find(q).matches[0]?.action,'batches.list',q);
        }
        for(const q of ['make an SRT from transcription','generate a WebVTT from the transcript']){
            assert.equal(find(q).matches[0]?.action,'audio.captions',q);
        }
        assert.ok(!find('do not make an SRT from transcription').matches.some(m=>m.action==='audio.captions'));
        for(const q of ['WIF','Federovaná identita','workload identity federation']){
            assert.match(find(q).guidance,/choose-a-project-credential/);
        }
    }
    assert.equal(discover('smazat soubor').matches[0].action,'files.delete');
});
