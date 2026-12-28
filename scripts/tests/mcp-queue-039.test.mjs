import assert from 'node:assert/strict';
import test from 'node:test';
import { integrationSkip, requireJobPage } from '../test-qualification.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp,writeFile,rm,utimes } from 'node:fs/promises';

const entry=new URL('../openai-workbench-mcp.mjs',import.meta.url).href;
const related='io.modelcontextprotocol/related-task';
async function session(t){
    const dir=await mkdtemp(join(tmpdir(),'legatus-任务-'));
    const src="import {serve} from "+JSON.stringify(entry)+";"+
        "import {existsSync,realpathSync} from 'node:fs';"+
        "const client={beta:{agents:{}},responses:{retrieve:id=>({asResponse:async()=>{"+
        "for(let i=0;i<500&&!existsSync(process.env.READ_GATE);i++)await new Promise(r=>setTimeout(r,10));"+
        "return Response.json({object:'response',id,status:'queued',output:[]});}})}};"+
        "await serve(realpathSync(process.env.ONE_DIR),null,null,client);";
    const gate=join(dir,'opened');
    const proc=spawn(process.execPath,['--input-type=module','-e',src],{windowsHide:true,stdio:['pipe','pipe','inherit'],
        env:{...process.env,LEGATUS_UPDATE_DIR:dir,LEGATUS_UPDATE_MODE:'manual',ONE_DIR:dir,READ_GATE:gate,
            LEGATUS_MCP_REMOTE_PROJECT:'proj_test',LEGATUS_MCP_REMOTE_IDS:'resp_1,resp_2'}});
    const exited=new Promise(r=>proc.on('exit',r));
    t.after(async()=>{
        proc.stdin.end();
        await exited;
        await rm(dir,{recursive:true,force:true});
    });
    const it=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
    const read=async()=>{const {value,done}=await it.next();assert.equal(done,false);return JSON.parse(value);};
    const send=(id,method,params)=>proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    send(0,'initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'probe',version:'1'},capabilities:{}});
    assert.ok((await read()).result.capabilities.tasks);
    return {read,send,dir,release:()=>writeFile(gate,'ok')};
}

test('Both new and retrieved Tasks bind the same task ID, regardless of incoming metadata', {timeout:30000}, async t=>{
    const {read,send,release}=await session(t);
    await release();
    send(1,'tools/call',{name:'recover_remote',arguments:{resourceId:'resp_1'},task:{}});
    const created=(await read()).result, taskId=created.task.taskId;
    assert.equal(created._meta?.[related].taskId,taskId);
    for(const method of ['tasks/result','tasks/get']){
        send(2,method,{taskId,_meta:{[related]:{taskId:'other'}}});
        const r=(await read()).result;
        if(method==='tasks/get'){
            assert.equal(r.taskId,taskId);
            assert.equal(r._meta?.[related],undefined);
        } else {
            assert.equal(r._meta[related].taskId,taskId);
            assert.equal(r.isError??false,false);
        }
    }
});

test('Pending MCP reads, repeated result waiters and task saturation leave control requests responsive', {timeout:35000}, async t=>{
    const {read,send,release}=await session(t);
    const ids=[];
    for(const n of [1,2,3]){
        send(n,'tools/call',{name:'recover_remote',arguments:{resourceId:n===2?'resp_2':'resp_1'},task:{}});
        const created=await read();
        if(n===3)assert.equal(created.error.code,-32000);
        else ids.push(created.result.task.taskId);
    }
    assert.notEqual(ids[0],ids[1]);
    for(let n=0;n<36;n++)send(10+n,'tasks/result',{taskId:ids[n%2]});
    send('ping','ping');send('state','tasks/get',{taskId:ids[1]});send('list','tools/list');
    let refused=0;
    for(const id of ['ping','state','list']){
        let reply=await read();
        while(reply.error?.code===-32000){refused++;reply=await read();}
        assert.equal(reply.id,id);
        if(id==='state')assert.equal(reply.result.status,'working');
    }
    assert.ok(refused>0&&refused<36);
    await release();
    const seen=new Set();
    for(let n=refused;n<36;n++){
        const r=await read();
        assert.equal(r.result._meta[related].taskId,ids[(r.id-10)%2]);
        assert.equal(r.result.isError??false,false);
        assert.equal(seen.has(r.id),false);
        seen.add(r.id);
    }
    assert.ok(seen.has(10)&&seen.has(11));
});
test('A direct recovery read does not block a ping on the same connection', {timeout:20000}, async t=>{
    const {send,read,release}=await session(t);
    send(1,'tools/call',{name:'recover_remote',arguments:{resourceId:'resp_1'}});
    send(2,'ping');
    assert.equal((await read()).id,2);
    await release();
    assert.equal((await read()).id,1);
});
test('Job filters follow the original session across page boundaries with a separate turn action', {timeout:90000,skip:integrationSkip()}, async t=>{
    const {send,read,dir}=await session(t);
    const add=async(name,sessionId,turnId,days)=>{
        const file=join(dir,name+'.jsonl');
        await writeFile(file,JSON.stringify({action:'sessions.create',clientRequestId:'local_1',sessionId,turnId,daybreak:{requestedProgram:'daybreak_blue',
            configurationState:'confirmed',acceptanceState:'accepted'},phase:'stream_ended',outcome:'agent.session.turn.completed'})+'\n');
        const date=new Date(Date.UTC(2026,1,days));await utimes(file,date,date);
    };
    await add('other','sess_A1','turn_X',4);
    await add('match','sess_A','turn_Y',3);
    await add('more','sess_B','turn_Z',2);
    const page=async(args={},expectedError)=>{
        send(1,'tools/call',{name:'list_jobs',arguments:{limit:1,resourceId:'sess_A',...args}});
        const q=await read();
        assert.equal(q.id,1);
        assert.ok(q.result && !q.error,JSON.stringify(q.error));
        if (expectedError) {
            assert.equal(q.result.isError,true);
            assert.equal(q.result.structuredContent?.code,expectedError);
            return q.result.structuredContent;
        }
        return requireJobPage(q.result,args.limit??1);
    };
    const p=await page();
    assert.equal(p.match,'unverified-on-page',JSON.stringify(p));
    assert.equal(p.hasMore,true);
    const next=await page({cursor:p.nextCursor});
    assert.equal(next.match,'checkpoint-found',JSON.stringify(next));
    assert.equal(next.jobs[0].next.id,'turn_Y');
    assert.equal(next.jobs[0].next.request.session_id,'sess_A');
    assert.equal(next.remoteStatusVerified,false);
    await add('other','sess_A1','turn_X',5);
    const changed=await page({cursor:p.nextCursor},'checkpoint_source_changed');
    assert.equal(changed.code,'checkpoint_source_changed');
    assert.match(changed.message,/restart/i);
    assert.equal((await page({resourceId:'turn_Y'},'invalid_tool_input')).code,'invalid_tool_input');
    assert.equal((await page({limit:8})).jobs.length,1);
    await add('suffixed','sess_A_2','turn_D',6);
    const exact=await page({limit:8});
    assert.deepEqual(exact.jobs.map(x=>x.acceptedResourceId),['sess_A']);
    for(const id of ['resp_A','resp_A1','resp_A_2'])
        await writeFile(join(dir,id+'.jsonl'),JSON.stringify({action:'responses.retrieve',phase:'response_received',
            clientRequestId:id,resourceId:id,resourceStatus:'completed'})+'\n');
    const exactResponse=await page({limit:12,resourceId:'resp_A'});
    assert.deepEqual(exactResponse.jobs.map(x=>x.acceptedResourceId),['resp_A']);
    assert.equal(exactResponse.hasMore,false);
});

test('Inline session configuration review survives a checkpoint and list_jobs', {timeout:90000,skip:integrationSkip()},async t=>{
    const {run}=await import('./invoke-fixture.mjs');
    const {send,read,dir}=await session(t);
    const id='sess_Check',model='gpt-6-sol',environment={type:'none'},agent={model};
    const request={agent,environment,input:'Check the result'};
    const reply={object:'agent.session',id,status:'in_progress',environment,agent};
    const good=await run('sessions.create',request,{},reply);
    assert.equal(good.exit,0);
    assert.equal(good.receipt.agentConfiguration?.state,'matched','missing or mismatched inline session configuration');
    const result=await run('sessions.create',request,{checkpointPath:join(dir,'session.jsonl')},
        {...reply,environment:{type:'openai_hosted'}});
    assert.equal(result.calls.length,1);
    assert.equal(result.receipt.nextStep,'review');
    assert.equal(result.receipt.sessionId,id);
    send(1,'tools/call',{name:'list_jobs',arguments:{resourceId:id}});
    const listed=await read();
    assert.ok(listed?.result && !listed.error,JSON.stringify(listed?.error));
    const report=requireJobPage(listed.result);
    assert.equal(report.jobs.length,1);
    assert.equal(report.jobs[0].configurationReview,true);
    assert.equal(report.jobs[0].next.category,'review_configuration');
});
