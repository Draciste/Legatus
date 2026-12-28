import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildClient,runInvocation} from '../openai-agents.mjs';

const sdk=fileURLToPath(new URL('../agents-sdk/',import.meta.url));
const model=(id,created=0)=>({id,created,object:'model',owned_by:'fixture'});
const page=(rows,more=false)=>({data:rows,object:'list',first_id:rows[0]?.id??null,last_id:rows.at(-1)?.id??null,has_more:more});
async function send(request,pages,action='models.list',id) {
    const calls=[],emitted=[],prior=process.exitCode;
    const client=await buildClient('test',sdk,async url=>{
        const i=calls.length;
        calls.push(Object.fromEntries(new URL(url).searchParams));
        const [payload,project='proj_example']=pages[i];
        return Response.json(payload,{headers:{'openai-project':project,'x-request-id':'req_fixture_'+i}});
    },'admin-test');
    try{
        process.exitCode=0;
        await runInvocation(client,{action,request,id},x=>emitted.push(x));
        return {calls,code:process.exitCode,...emitted.at(-1)};
    }finally{process.exitCode=prior;}
}
test('Model inventory binds SDK query, account, page boundaries and ordered creation ties',async()=>{
    const a=model('ft:gpt-4.1:test',0),b=model('gpt-4.1',0),c=model('c',1);
    const req={limit:1,order:'asc',max_pages:3};
    const positive=await send(req,[[page([a],true)],[page([b],true)],[page([c])]]);
    assert.equal(positive.code,0);assert.deepEqual(positive.data.data,[a,b,c]);
    assert.deepEqual(positive.calls,[{limit:'1',order:'asc'},{limit:'1',order:'asc',after:a.id},{limit:'1',order:'asc',after:b.id}]);
    assert.equal(positive.receipt.pagination.complete,true);
    assert.deepEqual(positive.receipt.modelLifecycle.map(r=>r.model),[a.id,b.id,c.id]);
    assert.equal((await send({...req,max_pages:1},[[page([a],true)]])).receipt.pagination.nextPage,a.id);
    assert.equal((await send({...req,after:a.id},[[page([b])]])).receipt.pagination.state,'suffix');
    assert.equal((await send({},[[{object:'list',data:[a]}]])).receipt.pagination.complete,false);
    for(const entry of [[page([a])],[page([model('a')])],[page([b]),'proj_wrong'],[page([],true)],
        [page([b,c])],[{...page([b]),last_id:a.id}],[{...page([b]),first_id:'bad'}],
        [page([{...b,owned_by:undefined}])],[page([{...b,created:undefined}])]]){
        const result=await send(req,[[page([a],true)],entry]);
        assert.equal(result.code,1,JSON.stringify(entry));assert.equal(result.calls.length,2);
        assert.equal(result.receipt.pagination.complete,false);
        assert.ok(result.receipt.pagination.issue);
    }
    for(const input of [{limit:10001},{limit:0},{order:'ASC'},{max_pages:101},{limit:true},{after:'x/y'},{unknown:1}])
        assert.equal((await send(input,[])).calls.length,0);
    const upper=await send({limit:10000},[[page([])]]);
    assert.equal(upper.code,0);assert.equal(upper.receipt.pagination.complete,true);
});
test('Project rate counters distinguish omissions, exact zero, and each unusable optional field',async()=>{
    const sample={object:'project.rate_limit',model:'gpt-4.1',id:'rl_123',max_requests_per_1_minute:12,max_tokens_per_1_minute:25000};
    const scan=fields=>send({},[[page([{...sample,...fields}])]],'admin.projects.rates.list','proj_example');
    const omitted=(await scan({})).receipt.rateLimits;
    assert.equal(omitted.entries[0].counters.max_images_per_1_minute.state,'unknown');
    for(const field of ['max_images_per_1_minute','max_audio_megabytes_per_1_minute','max_requests_per_1_day','batch_1_day_max_input_tokens']){
        for(const value of [0,null,'1',-1,1.1,false,2**53]){
            const out=await scan({[field]:value});
            assert.equal(out.code,value===0?0:1,field+' '+value);
            const {entries,invalid}=out.receipt.rateLimits;
            assert.equal(entries[0].tokensPerMinute,25000);
            assert.equal(entries[0].counters[field].state,value===0?'verified':'invalid');
            assert.deepEqual(invalid,value===0?[]:[{id:'rl_123',field}]);
        }
    }
});

