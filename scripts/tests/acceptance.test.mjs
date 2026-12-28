import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {run} from './invoke-fixture.mjs';
import {reviewResult} from '../openai-acceptance.mjs';

const judge=async(action,input,data,criteria,wrong,options={})=>{
    const media=action==='provenance.create';
    const envelope=await run(action,media?{}:input,options,media?async(i,url,opts)=>{
        const form=await new Request(url,{...opts,duplex:'half'}).formData();
        const bytes=await [...form.values()].find(x=>x instanceof File).arrayBuffer();
        assert.equal(createHash('sha256').update(Buffer.from(bytes)).digest('hex'),input.sourceSha256);
        return data;
    }:data);
    assert.equal(envelope.exit,0,JSON.stringify(envelope.records));
    const query={action,input,envelope,criteria,clientRequestId:envelope.receipt.clientRequestId};
    assert.equal((await reviewResult(query)).state,'met');
    assert.equal((await reviewResult({...query,criteria:wrong})).state,'not-met');
    for(const variant of [{clientRequestId:'wrong'},{input:{...input,extra:'other'}},{envelope:{...envelope,data:{...data,extra:'other'}}}])
        await assert.rejects(reviewResult({...query,...variant}),/identity/);
    await assert.rejects(reviewResult({...query,criteria:[...criteria,...criteria]}));
};
test('Result review rechecks the supplied key, refusal, answer type, score and unchanged identifiers',async()=>{
    const model='fixture',usage={input_tokens:4,output_tokens:2,total_tokens:6,
        input_tokens_details:{cached_tokens:2,cache_write_tokens:1},output_tokens_details:{reasoning_tokens:1}};
    const scores=[{value:0,label:'low',probability:0.75},{value:1,label:'high',probability:0.25}];
    const choices=[{value:true,probability:0.75},{value:'true',probability:0.25}];
    const questions=[{type:'score',levels:[{label:'low'},{label:'high'}]},{type:'choice',choices:[{value:true},{value:'true'}]},
        {type:'predicate'}].map((v,i)=>({...v,instructions:'Assess item '+i}));
    const input={model,input:'example',questions};
    const answers=[{type:'score',probabilities:scores,score:0.25,confidence:0.75},
        {type:'choice',choice:true,confidence:0.75,probabilities:choices},{type:'predicate',probability:0.3}];
    const criteria=[{type:'score',min:0,max:0.25,minConfidence:0.6},{type:'choice',expected:true,minConfidence:0.75},
        {type:'predicate',expected:false,threshold:0.5}];
    const wrong=[{...criteria[0],max:0.24},{...criteria[1],expected:'true'},{...criteria[2],threshold:0.3}];
    const action='decisions.create';
    await judge(action,input,{model,usage,answers},criteria,wrong);
    const envelope=await run(action,input,{}, {model,usage,answers:[...answers.slice(0,2),{type:'refusal'}]});
    assert.deepEqual((await reviewResult({action,envelope,criteria,input,clientRequestId:envelope.receipt.clientRequestId})).failed,[2]);
});
test('Result review keeps moderation thresholds and media provenance apart from content truth',async t=>{
    const model='omni-moderation-latest';
    const categories=['harassment','harassment/threatening','hate','hate/threatening','illicit','illicit/violent',
        'self-harm','self-harm/instructions','self-harm/intent','sexual','sexual/minors','violence','violence/graphic'];
    const map=v=>Object.fromEntries(categories.map(c=>[c,v]));
    const row={flagged:false,categories:map(false),category_scores:map(0.01),category_applied_input_types:map(['text'])};
    await judge('moderations.create',{model,input:'hello'},{id:'mod_1',model,results:[row]},
        [{flagged:false,categories:{hate:false},scoreLimits:{hate:[0,0.01]}}],[{flagged:false,scoreLimits:{hate:[0,0.009]}}]);
    const folder=await mkdtemp(join(tmpdir(),'legatus-criteria-'));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    const media='%PDF-fixture',inputFile=join(folder,'元.pdf');
    await writeFile(inputFile,media);
    const sourceSha256=createHash('sha256').update(media).digest('hex');
    await judge('provenance.create',{sourceSha256,mediaType:'application/pdf'},
        {object:'content_provenance_check',created_at:1,results:[{type:'c2pa',outcome:'not_detected',
            validation_state:'not_present',model:null,issuer:null,generated_at:null}]},
        [{type:'c2pa',outcome:'not_detected',validationState:'not_present'}],
        [{type:'c2pa',outcome:'detected',validationState:'trusted'}],{inputFile});
});
