import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hash,projectClient,readRemote,reconcile,recover} from '../openai-recovery.mjs';
import {runResponsesPilot} from '../openai-responses-pilot.mjs';

const project='proj_recovery',id='resp_recovery',turnId='turn_review',session='sess_review';
const plan={project,resourceId:id},agentPlan={project,resourceId:session,turnId};
const batchPlan={project,resourceId:'batch_trial'};
const message={id:'msg_answer',type:'message',role:'assistant',phase:'final_answer',status:'completed',
    content:[{type:'output_text',text:'ORCHID-724'}]};
const output={...message,turn_id:turnId};
const incomplete={id:'ws_search',type:'web_search_call',status:'completed'};
const complete={...incomplete,action:{type:'search',query:'local only'}};
const response={object:'response',id,status:'completed',model:'fixture',output:[complete]};
const turn={object:'agent.session.turn',session_id:session,id:turnId,agent_id:'openai-ci-v1',status:'completed',subagent_id:null};
const batch={id:batchPlan.resourceId,object:'batch',status:'completed',input_file_id:'file-in',
    output_file_id:'file-ok',error_file_id:'file-err',request_counts:{total:2,completed:1,failed:1}};
const refs={input:batch.input_file_id,output:'file-ok',errors:'file-err',counts:batch.request_counts};
const body=data=>({asResponse:async()=>Response.json(data)});
const client=(r=response,b=batch,t=turn,items=[output])=>({
    responses:{retrieve:()=>body(r)},batches:{retrieve:()=>body(b)},
    beta:{agents:{sessions:{turns:{retrieve:()=>body(t),items:{list:()=>body({data:items,has_more:false})}}}}}
});
const keyFor=p=>hash([project,p.resourceId,p.turnId??null]);
const receipt=async(dir,key)=>JSON.parse(await readFile(join(dir,key+'.json'),'utf8'));
async function folder(t){
    const dir=await mkdtemp(join(tmpdir(),'legatus-recovery-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
    return dir;
}
function setEnv(t,name,value){
    const old=process.env[name];
    process.env[name]=value;
    t.after(()=>{if(old===undefined)delete process.env[name];else process.env[name]=old;});
}

test('a failed, unresolved or malformed tool cannot reserve a handoff, even alongside a correct answer',async t=>{
    const dir=await folder(t);
    for(const [item,reason] of [
        [incomplete,'tool-unverified'],
        [{...complete,status:'searching'},'tool-pending'],
        [{id:'mcp_a',type:'mcp_call',status:'completed',error:{message:'do not retain'}},'tool-failed'],
        [{id:'approve',type:'mcp_approval_request'},'approval-required'],
        [{id:'call',type:'function_call',name:'test',call_id:'abc',arguments:'{}'},'tool-call']
    ])for(const items of [[item],[message,item]]){
        const c=client({...response,output:items});
        await assert.rejects(recover(plan,c,dir),new RegExp(reason));
        await assert.rejects(recover({...plan,acknowledge:hash(items)},c,dir),new RegExp(reason));
        await assert.rejects(receipt(dir,keyFor(plan)),{code:'ENOENT'});
    }
    const rejected=join(dir,'.rejected');
    const names=await readdir(rejected);
    assert.equal(names.length,10);
    for(const name of names)assert.doesNotMatch(await readFile(join(rejected,name),'utf8'),/ORCHID|do not retain/);
    const {handoff}=await recover(plan,client(),dir);
    assert.deepEqual([handoff.first,handoff.acknowledged],[true,false]);
    assert.deepEqual((await receipt(dir,handoff.key)).result,[complete]);
    assert.equal((await recover({...plan,acknowledge:handoff.digest},client(),dir)).handoff.acknowledged,true);

    const clock={type:'clock_call',id:'clock_1',call_id:'call_1'};
    const time={type:'clock_call_output',id:'clock_2',call_id:'call_1',output:'2026-12-25T09:00:00Z'};
    const server={execution:'server',status:'completed'};
    const search={...server,type:'tool_search_call',id:'search_1',call_id:null,arguments:{query:'users'}};
    const tools={...server,type:'tool_search_output',id:'search_2',call_id:null,tools:[]};
    const video={...server,type:'video_read_call',id:'read_1',call_id:'call_2',file_id:'file-a',
        modalities:['frames'],start_seconds:10,end_seconds:90};
    const frames={...server,type:'video_read_call_output',id:'read_2',call_id:'call_2',output:{frames:[{timestamp_seconds:45}]}};
    const info={type:'video_metadata_call',id:'info_1',call_id:'call_3',execution:'server',file_id:'file-a'};
    const metadata={type:'video_metadata_call_output',id:'info_2',call_id:'call_3',execution:'server',
        output:{duration_seconds:100,has_audio:false,width:320,height:240}};
    let remote;
    const requests=[];
    const local=await projectClient(project,{OPENAI_API_KEY:'sk-local-synthetic-fixture'},async(url,options)=>{
        requests.push([options.method,new URL(url).pathname,new Headers(options.headers).get('OpenAI-Project')]);
        return Response.json(remote);
    });
    const retrieve=items=>{
        remote={...response,output:[...items,message]};
        return recover(plan,local,hostedDir);
    };
    let hostedDir=await folder(t);
    for(const items of [
        [info,{...metadata,output:{...metadata.output,duration_seconds:3}},video,frames],
        [video,frames,info,{...metadata,output:{...metadata.output,duration_seconds:3}}],
        [info,metadata,{...video,modalities:['audio']},{...frames,output:{audio:{start_seconds:20}}}],
        [video,{...frames,error:{code:'failed'}}],
        [clock],[time],[time,clock],[clock,{...time,call_id:'other'}],[{...time,output:'not a time'}],
        [clock,{...time,output:'not a time'}],[clock,{...time,output:'2026-02-29T12:00:00Z'}],
        [{...tools,execution:'client'}],[{...metadata,execution:'client',output:'diagnostic'}],
        [{...video,file_id:undefined},frames],[{...video,video_id:'vid_2'},frames],
        [search],[tools],[tools,search],[search,{...tools,call_id:'other'}],[search,{...tools,execution:'client'}],
        [{...search,arguments:undefined},tools],[search,{...tools,tools:[{type:'unknown'}]}],
        [search,{...search,id:'other'},tools,{...tools,id:'other_output'}],
        [video,{...frames,file_id:'file-other'}],[video,{...frames,output:{frames:[{timestamp_seconds:91}]}}],
        [info,{...metadata,output:'failed'}],[info,{...metadata,execution:'client'}],[clock,time,search],
        [clock,time,{...search,execution:'client',call_id:'client'}]
    ]){
        await assert.rejects(retrieve(items),/tool-unverified|tool-call/);
        await assert.rejects(receipt(hostedDir,keyFor(plan)),{code:'ENOENT'});
    }
    await assert.rejects(retrieve([video,{...frames,id:video.id}]),/output-duplicate-item-id/);
    await assert.rejects(receipt(hostedDir,keyFor(plan)),{code:'ENOENT'});
    for(const items of [[clock,time],[search,tools],[video,frames],[info,metadata],
        [info,{...metadata,output:{...metadata.output,duration_seconds:60}},video,frames],
        [{...info,file_id:'file-b'},{...metadata,output:{...metadata.output,duration_seconds:3}},video,frames],
        [clock,{...search,call_id:'call_4'},time,{...tools,call_id:'call_4'}],
        [search,tools,{...search,id:'next'},{...tools,id:'next_output'}]]){
        const {handoff}=await retrieve(items);
        assert.equal(handoff.first,true);
        assert.deepEqual((await receipt(hostedDir,handoff.key)).result,[...items,message]);
        hostedDir=await folder(t);
    }
    for(const request of requests)assert.deepEqual(request,['GET','/v1/responses/'+id,project]);
});

test('the same signed delivery succeeds after a corrected tool read and binds only the usable output',async t=>{
    const dir=await folder(t),secret=Buffer.from('local fixture');
    setEnv(t,'OPENAI_WEBHOOK_SECRET','whsec_'+secret.toString('base64'));
    const stamp=String(Math.floor(Date.now()/1000));
    const payload=JSON.stringify({id:'evt_fixture',type:'response.completed',data:{id}});
    const signature=createHmac('sha256',secret).update(['wh_fixture',stamp,payload].join('.')).digest('base64');
    const delivery={expectedId:id,payload,headers:{'webhook-id':'wh_fixture','webhook-timestamp':stamp,'webhook-signature':'v1,'+signature}};
    await assert.rejects(reconcile({project,delivery},client({...response,output:[incomplete]}),dir),/tool-unverified/);
    assert.deepEqual(await readdir(dir),['.rejected']);
    const initial=await reconcile({project,delivery},client(),dir);
    const again=await reconcile({project,delivery},client(),dir);
    assert.deepEqual([initial.duplicate,initial.handoff.first,again.duplicate,again.handoff.first],[false,true,true,false]);
    assert.deepEqual((await receipt(dir,again.handoff.key)).result,[complete]);
});

test('root turn recovery checks agent, SDK phase, visible text and exact review input before publication',async t=>{
    const dir=await folder(t);
    const read=(item,overrides)=>client(undefined,undefined,{...turn,...overrides},[item]);
    for(const patch of [{agent_id:null},{agent_id:' '},{agent_id:27},{subagent_id:false},{subagent_id:'sub_1'}])
        await assert.rejects(recover(agentPlan,read(output,patch),dir),/Mismatched turn/);
    for(const patch of [
        {phase:'draft'},{phase:undefined},{phase:'commentary'},{error:{}},
        ...['\u200B','\u0301','\u2800',' \n'].map(text=>({content:[{type:'output_text',text}]}))
    ])await assert.rejects(recover(agentPlan,read({...output,...patch}),dir),/agent output|final answer/);
    assert.deepEqual(await readdir(dir),[]);
    const accepted=await recover(agentPlan,read(output),dir);
    assert.equal(accepted.handoff.first,true);
    assert.deepEqual(await receipt(dir,accepted.handoff.key),{project,id:session,turn:turnId,agent:turn.agent_id,status:'completed',result:[output]});
    const unphased={...output,phase:null};
    assert.deepEqual((await readRemote(read(unphased),agentPlan)).result,[unphased]);
    const user={...output,id:'user_1',role:'user',phase:null,content:[{type:'input_text',text:'exact '},{type:'input_text',text:'input'}]};
    const review=items=>readRemote(client(undefined,undefined,turn,items),{...agentPlan,expectedInput:'exact input'});
    for(const items of [[output],[output,user],[user,output,{...user,id:'user_2'}],[{...user,role:'other'},output],
        [{...user,content:user.content.toReversed()},output],[{...user,phase:'final_answer'},output],
        [user,{...user,id:'user_2',type:'alternate'},output],
        [{...user,content:[...user.content,{type:'input_image'}]},output]])
        await assert.rejects(review(items),/Review turn input mismatch/);
    await assert.rejects(review([user,unphased]),/Incomplete agent output/);
    assert.deepEqual((await review([user,output])).result,[output]);
    assert.deepEqual((await review([{...user,id:null},output])).result,[output]);
});

test('Batch handoff keeps the actual file roles and counts, rejects contradictory envelope and references',async t=>{
    const dir=await folder(t);
    for(const patch of [
        {error_file_id:'file-ok'},{input_file_id:'file-err'},{input_file_id:'file-ok'},
        {error_file_id:null},{input_file_id:'not-an-id'},{errors:{data:[{message:'failure'}]}},
        {created_at:10,completed_at:9},{request_counts:{total:3,completed:1,failed:1}},
        {request_counts:{total:1,completed:1,failed:0},error_file_id:'bad'}
    ])await assert.rejects(recover(batchPlan,client(undefined,{...batch,...patch}),dir),/Unverified batch/);
    assert.deepEqual(await readdir(dir),[]);
    const {handoff,contentVerified}=await recover(batchPlan,client(),dir);
    assert.deepEqual([handoff.first,handoff.kind,contentVerified],[true,'file-references',false]);
    assert.deepEqual((await receipt(dir,handoff.key)).result,refs);
});

test('one explicit correction preserves original bytes and excludes the old acknowledgement in every resource family',async t=>{
    for(const [p,bad,good] of [
        [plan,{result:[incomplete]},[complete]],
        [agentPlan,{turn:turnId,agent:turn.agent_id,result:[{...output,content:[{type:'output_text',text:'\u200B'}]}]},[output]],
        [agentPlan,{turn:turnId,agent:null,result:[output]},[output]],
        [batchPlan,{result:{...refs,errors:'file-ok'}},refs]
    ]){
        const dir=await folder(t),key=keyFor(p),file=join(dir,key+'.json');
        const prior=JSON.stringify({project,id:p.resourceId,status:'completed',...bad},null,2);
        const supersedeDigest=hash(bad.result);
        await writeFile(file,prior);
        await writeFile(join(dir,hash(['ack',key,supersedeDigest])+'.json'),JSON.stringify({
            project,resourceId:p.resourceId,turnId:p.turnId??null,digest:supersedeDigest}));
        await assert.rejects(recover(p,client(),dir),new RegExp(supersedeDigest));
        await assert.rejects(recover({...p,supersedeDigest:'wrong'},client(),dir),/digest/);
        const corrected=await recover({...p,supersedeDigest},client(),dir);
        const {handoff}=corrected;
        assert.deepEqual([corrected.supersedes,handoff.first,handoff.acknowledged],[supersedeDigest,true,false]);
        assert.notEqual(handoff.key,key);
        assert.deepEqual((await receipt(dir,handoff.key)).result,good);
        assert.equal((await recover({...p,acknowledge:handoff.digest},client(),dir)).handoff.acknowledged,true);
        assert.equal(await readFile(file,'utf8'),prior);
        const clean=await folder(t);
        await recover(p,client(),clean);
        await assert.rejects(recover({...p,supersedeDigest:handoff.digest},client(),clean),/valid handoff/);
    }
});

test('pilot binds a recovered GET to its exact WebSocket continuation, keeping any earlier contradiction',async t=>{
    const dir=await folder(t);
    setEnv(t,'LEGATUS_UPDATE_DIR',dir);
    const parent='resp_start',other='resp_foreign';
    const old=process.exitCode;
    t.after(()=>{process.exitCode=old;});
    for(const [name,reported,live,match] of [
        ['earlymodel',parent],['diverge',other],['missing',undefined],['reset',null],['created',parent,other],
        ['terminal',parent,null],['correct',parent,undefined,true]
    ]){
        const sent=[],reads=[],child='resp_'+name;
        class Socket extends EventTarget{
            readyState=1;
            send(raw){
                sent.push(JSON.parse(raw));
                const push=(type,data)=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type,response:data})}));
                if(sent.length===1)return push('response.completed',{...response,id:parent,output:[message]});
                push('response.created',{id:child,object:'response',status:'in_progress',
                    ...(name==='earlymodel'?{model:'different'}:{}),
                    ...(name==='created'?{previous_response_id:live}:{})});
                if(name==='terminal')push('response.completed',{...response,id:child,previous_response_id:live,output:[message]});
                this.close();
            }
            close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
        }
        let result;
        const local={baseURL:'https://api.openai.com/v1',WebSocketTransport:Socket,responses:{retrieve:(requested,opts)=>{
            reads.push([requested,opts.maxRetries,opts.headers['OpenAI-Project']]);
            return body({...response,id:child,previous_response_id:reported,output:[message]});
        }}};
        await runResponsesPilot(local,'sk-local-synthetic-fixture',{request:{model:'fixture',order:'websocket-first',recoveryProject:project}},
            row=>{if(row.kind==='result')result=row.data;});
        const last=result.arms.websocket.turns.at(-1),rec=last.recovery;
        assert.deepEqual([sent.length,sent[1].previous_response_id,sent[1].store],[2,parent,true]);
        assert.deepEqual(reads,[[child,0,project]]);
        assert.deepEqual([result.status,rec.state,rec.reads,rec.resubmissions],['partial',match?'recovered':'unconfirmed',1,0],name);
        if(live!==undefined)assert.equal(last.localCode,'response_parent_mismatch');
        const path=join(dir,'recoveries',hash(project)),key=keyFor({resourceId:child});
        if(match){
            assert.deepEqual([rec.result.handoff.key,rec.result.expectedOutput],[key,true]);
            assert.deepEqual((await receipt(path,key)).result,[message]);
        }else await assert.rejects(receipt(path,key),{code:'ENOENT'});
    }
});

