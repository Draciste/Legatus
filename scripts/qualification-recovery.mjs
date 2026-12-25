// Deliberately separate processes. The fixture accepts exactly one POST, then drops its reply.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,writeFile,readFile,rm,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {measureRecovery} from './openai-recovery.mjs';

const script=fileURLToPath(import.meta.url);
const id='resp_synthetic_restart';
const expected=[{type:'message',id:'msg_test',role:'assistant',status:'completed',content:[{type:'output_text',text:'Příliš 🧪'}]}];

export async function exerciseRecovery(root) {
    const dir=await mkdtemp(join(tmpdir(),'legatus-restore-'));
    try {
        const run=phase=>{
            const child=spawnSync(process.execPath,[script,phase,resolve(fileURL(root)),dir],{
                env:{SystemRoot:process.env.SystemRoot,LANG:'C',LEGATUS_UPDATE_MODE:'manual'},
                timeout:20000,windowsHide:true,encoding:'utf8'
            });
            if(child.error)throw child.error;
            if(child.status!==0)throw Error('Recovery qualification failed during '+phase+' '+child.stderr.slice(-480));
            return JSON.parse(child.stdout);
        };
        assert.equal(run('timeout').timedOut,true);
        const unknown=await measureRecovery({project:'proj_trial',stored:true,disconnectedAt:performance.now()},null,dir);
        assert.deepEqual([unknown.state,unknown.reads,unknown.resubmissions],['unconfirmed',0,0]);
        assert.equal(await readFile(join(dir,'requests'),'utf8'),'POST ');
        const first=run('restart'),again=run('restart');
        assert.equal(first.result.handoff.first,true);
        assert.equal(again.result.handoff.first,false);
        assert.equal(first.result.handoff.digest,again.result.handoff.digest);
        assert.deepEqual(JSON.parse(await readFile(join(dir,first.result.handoff.key+'.json'))).result,expected);
        assert.equal(await readFile(join(dir,'requests'),'utf8'),'POST GET GET ');
        return {syntheticRequests:3,accepted:1,reads:2,handOffs:1,recoveryMs:first.elapsedMs};
    }finally{await rm(dir,{recursive:true,force:true});}
}
function fileURL(root){return root instanceof URL?fileURLToPath(root):root;}

if(process.argv[1]&&resolve(process.argv[1])===script&&['timeout','restart'].includes(process.argv[2])){
    const [phase,root,dir]=process.argv.slice(2);
    const {buildClient}=await import('./openai-agents.mjs');
    const client=await buildClient('sk-synthetic-recovery-only',root,async(url,init)=>{
        await appendFile(join(dir,'requests'),init.method+' ');
        if(phase==='timeout'){
            assert.equal(init.method,'POST');
            assert.equal(new URL(url).pathname,'/v1/responses');
            await writeFile(join(dir,'accepted'),id,{flag:'wx'});
            await writeFile(join(dir,'ticket'),id,{flag:'wx'});
            return new Promise((_,reject)=>{
                const abort=()=>reject(new DOMException('timeout','AbortError'));
                if(init.signal.aborted)abort();
                else init.signal.addEventListener('abort',abort,{once:true});
            });
        }
        assert.equal(init.method,'GET');
        assert.equal(new URL(url).pathname,'/v1/responses/'+await readFile(join(dir,'accepted'),'utf8'));
        return Response.json({id,status:'completed',object:'response',output:expected});
    });
    if(phase==='timeout'){
        await assert.rejects(client.responses.create({model:'fixture',input:'probe',store:true},{timeout:125}),
            e=>e.name==='APIConnectionTimeoutError'||e.constructor.name==='APIConnectionTimeoutError');
        console.log(JSON.stringify({timedOut:true}));
    }else{
        const result=await measureRecovery({resourceId:await readFile(join(dir,'ticket'),'utf8'),project:'proj_trial',
            stored:true,disconnectedAt:performance.now()},client,dir);
        assert.equal(result.state,'recovered');
        console.log(JSON.stringify(result));
    }
}
