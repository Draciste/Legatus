import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runInvocation} from '../openai-agents.mjs';
import {daybreakAccess} from '../openai-paired.mjs';
import {projectClient,publishOnce} from '../openai-recovery.mjs';
import {githubSnapshot,runReview} from '../openai-review-flow.mjs';

const project='proj_leaf',repository='Demo/Leaf',head='a'.repeat(40),base='b'.repeat(40),merge='c'.repeat(40);
const common={project,repository,vaultId:'vault_read',readOnlyConfirmed:true,limitCents:18};
const pr={...common,kind:'review',pull:909},ci={...common,kind:'ci',runId:17,attempt:4};
const patch='@@ -1 +1 @@\n-value=0\n+value=1';
const patchHash=createHash('sha256').update(JSON.stringify(patch)).digest('hex');
const source={full_name:'Bob/Leaf',id:419};
const run={id:17,run_attempt:4,status:'completed',conclusion:'failure',workflow_id:5,repository:{full_name:repository},
    head_branch:'main',head_sha:head,head_repository:source,event:'pull_request',created_at:'2026-12-22T00:00:00Z'};
const success={...run,id:15,run_attempt:2,head_sha:merge,conclusion:'success',created_at:'2026-12-20T00:00:00Z'};

async function fixture(t,plan=pr,wif=false){
    const root=await mkdtemp(join(tmpdir(),'legatus-review-'));
    t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
    const dir=join(root,'state'),file=join(root,'subject');
    const state={dir,files:[{filename:'a.txt',patch},{filename:'b.bin'}],attempt:run,latest:run,
        history:[success],posts:[],calls:[],auth:[],atSend:[],reads:0};
    state.records=async()=>{
        const names=await readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
        return Promise.all(names.filter(n=>n.endsWith('.json')).map(async n=>JSON.parse(await readFile(join(dir,n),'utf8'))));
    };
    state.rotate=async delta=>{
        const payload={exp:Math.floor(Date.now()/1000)+delta};
        await writeFile(file+'.tmp','stub.'+Buffer.from(JSON.stringify(payload)).toString('base64url')+'.fixture');
        await rename(file+'.tmp',file);
    };
    const snapshot=p=>githubSnapshot(p,async url=>{
        const route=new URL(url).pathname.slice(('/repos/'+repository).length);
        if(route==='/pulls/909')return Response.json({number:909,head:{sha:head},base:{sha:base,repo:run.repository,ref:state.ref},changed_files:2});
        if(route==='/pulls/909/files')return Response.json(state.files);
        if(route==='/compare/'+base+'...'+head)return Response.json({base_commit:{sha:base},merge_base_commit:{sha:merge}});
        if(route==='/actions/runs/17/attempts/4')return Response.json(state.attempt);
        if(route==='/actions/runs/17')return Response.json(state.latest);
        if(route==='/actions/runs/17/attempts/4/jobs')return Response.json({total_count:1,jobs:[{id:53,run_id:17,run_attempt:4,
            head_sha:head,status:'completed',name:'Mac',conclusion:'failure',steps:state.steps??[{name:'Run tests',number:8,conclusion:'failure'}]}]});
        if(route==='/actions/workflows/5/runs')return Response.json({workflow_runs:state.history});
        assert.fail(route);
    },null);
    const env={OPENAI_API_KEY:'sk-'+'fixture'.repeat(4),...(wif?{LEGATUS_WIF_PROVIDER:'provider_leaf',
        LEGATUS_WIF_ACCOUNT:'account_leaf',LEGATUS_WIF_PROJECT:project,LEGATUS_WIF_TOKEN_FILE:file}:{})};
    state.client=await projectClient(project,env,async(url,init)=>{
        const u=new URL(url);
        if(u.href==='https://auth.openai.com/oauth/token'){
            state.auth.push(JSON.parse(init.body).identity_provider_id);
            return state.denied?Response.json({error:'denied'},{status:403}):Response.json({access_token:'access-leaf',expires_in:300});
        }
        const headers=new Headers(init.headers);
        state.calls.push([init.method,u.pathname,headers.get('openai-project'),headers.get('authorization')]);
        if(init.method==='POST'){
            const body=JSON.parse(init.body);
            state.posts.push(body);
            state.atSend.push(await state.records());
            state.session={id:'sess_a',object:'agent.session',status:'idle',agent:{id:body.agent_id},
                environment:body.environment,metadata:body.metadata,spend_control:body.spend_control,vault_ids:body.vault_ids};
            if(state.lost)throw Error('Connection lost after request');
            if(state.unauthorized)return Response.json({error:'denied'},{status:401});
            return Response.json({...state.session,...state.echo},{headers:state.headers});
        }
        const turn={object:'agent.session.turn',session_id:'sess_a',agent_id:state.session.agent.id,id:'turn_a',status:'completed',subagent_id:null};
        if(u.pathname.endsWith('/sessions/sess_a'))return Response.json({...state.session,...state.change?.(++state.reads)});
        if(u.pathname.endsWith('/turns'))return Response.json({data:[{...turn,...state.listed}],has_more:false});
        if(u.pathname.endsWith('/turns/turn_a'))return Response.json(turn);
        assert.ok(u.pathname.endsWith('/turns/turn_a/items'));
        const user={type:'message',role:'user',status:'completed',turn_id:turn.id,id:'msg_in',phase:null,
            content:[{type:'input_text',text:state.posts[0].input}]};
        const citation=plan.kind==='ci'?{job:53,step:8,evidence:'test'}:{path:'a.txt',line:1,side:'right',evidence:'value=1'};
        const report={target:state.preview.target,assessment:'Evidence',citations:[citation]};
        const reply={type:'message',role:'assistant',status:'completed',turn_id:turn.id,id:'msg_out',phase:'final_answer',
            content:[{type:'output_text',text:JSON.stringify(report)}]};
        return Response.json({data:state.messages?.(user,reply)??[user,reply],has_more:false});
    });
    state.call=extra=>runReview({...plan,...extra},{dir,snapshot,client:state.client});
    state.preview=await state.call();
    state.approve=()=>state.call({approve:state.preview.digest});
    state.resume=extra=>state.call({resume:state.preview.digest,...extra});
    return state;
}