test('process exit unlinks only its own active staging file, retaining receipts and unrelated or replaced names',async t=>{
    const key=keyFor(plan),module=new URL('../openai-recovery.mjs',import.meta.url).href;
    for(const stage of ['written','synced','published','replaced']){
        const dir=await folder(t);
        await writeFile(join(dir,'other.tmp'),'keep');
        const code=`
            import {publishOnce} from ${JSON.stringify(module)};
            import {linkSync,readdirSync,unlinkSync} from 'node:fs';
            import {join} from 'node:path';
            const dir=${JSON.stringify(dir)},stage=${JSON.stringify(stage)};
            await publishOnce(dir,${JSON.stringify(key)},{value:'durable'},point=>{
                if(stage==='replaced'&&point==='published'){
                    const tmp=join(dir,readdirSync(dir).find(f=>f.endsWith('.tmp')&&f!=='other.tmp'));
                    unlinkSync(tmp);
                    linkSync(join(dir,'other.tmp'),tmp);
                    process.exit(79);
                }
                if(stage===point)process.exit(79);
            });`;
        const result=spawnSync(process.execPath,['--input-type=module','-e',code],{windowsHide:true,timeout:15000});
        assert.equal(result.status,79,result.stderr.toString());
        const names=await readdir(dir);
        assert.equal(await readFile(join(dir,'other.tmp'),'utf8'),'keep');
        if(stage==='published'||stage==='replaced')assert.deepEqual(await receipt(dir,key),{value:'durable'});
        else assert.ok(!names.includes(key+'.json'));
        const remaining=names.filter(name=>name.endsWith('.tmp')&&name!=='other.tmp');
        assert.equal(remaining.length,stage==='replaced'?1:0,stage);
        if(stage==='replaced')assert.equal(await readFile(join(dir,remaining[0]),'utf8'),'keep');
    }
});

