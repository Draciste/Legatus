import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,mkdtemp,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {operationCatalog} from '../openai-agents.mjs';
import {run} from './invoke-fixture.mjs';

const action='audio.transcriptions.create', model='gpt-transcribe';
const plain={text:'Dobrý den, dnes je v Praze krásně.',languages:[{code:'cs'}],usage:{type:'duration',seconds:4}};
const consumed=data=>async(i,url,opt)=>{
    const form=await new Request(url,{...opt,duplex:'half'}).formData();
    assert.equal(form.get('file').size,160844);
    return data;
};
async function fixture(t){
    const dir=await mkdtemp(join(tmpdir(),'Legatus Ž 🎧 '));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const wav=Buffer.alloc(160844);
    wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);
    wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
    const inputFile=join(dir,'hláska.wav');
    await writeFile(inputFile,wav);
    return {inputFile,wav};
}

test('Transcription sends the actual WAV once and separates requested format, language, speakers, timing and rounded usage',async t=>{
    const {inputFile,wav}=await fixture(t);
    const received=[];
    const capture=async (i,url,opt)=>{
        const form=await new Request(url,{...opt,duplex:'half'}).formData();
        const file=form.get('file');
        received.push({type:file.type,bytes:Buffer.from(await file.arrayBuffer()),model:form.get('model'),
            format:form.get('response_format'),languages:form.getAll('languages[]')});
        return plain;
    };
    for(const options of [{inputFile},{inputFile,inputMediaType:'audio/wav'}]){
        const v=await run(action,{model,languages:['cs','en'],response_format:'json'},options,capture);
        assert.equal(v.exit,0);
        const r=v.receipt;
        assert.equal(r.sourceSha256,createHash('sha256').update(wav).digest('hex'));
        assert.equal(r.sourceBytes,160844);
        assert.equal(r.transcriptEvidence.mediaType,'audio/wav');
        assert.equal(r.transcriptSourceAudio.seconds,3.35);
        assert.equal(r.transcriptDurationUsageVerification.state,'consistent-with-input');
        assert.equal(r.transcriptEvidence.usageSeconds,4);
        assert.equal(r.transcriptEvidence.requestedFormat,'json');
        assert.equal(r.transcriptEvidence.speakerLabels,'unverified');
        assert.equal(r.transcriptEvidence.wordTimings,'unverified');
        assert.equal(r.transcriptEvidence.languages,'reported');
        assert.equal(r.transcriptEvidence.semanticAccuracy,'unverified');
    }
    const expected={type:'audio/wav',bytes:wav,model,format:'json',languages:['cs','en']};
    assert.deepEqual(received,[expected,expected]);
    assert.ok(operationCatalog()[action].localOptions.includes('inputMediaType'));
    for(const patch of [{languages:[]},{languages:undefined}]){
        const {receipt:r,exit}=await run(action,{model},{inputFile},consumed({...plain,...patch}));
        assert.equal(exit,0);
        assert.equal(r.transcriptEvidence.languages,Array.isArray(patch.languages)?'unknown':'unreported');
    }
});

test('Transcription rejects unsupported migrations before a paid upload without hiding valid legacy evidence',async t=>{
    const {inputFile}=await fixture(t);
    for(const patch of [{language:'cs'},{language:'cs',languages:['cs']},{languages:['cs-CZ']},{languages:['']},
        {language:'eng',model:'whisper-1'},{model:'whisper-1',include:['logprobs']},{include:['tokens']},
        {model:'gpt-4o-transcribe-diarize',known_speaker_names:['a'],known_speaker_references:[]},
        {model:'gpt-4o-transcribe-diarize',known_speaker_names:['a'],known_speaker_references:['https://example.test']},
        {response_format:'verbose_json'},{response_format:'diarized_json'},{response_format:''},{model:'gpt-live-transcribe'},
        {timestamp_granularities:['word']},{known_speaker_names:['A']},{stream:true},{languages:null},
        {model:'whisper-1',response_format:'diarized_json'},{model:'whisper-1',response_format:'verbose_json',timestamp_granularities:['foo']},
        {model:'gpt-4o-transcribe-diarize',response_format:'verbose_json'},{model:'gpt-4o-transcribe',languages:['cs']}]){
        const v=await run(action,{model,...patch},{inputFile},plain);
        assert.equal(v.dispatch,'not-attempted',JSON.stringify(patch));
        assert.deepEqual(v.calls,[]);
    }
    for(const inputMediaType of ['audio/ogg','audio/pcm','text/plain','audio/wav\nmore'])
        assert.deepEqual((await run(action,{model},{inputFile,inputMediaType},plain)).calls,[]);
    const v=await run(action,{model:'gpt-4o-transcribe-diarize',response_format:'diarized_json'},{inputFile},
        consumed({text:'test',duration:3.35,segments:[{type:'transcript.text.segment',speaker:'A',text:'test',start:0,end:2,id:'seg_1'}]}));
    assert.equal(v.exit,0);
    assert.equal(v.receipt.transcriptEvidence.speakerLabels,'reported');
    assert.equal(v.receipt.transcriptEvidence.segmentTimings,'reported');
    assert.equal(v.receipt.transcriptEvidence.wordTimings,'unverified');
    const words=await run(action,{model:'whisper-1',response_format:'verbose_json',timestamp_granularities:['word']},{inputFile},
        consumed({language:'english',text:'test',duration:3.35,words:[{word:'test',start:0,end:1}]}));
    assert.equal(words.exit,0);
    const lost=await run(action,{model},{inputFile},plain);
    assert.equal(lost.exit,1);
    assert.equal(lost.receipt.sourceSha256,undefined);
    assert.equal(words.receipt.transcriptEvidence.wordTimings,'reported');
    assert.equal(words.receipt.transcriptEvidence.speakerLabels,'unverified');
});

test('Legacy speaker chunking is checked at the actual sample boundary before a paid WAV upload',async t=>{
    const {inputFile,wav}=await fixture(t);
    const diarize='gpt-4o-transcribe-diarize';
    for(const [extra,auto] of [[0,false],[1,false],[1,true]]){
        const frames=30*24000+extra;
        const bytes=Buffer.alloc(44+frames*2);
        wav.copy(bytes,0,0,44);
        bytes.writeUInt32LE(bytes.length-8,4);
        bytes.writeUInt32LE(bytes.length-44,40);
        await writeFile(inputFile,bytes);
        const v=await run(action,{model:diarize,...(auto?{chunking_strategy:'auto'}:{})},{inputFile},async(i,url,opt)=>{
            const form=await new Request(url,{...opt,duplex:'half'}).formData();
            assert.equal(form.get('file').size,bytes.length);
            assert.equal(form.get('chunking_strategy'),auto?'auto':null);
            return {text:'test'};
        });
        if(extra&&!auto){
            assert.equal(v.dispatch,'not-attempted');
            assert.deepEqual(v.calls,[]);
        }else{
            assert.equal(v.exit,0);
            assert.equal(v.receipt.transcriptSourceAudio.seconds,frames/24000);
        }
    }
});