test('a failed workload credential leaves no review intent and one renewed approval wins even concurrently',async t=>{
    const f=await fixture(t,pr,true);
    await f.rotate(-60);
    await assert.rejects(f.approve(),/expired/);
    assert.deepEqual([f.auth,f.calls,await f.records()],[[],[],[]]);
    await f.rotate(300);
    f.denied=true;
    await assert.rejects(f.approve(),/exchange/);
    assert.deepEqual([f.auth,f.calls,await f.records()],[['provider_leaf'],[],[]]);
    f.denied=false;
    const results=await Promise.allSettled([f.approve(),f.approve()]);
    assert.deepEqual(results.filter(r=>r.status==='fulfilled').map(r=>r.value.state),['scope-and-citations-matched']);
    assert.match(results.find(r=>r.status==='rejected').reason.message,/Prior dispatch/);
    assert.deepEqual(f.calls.filter(x=>x[0]==='POST'),[['POST','/v1/agents/sessions',project,'Bearer access-leaf']]);
    assert.deepEqual(f.atSend,[[{target:f.preview.target,digest:f.preview.digest,
        patchDigests:[['a.txt',patchHash]],missingPatchPaths:['b.bin']}]]);
    assert.equal((await f.resume()).handoff.first,false);
    assert.equal((await f.records()).length,3);
});