test('recovery binds program results and times before publication and repairs a legacy bad reminder',async t=>{
    const dir=await folder(t);
    const call={type:'program',id:'p',code:'print(1)',call_id:'abc',fingerprint:'test',status:'completed'};
    const reply={type:'program_output',id:'o',call_id:'abc',status:'completed',result:'1'};
    const clock={type:'current_time_reminder',id:'when',current_time:'no clock'};
    const deadline={type:'reasoning_deadline',reason:'activated',deadline:'2026-12-25T18:20:00+00:00'};
    const read=items=>client({...response,output:[...items,message]});
    for(const parts of [[clock],[deadline],[call],[reply],[reply,call],[call,{...reply,call_id:'foreign'}]]){
        await assert.rejects(recover(plan,read(parts),dir),/tool-unverified/);
        await assert.rejects(receipt(dir,keyFor(plan)),{code:'ENOENT'});
    }
    const original={project,id,status:'completed',result:[clock,message]};
    const old=JSON.stringify(original),file=join(dir,keyFor(plan)+'.json');
    await writeFile(file,old);
    const valid=[{...clock,current_time:'2026-12-25T18:19:00Z'},{...deadline,id:'d'},call,reply];
    const {handoff}=await recover({...plan,supersedeDigest:hash(original.result)},read(valid),dir);
    assert.deepEqual((await receipt(dir,handoff.key)).result,[...valid,message]);
    assert.equal(await readFile(file,'utf8'),old);
});

