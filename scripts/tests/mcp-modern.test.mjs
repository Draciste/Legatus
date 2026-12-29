import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { provisionTasks } from '../openai-mcp-tasks.mjs';
import { integrationSkip, requireJobPage } from '../test-qualification.mjs';

const version='2026-07-28', ns='io.modelcontextprotocol/', extension=ns+'tasks';
const clientInfo={name:'Tester-猫',version:'1'};
const legacy={protocolVersion:version,clientInfo,capabilities:{}};
function modern(params={},tasks=false){
    return {...params,_meta:{[ns+'protocolVersion']:version,[ns+'clientInfo']:clientInfo,
        [ns+'clientCapabilities']:tasks?{extensions:{[extension]:{}}}:{}}};
}
async function directories(t){
    const home=await realpath(await mkdtemp(join(tmpdir(),'legatus-mcp-č-')));
    t.after(()=>rm(home,{recursive:true,force:true}));
    const paths=[join(home,'jobs'),join(home,'tasks'),join(home,'other')];
    for(const dir of paths) await mkdir(dir,{mode:0o700});
    return paths;
}
function exchange(dir,store,inputs) {
    const proc=spawn(process.execPath,[fileURLToPath(new URL('../openai-workbench-mcp.mjs',import.meta.url)),dir],
        {windowsHide:true,env:{...process.env,LEGATUS_UPDATE_MODE:'manual',LEGATUS_MCP_TASK_DIR:store??'',
            LEGATUS_MCP_REMOTE_PROJECT:'',LEGATUS_MCP_REMOTE_IDS:''}});
    const frames=[];
    let diagnostic='';
    proc.stderr.on('data',b=>{diagnostic+=b;});
    createInterface({input:proc.stdout}).on('line',line=>frames.push(JSON.parse(line)));
    const result=new Promise((resolve,reject)=>{
        proc.once('error',reject);
        proc.once('close',code=>code===0?resolve(frames):reject(Error(diagnostic)));
    });
    for(const [id,method,params] of inputs) proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    proc.stdin.end();
    return result;
}

test('A dual or modern MCP client obtains tools on first contact with per-request metadata',async t=>{
    const [dir]=await directories(t);
    const hello=await exchange(dir,null,[[1,'server/discover',modern()]]);
    // No implicit rescue by initialize once a server speaks the new dialect.
    assert.deepEqual(hello[0].result.supportedVersions,[version]);
    assert.deepEqual(hello[0].result.capabilities,{tools:{}});
    const frames=await exchange(dir,null,[[1,'tools/list',modern()],
        [2,'tools/call',modern({name:'find_action',arguments:{query:'batches.wait'}})],
        [3,'tools/list',{_meta:{[ns+'protocolVersion']:version}}],
        [4,'server/discover',{_meta:{...modern()._meta,[ns+'protocolVersion']:'2099-12-01'}}],
        [5,'tools/list',{}],[6,'tools/list',{_meta:{...modern()._meta,[ns+'clientInfo']:{name:'bad'}}}],
        [7,'initialize',legacy],[8,'tools/list',{}],[9,'tools/list',modern()],
        [10,'tools/call',modern({name:'list_jobs',task:{}})],[11,'tasks/get',modern({taskId:'foreign'})]]);
    const get=n=>frames.find(x=>x.id===n);
    for(const i of [1,2,9]){
        assert.equal(get(i).result.resultType,'complete');
        assert.equal(get(i).result._meta[ns+'serverInfo'].name,'legatus-mcp');
    }
    for (const result of [hello[0].result,get(1).result,get(9).result]) {
        assert.equal(result.ttlMs,0);
        assert.equal(result.cacheScope,'private');
    }
    for (const result of [get(2).result,get(7).result,get(8).result]) {
        assert.ok(!Object.hasOwn(result,'ttlMs') && !Object.hasOwn(result,'cacheScope'));
    }
    assert.ok(get(1).result.tools.some(x=>x.name==='find_action'));
    assert.match(get(2).result.content[0].text,/batches\.wait/);
    assert.deepEqual([3,4,5,6,10,11].map(i=>get(i).error.code),[-32602,-32022,-32601,-32602,-32602,-32021]);
    assert.equal(get(7).result.protocolVersion,'2025-11-25');
    assert.ok(get(7).result.capabilities.tasks);
    assert.equal(get(8).result.tools.find(x=>x.name==='list_jobs').execution.taskSupport,'optional');
    assert.ok(get(9).result.tools.every(x=>!x.execution));
    const [denied]=await exchange(dir,null,[[1,'initialize',{...legacy,capabilities:{tasks:false}}]]);
    assert.ok(!denied.result.capabilities.tasks);
});