test('workload dispatch distinguishes local rejection, exchange denial and a possibly delivered write',async t=>{
    const f=await fixture(t,pr,true);
    const request={model:'gpt-6.2-cyber',access_programs:{cyber:'daybreak_red'},input:'fixture'};
    async function send(expected){
        let row;
        const code=process.exitCode;
        try{await runInvocation(f.client,{action:'responses.create',request},v=>{row=v;});}
        finally{process.exitCode=code;}
        assert.deepEqual([row.dispatch,row.outcomeUnconfirmed,row.receipt.daybreak.acceptanceState],expected);
        assert.equal(row.failureCategory==='transport-unconfirmed',expected[1]);
    }
    await f.rotate(-60);
    await send(['not-attempted',false,'not-attempted']);
    await f.rotate(300);
    f.denied=true;
    await send(['not-attempted',false,'not-attempted']);
    assert.deepEqual(f.calls,[]);
    f.denied=false;f.lost=true;
    await send(['attempted',true,'unconfirmed']);
    assert.deepEqual(f.calls,[['POST','/v1/responses',project,'Bearer access-leaf']]);
});

test('an uncertain send or an SDK credential replay cannot create a second review',async t=>{
    for(const mode of ['lost','unauthorized']){
        const f=await fixture(t,pr,true);
        await f.rotate(300);
        f[mode]=true;
        await assert.rejects(f.approve());
        await assert.rejects(f.approve(),/Prior dispatch/);
        assert.equal(f.posts.length,1);
        assert.equal((await f.records()).length,1);
    }
    // Frozen previews from 0.1.35 for this fixture, including its old cross-fork baseline.
    for(const [plan,digest,fork] of [
        [pr,'f90b18cbcea989ac43d081a4c6c11916c583471b446aab0f4fe1511d9166aba3'],
        [{...pr,kind:'security'},'c8f12a1906f2f6876cee5d8a579bb08ef7f7bd26d3b0d4989a72428ea80243f8'],
        [ci,'333d5b781ee6d4e24c4daca81a66ab97109a699008f382b3fdd49e7e1e2dd3ac'],
        [ci,'d9156ca2d7b710b635fbbe732d9581e244092d88e0fa7fd99b56846cde8c5b20',true]
    ]){
        const f=await fixture(t,plan);
        if(fork)f.history.push({...success,id:16,head_repository:{...source,full_name:'Alice/Leaf'},created_at:'2026-12-21T00:00:00Z'});
        const key=createHash('sha256').update(JSON.stringify(['review-intent',digest])).digest('hex');
        const prior={digest,target:f.preview.target};
        await publishOnce(f.dir,key,prior);
        assert.notEqual(f.preview.digest,digest);
        await assert.rejects(f.call({resume:digest}),/Prior dispatch/);
        await assert.rejects(f.approve(),/Prior dispatch/);
        assert.deepEqual([f.calls,await f.records()],[[],[prior]]);
    }
});

test('patch bytes, path association and missing fragments bind approval, restart and receipts',async t=>{
    for(const kind of ['review','security']){
        const f=await fixture(t,{...pr,kind});
        const original=f.files;
        const {preview}=f;
        f.files=[{filename:'\u200B',patch},original[1]];
        await assert.rejects(f.call(),/changed path/);
        assert.deepEqual(preview.patchDigests,[['a.txt',patchHash]]);
        assert.deepEqual(preview.evidence.paths,['a.txt','b.bin']);
        const variants=[[{filename:'a.txt',patch:patch+'2'},original[1]],
            [{filename:'a.txt'},original[1]],[{filename:'a.txt'},{filename:'b.bin',patch}],
            [original[0],{filename:'b.bin',patch:''}]];
        for(f.files of variants){
            assert.notEqual((await f.call()).digest,preview.digest);
            await assert.rejects(f.approve(),/changed/);
        }
        assert.deepEqual([f.calls,await f.records()],[[],[]]);
        f.files=[...original].reverse();
        f.change=()=>({status:'in_progress'});
        assert.equal((await f.approve()).state,'check-session');
        assert.equal(f.posts[0].metadata.job_ref,preview.digest);
        assert.ok(!f.posts[0].input.includes('value=1'));
        const afterSend=f.calls.length;
        f.change=undefined;
        for(f.files of variants)await assert.rejects(f.resume(),/changed/);
        assert.equal(f.calls.length,afterSend);
        f.files=original;
        const result=await f.resume();
        assert.deepEqual(result.citationChecks,['line-matched']);
        assert.equal(result.report.citations[0].evidence,'value=1');
        const records=await f.records();
        assert.equal(records.length,3);
        for(const row of records){
            assert.deepEqual(row.patchDigests,[['a.txt',patchHash]]);
            assert.deepEqual(row.missingPatchPaths,['b.bin']);
        }
    }
});