test('partial Batch counts retain file roles and completed delivery includes the input file',async t=>{
    const dir=await folder(t),counts={total:5,completed:2,failed:1};
    for(const status of ['in_progress','expired','cancelled']){
        const partial=await recover(batchPlan,client(undefined,{...batch,status,request_counts:counts}),dir);
        const {batchProgress:p}=partial;
        assert.deepEqual([p.counts,p.unresolved,p.notStarted,partial.handoff],[counts,2,null,undefined]);
        assert.deepEqual(p.files,{input:'file-in',output:'file-ok',errors:'file-err'});
    }
    const a=await recover(batchPlan,client(),dir);
    assert.equal(a.handoff.digest,hash(refs));
    await assert.rejects(recover(batchPlan,client(undefined,{...batch,input_file_id:'file-new'}),dir));
    assert.deepEqual((await receipt(dir,a.handoff.key)).result,refs);
});

test('completed turns bind both terminal cursors and every timestamp before publication',async t=>{
    const dir=await folder(t);
    for(const change of [{subagent_id:undefined},{started_at:20,completed_at:18},{created_at:6,started_at:3}]){
        await assert.rejects(recover(agentPlan,client(undefined,undefined,{...turn,...change}),dir));
    }
    for(const k of ['first_id','last_id']){
        const c=client();
        c.beta.agents.sessions.turns.items.list=()=>body({data:[output],has_more:false,[k]:'msg_other'});
        await assert.rejects(recover(agentPlan,c,dir),/cursor/);
    }
    assert.deepEqual(await readdir(dir),[]);
    assert.equal((await recover(agentPlan,client(),dir)).handoff.first,true);
});