test('Durable MCP tasks bind checkpoint scope across restart, including tool errors and repeated retrieval',async t=>{
    const [jobs,store,other]=await directories(t);
    const invalid={name:'list_jobs',arguments:{limit:0}};
    const first=await exchange(jobs,store,[[1,'server/discover',modern()],
        [2,'tools/call',modern(invalid,true)],[3,'tools/call',modern(invalid)]]);
    assert.deepEqual(first.find(r=>r.id===1).result.capabilities.extensions[extension],{});
    const task=first.find(r=>r.id===2).result;
    assert.equal(task.resultType,'task');assert.equal(task.status,'working');
    assert.equal(first.find(r=>r.id===3).result.isError,true);
    const params={taskId:task.taskId};
    const [get,twice,declined,unknown,update,cancel,after]=await exchange(jobs,store,[
        [1,'tasks/get',modern(params,true)],[2,'tasks/get',modern(params,true)],
        [3,'tasks/get',modern(params)],[4,'tasks/get',modern({taskId:'../wrong'},true)],
        [5,'tasks/update',modern({...params,inputResponses:{}},true)],
        [6,'tasks/cancel',modern(params,true)],[7,'tasks/get',modern(params,true)]]);
    assert.equal(get.result.status,'completed');
    assert.equal(get.result.result.resultType,'complete');
    assert.equal(get.result.result.isError,true);
    assert.equal(get.result.result.structuredContent.code,'invalid_tool_input');
    assert.deepEqual(get.result,twice.result);assert.deepEqual(get.result,after.result);
    assert.equal(declined.error.code,-32021);assert.equal(unknown.error.code,-32602);
    assert.equal(update.result.resultType,'complete');assert.equal(cancel.result.resultType,'complete');
    const [unrelated]=await exchange(other,store,[[1,'tasks/get',modern(params,true)]]);
    assert.equal(unrelated.error.code,-32602);
});
test('MCP cancellation does not resurrect a durable task or emit the cancelled RPC result',async t=>{
    const [jobs,store]=await directories(t);
    await assert.rejects(provisionTasks(jobs,jobs));
    const one=await provisionTasks(store,jobs),two=await provisionTasks(store,jobs);
    let resolve;
    const task=await one.start(()=>new Promise(r=>{resolve=r;}));
    assert.equal((await two.access(task.taskId)).status,'working');
    assert.equal((await two.access(task.taskId,true)).status,'cancelled');
    resolve({content:[]});await one.drain();
    assert.equal((await two.access(task.taskId)).status,'cancelled');
    const frames=await exchange(jobs,store,[[1,'tools/call',modern({name:'list_jobs'})],
        [undefined,'notifications/cancelled',modern({requestId:1})],[2,'ping',modern()],
        [3,'server/discover',modern()],[4,'logging/setLevel',modern({level:'notice'})]]);
    assert.deepEqual(frames.map(x=>x.id),[2,3,4]);
    assert.equal(frames[0].error.code,-32601);
    assert.equal(frames[1].result.resultType,'complete');
    assert.equal(frames[2].error.code,-32601);
});

test('MCP persisted read survives graceful stdio EOF before polling', {timeout:30000,skip:integrationSkip()}, async t=>{
    const [jobs,store]=await directories(t);
    const [start]=await exchange(jobs,store,[[1,'tools/call',modern({name:'list_jobs'},true)]]);
    assert.equal(start.result.resultType,'task');
    const [reply]=await exchange(jobs,store,[[2,'tasks/get',modern({taskId:start.result.taskId},true)]]);
    assert.equal(reply.result.status,'completed');
    assert.deepEqual(requireJobPage(reply.result.result).jobs,[]);
});

test('Actual stdio lookup returns the intended action for the full valid multilingual set',async t=>{
    const {readFile}=await import('node:fs/promises');
    const [dir]=await directories(t);
    const cases=JSON.parse(await readFile(new URL('discovery-scenarios.json',import.meta.url),'utf8')).filter(x=>x[1]!=='invalid');
    const replies=await exchange(dir,null,cases.map(([text],i)=>{
        const repeated=/^(\d+) times (\d+)$/.exec(text);
        const query=repeated?String.fromCodePoint(Number(repeated[1])).repeat(Number(repeated[2])):text;
        return [i+1,'tools/call',modern({name:'find_action',arguments:{query,limit:1}})];
    }));
    assert.equal(replies.length,cases.length);
    for(const [i,[q,id]] of cases.entries()){
        const result=replies.find(x=>x.id===i+1)?.result;
        assert.ok(result?.content?.[0]&&!result.isError,q);
        const value=JSON.parse(result.content[0].text);
        assert.equal(value.matches[0]?.action??'-',id,q);
        assert.equal(value.dispatch,false);
        assert.equal(value.authorized,false);
    }
});

