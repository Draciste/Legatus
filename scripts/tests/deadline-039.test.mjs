import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';

// Delay an actual filesystem operation after it has started. The real timer,
// CLI, SDK, reservations and publication paths run in a separate process.
const stub=String.raw`
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {appendFileSync} from 'node:fs';
const {LEGATUS_FIXTURE_DIR:dir,LEGATUS_FIXTURE_WAIT:point}=process.env;
const note=value=>appendFileSync(path.join(dir,'requests.txt'),value+'\n');
const output={id:'line1',custom_id:'line_1',error:null,response:{status_code:200,request_id:'req_t',body:{
    object:'response',model:'gpt-6-sol',status:'completed',id:'resp_t',output:[{id:'m_ok',role:'assistant',
    status:'completed',type:'message',content:[{type:'output_text',text:'OK'}]}]}}};
globalThis.fetch=async (url,options)=>{
    const route=new URL(url).pathname;
    note(options.method+' '+route);
    if(point==='sent'){
        await hold('sent');
        throw new DOMException('Response not observed','TimeoutError');
    }
    if(route==='/v1/batches/batch_t')return Response.json({object:'batch',id:'batch_t',status:'completed',
        endpoint:'/v1/responses',input_file_id:'file-in',output_file_id:'file-out',error_file_id:null,
        request_counts:{total:1,completed:1,failed:0}});
    if(route==='/v1/files/file-out/content')return new Response(JSON.stringify(output)+'\n');
    if(route==='/v1/audio/speech')return new Response('event: speech.audio.done\ndata: {"type":"speech.audio.done"}\n\n',
        {headers:{'content-type':'text/event-stream'}});
    throw Error('unplanned request');
};
const original=fs.open;
let blocked=false;
async function hold(tag){
    if(blocked||point!==tag)return;
    blocked=true;
    note('wait '+tag);
    const seconds=Number(process.env.LEGATUS_FIXTURE_SECONDS);
    await new Promise(resolve=>setTimeout(resolve,seconds*1000+200));
}
fs.open=async(...args)=>{
    const h=await original(...args), file=String(args[0]);
    if(file===path.join(dir,'checkpoint.jsonl') || file===path.join(dir,'İ.jsonl')){
        const sync=h.sync.bind(h);
        h.sync=async()=>{
            await sync();
            const last=(await fs.readFile(file,'utf8')).trim().split('\n').at(-1);
            if(last&&JSON.parse(last).phase==='downloaded')await hold('batch');
            if(last&&['dispatch_pending','upload_create_pending','wait_started'].includes(JSON.parse(last).phase))
                await hold('pending');
        };
    }
    if(path.basename(file).startsWith('.legatus-part-')){
        const write=h.writeFile.bind(h),stat=h.stat.bind(h);
        h.writeFile=async(...a)=>{
            const v=await write(...a);
            if(point==='empty'||point==='file')note('wrote');
            await hold('speech');
            return v;
        };
        h.stat=async(...a)=>{
            const s=await stat(...a);
            await hold(s.size>0?'file':'empty');
            return s;
        };
    }
    return h;
};
syncBuiltinESMExports();
`;
const cli=fileURLToPath(new URL('../openai-agents.mjs',import.meta.url));
test('A deadline just before opening a file stream returns one result and releases reservations',{timeout:90000},async t=>{
    const temp=await fs.mkdtemp(join(tmpdir(),'legatus-čas-'));
    const hook=join(temp,'local.mjs');
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    await fs.writeFile(hook,stub);
    // Reserve time to reach the intended operation even on a busy runner.
    // Use real deadlines and prove whether a chunk was written before expiry.
    for(const point of ['batch','speech','empty','file']){
        const dir=await fs.mkdtemp(join(temp,point)), checkpointPath=join(dir,'checkpoint.jsonl');
        const outputFile=join(dir,'download.bin');
        const run=(inv,mode)=>{
            const child=spawnSync(process.execPath,['--import',pathToFileURL(hook).href,cli],{windowsHide:true,
                encoding:'utf8',timeout:24000,input:JSON.stringify(inv),
                env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(OPENAI_|NODE_|LEGATUS_|CODEX_)/i.test(k))),
                    LEGATUS_UPDATE_MODE:'manual',OPENAI_API_KEY:'sk-'+'OFFLINE'.repeat(4),LEGATUS_FIXTURE_DIR:dir,LEGATUS_FIXTURE_WAIT:mode,
                    LEGATUS_FIXTURE_SECONDS:String(inv.timeoutSeconds??60)}});
            assert.ifError(child.error);
            assert.equal(child.status,mode?1:0,child.stderr+child.stdout.slice(-300));
            assert.doesNotMatch(child.stderr,/uncaught|unhandled/i);
            const lines=child.stdout.trim().split('\n');
            assert.equal(lines.length,1);
            return JSON.parse(lines[0]);
        };
        const retrieval={action:'files.content',id:'file-out',outputFile};
        const request=point==='batch'?{action:'batches.wait',id:'batch_t',outputDirectory:dir}:
            point==='speech'?{action:'audio.speech.create',outputFile,request:{model:'fixture',voice:'alloy',input:'ok',stream_format:'sse'}}:retrieval;
        const result=run({...request,checkpointPath,timeoutSeconds:3},point);
        const files=await fs.readdir(dir);
        assert.ok(files.includes('checkpoint.jsonl'),JSON.stringify(result));
        const last=JSON.parse((await fs.readFile(checkpointPath,'utf8')).trim().split('\n').at(-1));
        const calls=(await fs.readFile(join(dir,'requests.txt'),'utf8')).trim().split('\n');
        assert.equal(calls.at(-1),'wait '+point,JSON.stringify({point,calls,result}));
        if(point==='empty'||point==='file'){
            assert.deepEqual(calls,['GET /v1/files/file-out/content',...(point==='file'?['wrote']:[]),'wait '+point]);
            assert.equal(result.dispatch,'response-received');
            assert.equal(result.localArtifact.state,'not-confirmed');
        }
        assert.equal(calls.filter(s=>s.startsWith('POST')).length,point==='speech'?1:0);
        const expected=['requests.txt','checkpoint.jsonl'];
        if(point==='batch'){
            assert.equal(result.data.artifactVerification.state,'deadline');
            assert.equal(result.data.outcome,'review-required');
            assert.equal(last.phase,'batch_wait_ended');
            expected.push('output.jsonl');
            const saved=JSON.parse(await fs.readFile(join(dir,'output.jsonl'),'utf8'));
            assert.equal(saved.custom_id,'line_1');
        }else{
            assert.equal(last.phase,'error');
            assert.equal(result.stage,'download');
            assert.equal(result.localDeadlineReached,true);
            assert.equal(result.outcomeUnconfirmed,point==='speech');
        }
        assert.deepEqual(files.sort(),expected.sort());
        // Reuse a released path with a different, read-only operation.
        const target=point==='batch'?join(dir,'error.jsonl'):outputFile;
        const resumed=run({...retrieval,outputFile:target},'');
        assert.equal(resumed.data.bytes,(await fs.stat(target)).size);
    }
});

