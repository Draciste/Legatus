import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {planBatchRecovery} from '../openai-batch-recovery.mjs';
import {readRemote} from '../openai-recovery.mjs';

async function exercise(endpoint,bodies,publish,line=(i)=>'id_'+i){
    const dir=await mkdtemp(join(tmpdir(),'legatus-čeká-'));
    try{
        const save=async(fileId,rows)=>{
            const path=join(dir,fileId+'.jsonl'), text=rows.map(o=>JSON.stringify(o)+'\n').join('');
            await writeFile(path,text,{flag:'wx'});
            return {fileId,path,sha256:createHash('sha256').update(text).digest('hex'),bytes:Buffer.byteLength(text)};
        };
        const items=bodies.map((body,i)=>({url:endpoint,method:'POST',custom_id:'key_'+i,body}));
        const data=await save('file-in',items);
        const errors=await save('file-err',items.map(({custom_id},i)=>({id:line(i),custom_id,response:null,
            error:{code:'batch_expired',message:'Expired'}})).reverse());
        const batch={id:'batch_a',object:'batch',endpoint,input_file_id:data.fileId,error_file_id:errors.fileId,
            status:'expired',request_counts:{total:items.length,completed:0,failed:items.length}};
        const wait={kind:'result',receipt:{action:'batches.wait',requestedId:batch.id,httpStatus:200},
            data:{batch,files:[{type:'error',...errors}]}};
        const input={kind:'result',receipt:{action:'files.content',requestedId:data.fileId,httpStatus:200},data};
        const retryPath=join(dir,'retry.jsonl');
        const preview=await planBatchRecovery({wait,input,preview:true});
        await assert.rejects(readFile(retryPath),{code:'ENOENT'});
        const decision=await planBatchRecovery({wait,input,retryPath});
        for(const row of [preview,decision]){
            assert.equal(row.submitted,false);
            assert.equal(row.canPublish,publish,JSON.stringify(row.invalidRetryReasons));
            assert.equal(row.countsMatch,true);
        }
        if(publish)assert.deepEqual(await readFile(retryPath),await readFile(data.path));
        else await assert.rejects(readFile(retryPath),{code:'ENOENT'});
        return decision;
    }finally{await rm(dir,{recursive:true,force:true});}
}

test('Batch edit recovery distinguishes stored continuations from invalid sources, including a bad middle row',async()=>{
    const image={file_id:'file-ref'},other={image_url:'https://example.test/one.png'};
    const good={model:'gpt-image-2.6-flare',prompt:'upravit',images:[image]};
    const run=(variant,yes)=>exercise('/v1/images/edits',[good,{prompt:good.prompt,model:good.model,...variant},good],yes);
    for(const variant of [{previous_request_id:'req_example'},{images:[image,other]},{images:Array(16).fill(image)},
        {images:[image],encrypted_edit_state:'fixture',store:false}])await run(variant,true);
    for(const variant of [{images:[{}]},{images:[{...image,...other}]},{images:[image,null]},{image:'name'},{images:Array(17).fill(image)},
        {images:[{image_url:'https://user@example.com/'}]},{previous_request_id:' '},{images:[image],mask:{}},
        {images:[image],encrypted_edit_state:'trial',previous_request_id:'req_1'}]){
        const bad=await run(variant,false);
        assert.equal(bad.invalidRetryIds[0],'key_1');
        assert.match(bad.invalidRetryReasons[0].field,/^body\.(image|mask|previous_request_id|encrypted_edit_state)/);
    }
});
test('Batch trace warnings count missing and reused IDs even beyond the sample without changing custom IDs',async()=>{
    const result=await exercise('/v1/responses',Array(32).fill({model:'fixture',input:'ok'}),true,
        i=>i%2===0?'internal':undefined);
    assert.deepEqual(result.binding.warningCounts,{missing:16,reused:15});
    assert.equal(result.binding.warnings.length,12);
    assert.equal(result.tally.expiredUnexecuted,32);
});
test('Embedding retries count vectors separately from tokens, requests and bytes',async()=>{
    const run=(inputs,yes)=>exercise('/v1/embeddings',inputs.map(input=>({model:'text-embedding-3-small',input})),yes);
    for(const unit of ['test',[1,2]]){
        assert.equal((await run([Array(2048).fill(unit)],true)).embeddingInputs,2048);
        const row=await run([Array(2049).fill(unit)],false);
        assert.match(row.invalidRetryReasons[0].field,/input/);
        const full=Array(25).fill(Array(2000).fill(unit));
        for(const n of [49999,50000,50001]){
            const rows=[...full.slice(0,-1),Array(n-48000).fill(unit)];
            const inventory=await run(rows,n<=50000);
            assert.equal(inventory.embeddingInputs,n);
            assert.deepEqual(inventory.limitIssues,n>50000?['batch-embedding-input-count']:[]);
        }
    }
    const flat=await run([Array(3800).fill(3)],true);
    assert.equal(flat.embeddingInputs,1);
    assert.equal(flat.longTokenVectors,1);
    await run([Array(8192).fill(3)],true);
    await run([Array(8193).fill(3)],false);
    await run([Array(38).fill(Array(8000).fill(1))],false);
    await run([[[1,2],[-1]]],false);
    await run([['one',' ']],false);
});
test('Partial batch progress names missing evidence and never derives not-started items from counts',async()=>{
    for(const [status,err,out,reasons] of [['expired',null,'file-out',['missing-error-file']],
        ['cancelled','file-err',null,['missing-output-file']],['expired','file-err','file-out',[]],
        ['in_progress',null,null,[]]]){
        const batch={id:'batch_test',object:'batch',status,request_counts:{total:5,completed:2,failed:1},
            input_file_id:'file-in',error_file_id:err,output_file_id:out};
        const client={batches:{retrieve:()=>({asResponse:async()=>Response.json(batch)})}};
        const {batchProgress:p}=await readRemote(client,{resourceId:batch.id,project:'proj_x'});
        assert.deepEqual(p.reviewReasons,reasons);
        assert.equal(p.reviewRequired,Boolean(reasons.length));
        assert.deepEqual([p.counts,p.unresolved,p.notStarted],[batch.request_counts,2,null]);
    }
});