// Independently retained input controls, including required argument IDs and paths.
// Every positive case must reach the SDK. Merely seeing an error is insufficient.
const controls={
    "agents.create":[{},{"model":"gpt-6.3-astra"},["model"]],
    "audio.speech.create":[{},{"model":"tts-1","input":"ahoj","voice":"alloy"},["voice"]],
    "batches.create":[{},{"input_file_id":"file_X","endpoint":"/v1/responses","completion_window":"24h"},["endpoint"]],
    "containers.create":[{},{"name":"laboratorní vzorek"},["name"]],
    "conversations.items.create":[{"id":"conv_X"},{"items":[{"role":"user","content":"A"}]},["items"]],
    "conversations.update":[{"id":"conv_X"},{"metadata":{"label":"a"}},["metadata"]],
    "decisions.create":[{},{"input":"A","questions":[{"type":"predicate","instructions":"Contains A?"}],"model":"gpt-6-luna"},["model","questions","input"]],
    "embeddings.create":[{},{"model":"text-embedding-3-small","input":"město"},["input"]],
    "environments.create":[{"idempotencyKey":"fixture_1"},{"environment":{"type":"openai_hosted"}},["environment"]],
    "images.edit":[{},{"model":"gpt-image-2.6-flare","prompt":"hodiny","images":[{"file_id":"file_x"}]},["prompt"]],
    "images.generate":[{},{"model":"gpt-image-2.6-flare","prompt":"hodiny"},["model","prompt"]],
    "live.create":[{},{"session":{"model":"gpt-live-1.2"},"transport":{"type":"webrtc","sdp":"v=0\r\n"}},["session","transport"]],
    "moderations.create":[{},{"input":"A"},["input"]],
    "responses.compact":[{},{"model":"gpt-6.3-astra","input":[{"role":"user","content":"A"}]},["model"]],
    "sessions.events.create":[{"id":"sess_X"},{"events":[{"type":"message","role":"user","content":"Kdy?"}]},["events"]],
    "skills.update":[{"id":"skill_X"},{"default_version":"2"},["default_version"]],
    "uploads.complete":[{"id":"upload_123"},{"part_ids":["part_1"]},["part_ids"]],
    "uploads.create":[{},{"purpose":"vision","bytes":3,"filename":"a.jpg","mime_type":"image/jpeg"},["bytes","filename","mime_type","purpose"]],
    "vectorstores.files.create":[{"id":"vs_a"},{"file_id":"file_1"},["file_id"]],
    "vectorstores.search":[{"id":"vs_a"},{"query":"Věta"},["query"]],
};
test('27 request field controls reach the SDK and 108 mutations are decided at the outbound body',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-body-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const sent=[],old=process.exitCode;
    const client=await buildClient('test',sdk,async (url,options)=>{
        sent.push({path:new URL(url).pathname,body:JSON.parse(options.body)});
        return Response.json({error:{code:'fixture',message:'fixture'}},{status:400});
    });
    let runs=0;
    try {
        for(const [action,[args,body,keys]] of Object.entries(controls)){
            for(const key of keys)for(const variant of ['control','absent',null,'',false]){
                const request=structuredClone(body);
                if(variant==='absent') delete request[key];
                else if(variant!=='control') request[key]=variant;
                const extra=action==='audio.speech.create'?{outputFile:join(dir,'speech.mp3')}:{};
                sent.length=0;process.exitCode=0;
                const events=[];
                await runInvocation(client,{action,...args,request,...extra},x=>events.push(x));
                const allowed=variant==='control' || action==='conversations.update'&&variant===null ||
                    variant===''&&(action==='images.generate'&&key==='prompt'||action==='decisions.create'&&key==='input');
                const label=[action,key,String(variant)].join('.');
                assert.equal(sent.length,Number(allowed),label);
                assert.equal(events.at(-1).dispatch,allowed?'attempted':'not-attempted',label);
                if(allowed)assert.deepEqual(sent[0].body[key],request[key],label);
                runs++;
            }
        }
        assert.equal(runs,135);
    } finally {process.exitCode=old;}
});