test('Pending flush expiry sends nothing, sent writes retain uncertainty, and pending intent survives locally',{timeout:100000},async t=>{
    const temp=await fs.mkdtemp(join(tmpdir(),'legatus-čekání-'));
    const hook=join(temp,'local.mjs');
    t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    await fs.writeFile(hook,stub);
    const inputFile=join(temp,'data.txt');
    await fs.writeFile(inputFile,'test');
    for (const spec of [
        {action:'responses.retrieve',id:'resp_test',request:{stream:true,starting_after:1}},
        {action:'environments.create',request:{environment:{type:'openai_hosted'}},idempotencyKey:'idem_1'},
        {action:'batches.wait',id:'batch_t'},
        {action:'uploads.transfer',inputFile,request:{purpose:'user_data',mime_type:'text/plain'}},
        {action:'workspace.trigger',id:'agtch_fixture',request:{input:'hello'}},
        {action:'responses.create',request:{model:'fixture',input:'ok'}},
    ]) {
        const sent=spec.action==='responses.create', stream=spec.action==='responses.retrieve';
        const dir=await fs.mkdtemp(join(temp,'job'));
        const checkpointPath=join(dir,stream?'İ.jsonl':'checkpoint.jsonl');
        const inv={...spec,checkpointPath,timeoutSeconds:stream?2:1,...(stream?{eventFile:join(dir,'events-日本.jsonl')}:{})};
        const child=spawnSync(process.execPath,['--import',pathToFileURL(hook).href,cli],{windowsHide:true,
            encoding:'utf8',timeout:24000,input:JSON.stringify(inv),
            env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(OPENAI_|NODE_|LEGATUS_|CODEX_)/i.test(k))),
                LEGATUS_UPDATE_MODE:'manual',OPENAI_API_KEY:'sk-'+'OFFLINE'.repeat(4),
                OPENAI_WORKSPACE_AGENT_ACCESS_TOKEN:'fixture-token-0123456789',LEGATUS_FIXTURE_DIR:dir,
                LEGATUS_FIXTURE_WAIT:sent?'sent':'pending',LEGATUS_FIXTURE_SECONDS:String(inv.timeoutSeconds)}});
        assert.ifError(child.error);
        assert.equal(child.status,1,child.stderr);
        const row=JSON.parse(child.stdout.trim()),info=spec.action+' '+JSON.stringify(row);
        assert.equal(row.dispatch,sent?'attempted':'not-attempted',info);
        assert.equal(row.receipt.timeoutPhase,sent?'before-headers':'before-api-dispatch',info);
        assert.equal(row.receipt.prewarm,undefined);
        assert.equal(row.localDeadlineReached,true);
        assert.equal(row.outcomeUnconfirmed,sent);
        assert.equal(row.stage,sent?'request':spec.action==='workspace.trigger'?'workspace':'preflight');
        const calls=(await fs.readFile(join(dir,'requests.txt'),'utf8')).trim().split('\n');
        assert.deepEqual(calls,sent?['POST /v1/responses','wait sent']:['wait pending']);
        const lines=(await fs.readFile(checkpointPath,'utf8')).trim().split('\n').map(l=>JSON.parse(l));
        assert.ok(lines.some(x=>['dispatch_pending','upload_create_pending','wait_started'].includes(x.phase)));
        assert.equal(lines.at(-1).phase,'error');
        assert.equal(lines.at(-1).timeoutPhase,row.receipt.timeoutPhase);
        assert.equal(lines.at(-1).dispatch,row.dispatch);
        assert.equal(lines.at(-1).outcomeUnconfirmed,sent);
    }
});