test('Modern local reads reserve capacity before directory IO and expire without touching unrelated data',async t=>{
    const {writeFile,readdir}=await import('node:fs/promises');
    const [jobs,store,other]=await directories(t);
    await assert.rejects(provisionTasks(store,jobs,store),/separate/);
    await assert.rejects(provisionTasks(store,jobs,join(store,'results')),/separate/);
    await writeFile(join(store,'private.done'),'leave this');
    const now=Date.now();
    const clock=t.mock.method(Date,'now',()=>now);
    const tasks=await provisionTasks(store,jobs,other);
    const pending=[],run=()=>new Promise(r=>pending.push(r));
    const launched=await Promise.all(Array.from({length:7},()=>tasks.start(run)));
    assert.equal(pending.length,2);
    const accepted=launched.filter(Boolean);
    assert.equal(accepted.length,2);
    for(const done of pending)done({content:[]});
    await tasks.drain();
    const id=accepted[0].taskId;
    clock.mock.mockImplementation(()=>now+119999);
    assert.equal((await tasks.access(id)).status,'completed');
    clock.mock.mockImplementation(()=>now+120000);
    assert.equal(await tasks.access(id),null);
    assert.deepEqual(await readdir(store),['private.done']);
});

test('The MCP entry answers on the native directory identity and durable reads reject redirects and overlap',async t=>{
    const {directoryRoot}=await import('../openai-mcp-tasks.mjs');
    const {symlink}=await import('node:fs/promises');
    const {spawnSync}=await import('node:child_process');
    const [jobs,store,other]=await directories(t);
    const windows=process.platform==='win32';
    const name=windows?join(jobs,'..','JOBS'):jobs;
    const alias=await realpath(name).then(c=>c===jobs?name:jobs,()=>jobs);
    assert.equal(await directoryRoot(alias),jobs);
    await assert.rejects(directoryRoot('relative'),/absolute/);
    const entry=fileURLToPath(new URL('../openai-workbench-mcp.mjs',import.meta.url));
    const spelling=windows?entry.replace('openai-workbench-mcp.mjs','OPENAI-WORKBENCH-MCP.mjs'):entry;
    const script=await realpath(spelling).then(async v=>v===await realpath(entry)?spelling:entry,()=>entry);
    const input=JSON.stringify({jsonrpc:'2.0',id:71,method:'server/discover',params:modern()})+'\n';
    const launch=argv=>{
        const run=spawnSync(process.execPath,argv,{windowsHide:true,encoding:'utf8',timeout:30000,input,
            env:{...process.env,LEGATUS_MCP_TASK_DIR:store,LEGATUS_UPDATE_MODE:'manual',
                LEGATUS_MCP_REMOTE_PROJECT:'',LEGATUS_MCP_REMOTE_IDS:''}});
        assert.ifError(run.error);
        assert.equal(run.status,0,run.stderr);
        assert.ok(run.stdout.trim(),'MCP exited successfully without answering');
        const reply=JSON.parse(run.stdout);
        assert.equal(reply.id,71);
        assert.deepEqual(reply.result.supportedVersions,[version]);
    };
    launch([script,alias,other]);
    launch(['--input-type=module','-e',
        "import {serve} from "+JSON.stringify(new URL('../openai-workbench-mcp.mjs',import.meta.url).href)+
        ";await serve("+JSON.stringify(alias)+","+JSON.stringify(other)+",null)"]);
    const mirror=join(other,'entrance'),inner=join(store,'inner');
    await mkdir(inner,{mode:0o700});
    await symlink(store,mirror,windows?'junction':'dir');
    await assert.rejects(provisionTasks(mirror,jobs),/unlinked/);
    await assert.rejects(provisionTasks(join(mirror,'inner'),jobs),/unlinked/);
    await assert.rejects(provisionTasks(jobs,alias),/separate/);
    await assert.rejects(provisionTasks(inner,jobs,store),/separate/);
});

test('unknown wire revisions receive the actual discovery offers and can retry', async t=>{
    const [dir]=await directories(t);
    const attempt=protocol=>[1,'server/discover',{_meta:{...modern()._meta,[ns+'protocolVersion']:protocol}}];
    for (const protocol of ['v999.0.0','2099-12-24','2025-11-25']){
        const [refusal]=await exchange(dir,null,[attempt(protocol)]);
        assert.equal(refusal.error.code,-32022);
        assert.equal(refusal.error.data.requested,protocol);
        assert.deepEqual(refusal.error.data.supported,[version]);
        for(const supported of refusal.error.data.supported){
            const [replay]=await exchange(dir,null,[attempt(supported)]);
            assert.deepEqual(replay.result.supportedVersions,refusal.error.data.supported);
        }
    }
    for (const protocol of [false,null,{},2,' ']){
        const [bad]=await exchange(dir,null,[attempt(protocol)]);
        assert.equal(bad.error.code,-32602);
    }
});