test('CI rejects conflicting observations of one attempt and keeps newer attempts distinct',async t=>{
    const f=await fixture(t,ci);
    for(const change of [{conclusion:'success'},{conclusion:null},{status:'queued'},{head_branch:'dev'},
        {event:'push'},{head_repository:{...source,id:491}}]){
        f.latest={...run,...change};
        await assert.rejects(async()=>f.call({approve:(await f.call()).digest}),/Conflicting/);
    }
    f.latest=run;
    f.history=[success,{...run,conclusion:'success'}];
    await assert.rejects(f.call(),/Conflicting/);
    f.history=[success];
    f.latest={...run,run_attempt:5,status:'in_progress',conclusion:null};
    assert.equal((await f.approve()).state,'superseded');
    assert.deepEqual([f.calls,await f.records()],[[],[]]);
});

test('CI compares the newest earlier success on the same source, including fork, name and repository ID',async t=>{
    const f=await fixture(t,ci);
    const newer={...success,id:16,created_at:'2026-12-21T00:00:00Z'};
    const same={...success,head_repository:{...source,full_name:'bob/LEAF'}};
    for(const other of [{...source,full_name:'Alice/Leaf'},{...source,id:418},{full_name:source.full_name},null]){
        f.history=[same,{...newer,head_repository:other}];
        const x=await f.call();
        assert.deepEqual(x.evidence.previousSuccess,{id:15,head:merge,attempt:2});
        assert.deepEqual(x.evidence.source,{repository:'bob/leaf',id:419,branch:'main',event:'pull_request'});
    }
    f.history=[success,newer];
    assert.equal((await f.call()).evidence.previousSuccess.id,16);
    f.attempt=f.latest={...run,head_repository:null};
    f.history=[{...success,head_repository:null}];
    assert.equal((await f.call()).evidence.previousSuccess,null);
});

test('review recovery binds the user input, final phase and environment before accepting a supplied session ID',async t=>{
    for(const plan of [pr,ci]){
        const f=await fixture(t,plan);
        f.lost=true;
        await assert.rejects(f.approve());
        const recover=()=>f.resume({sessionId:'sess_a'});
        for(f.messages of [
            (u,r)=>[{...u,content:[{type:'input_text',text:'Another repository'}]},r],
            (u,r)=>[{...u,content:[...u.content,{type:'input_image'}]},r],
            (u,r)=>[r],(u,r)=>[r,u],(u,r)=>[u,{...u,id:'msg_other'},r],
            (u,r)=>[u,{...r,phase:null}],(u,r)=>[u,{...r,phase:undefined}],(u,r)=>[u,{...r,phase:'unknown'}],
        ])await assert.rejects(recover(),/Review turn input|Incomplete agent output/);
        for(const [field,text] of [['assessment','\u200B'],['evidence','\u2800'],['evidence',' \u0301\n'],['path','\u200B']]){
            if(plan.kind==='ci'&&field==='path')continue;
            f.messages=(user,reply)=>{
                const report=JSON.parse(reply.content[0].text);
                (field==='assessment'?report:report.citations[0])[field]=text;
                reply.content[0].text=JSON.stringify(report);
                return [user,reply];
            };
            await assert.rejects(recover(),/Report|citation/);
            assert.equal((await f.records()).length,1);
        }
        f.messages=undefined;
        for(const pass of [1,2]){
            f.reads=0;
            f.change=i=>i===pass?{environment:{type:'self_hosted'}}:{};
            await assert.rejects(recover(),/environment/);
        }
        assert.equal((await f.records()).length,1);
        f.change=undefined;
        const result=await recover();
        assert.equal(result.state,'scope-and-citations-matched');
        assert.deepEqual(result.report.target,f.preview.target);
        assert.equal((await f.resume()).handoff.first,false);
        assert.equal(f.posts.length,1);
    }
});

test('Daybreak distinguishes omitted, invalid and wrong programs and preserves contradictory current grants',()=>{
    const now=Date.parse('2026-12-25T00:00:00Z');
    const scope={organization:'org_leaf',project,model:'gpt-6-sol'};
    const observations=['organization','project','visibility'].map(kind=>({...scope,kind,program:'daybreak_blue',
        ...(kind==='visibility'?{}:{approval:'blue'}),allowed:true,checkedAt:new Date(now-300).toISOString(),
        source:kind==='visibility'?'models.retrieve':'developers-panel'}));
    const inspect=extra=>daybreakAccess({...scope,observations,defaultProject:false,...extra},now);
    assert.equal(inspect().programSource,'inferred-from-model');
    assert.equal(inspect().state,'reported-eligible');
    assert.equal(inspect({program:'daybreak_red'}).state,'blocked');
    for(const program of [false,null,0,'',[],{},undefined,'wrong']){
        const row=inspect({program});
        assert.deepEqual([row.state,row.programSource,row.dispatch,row.accessVerifiedByRequest,row.billing.coverage],
            ['blocked','invalid',false,false,'unknown']);
    }
    for(const index of [0,1]){
        const other={...observations[index],source:'organization-admin',approval:'red'};
        const mixed=inspect({observations:[...observations,other]});
        assert.equal(mixed.state,'unknown');
        assert.equal(mixed.checks[other.kind].reason,'inconsistent-approval');
        assert.deepEqual(mixed.checks[other.kind].grants.map(g=>[g.source,g.approval]),
            [['developers-panel','blue'],['organization-admin','red']]);
        for(const delta of [{allowed:false},{source:'organization-admin',approval:'blue'}]){
            assert.equal(inspect({observations:[...observations,{...other,...delta}]}).state,
                delta.allowed===false?'unknown':'reported-eligible');
        }
        for(const change of [{project:'proj_else'},{checkedAt:new Date(now-300000).toISOString()}])
            assert.equal(inspect({observations:[...observations,{...other,...change}]}).state,'reported-eligible');
    }
});

test('the first review response cannot be contradicted by a clean GET or a manual resume',async t=>{
    for(const plan of [pr,ci])for(const field of ['agent','agent_id','environment','metadata','vault_ids','spend_control','project']){
        const f=await fixture(t,plan,true);
        await f.rotate(300);
        if(field==='project')f.headers={'OpenAI-Project':'proj_other'};
        else f.echo={[field]:field==='spend_control'?{limit:19}:null};
        await assert.rejects(f.approve(),/conflict/i);
        await assert.rejects(f.resume({sessionId:'sess_a'}),/conflict/i);
        assert.equal(f.posts.length,1);
        assert.equal(f.reads,0);
    }
});
test('newer CI success, duplicate steps, PR retarget and a contradictory turn stop approval or handoff',async t=>{
    const f=await fixture(t,ci);
    f.history=[{...run,run_attempt:5,conclusion:'success'}];
    await assert.rejects(f.approve(),/Conflicting/);
    f.history=[success,{...success,head_sha:base}];
    await assert.rejects(f.approve(),/Conflicting/);
    f.history=[success];
    const step={number:8,conclusion:'failure',name:'test'};
    for(const steps of [[step,step],[{...step,status:'in_progress'}]]){
        f.steps=steps;
        await assert.rejects(f.approve(),/CI step/);
    }
    assert.equal(f.posts.length,0);
    const g=await fixture(t);
    g.ref='trunk';
    const preview=await g.call();
    g.ref='stable';
    await assert.rejects(g.call({approve:preview.digest}),/changed/);
    assert.equal(g.posts.length,0);
    g.ref='trunk';g.listed={status:'failed'};
    const result=await g.call({approve:preview.digest});
    assert.deepEqual([result.turnConflict,result.handoff],[true,undefined]);
});
