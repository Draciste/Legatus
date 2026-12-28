import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewCheck} from '../openai-review-flow.mjs';

const repository='Example/Demo',head='a'.repeat(40),base='b'.repeat(40),merge='c'.repeat(40);
const dir='.github/workflows/test.yml';
const sha=(algo,x)=>createHash(algo).update(x).digest('hex');
const ci={repository,kind:'ci',runId:71,attempt:2},pr={repository,kind:'review',pull:5};
const path='東京/Ž.py',row={path,side:'right',line:9,evidence:'tested'};
const patch='@@ -8,2 +8,3 @@\n still\n-old\n+tested\n+other';
function fake(s={}){
    const repo={id:70,full_name:repository};
    const run={id:71,run_attempt:2,repository:repo,head_repository:repo,workflow_id:22,head_branch:'main',event:'push',
        head_sha:head,status:'completed',conclusion:'failure',path:dir,created_at:'2026-12-24T05:10:00Z',
        referenced_workflows:[{path:'shared@main',sha:s.ref??merge}]};
    const workflow=s.workflow??'name: lib\n',n=Buffer.byteLength(workflow);
    return async(url,init)=>{
        const u=new URL(url),p=u.pathname.slice(('/repos/'+repository).length);
        assert.equal(u.host,'api.github.com');
        assert.equal(init.redirect,p.endsWith('/logs')?'manual':'error');
        assert.equal(init.method??'GET','GET');
        if(p==='/actions/runs/71/attempts/2')return Response.json(run);
        if(p==='/actions/runs/71')return Response.json({...run,run_attempt:s.latest??2});
        if(p==='/actions/runs/71/attempts/2/jobs')return Response.json({total_count:1,jobs:[{
            id:72,name:'macOS',run_id:71,run_attempt:2,head_sha:head,status:'completed',conclusion:'failure',
            steps:[{number:4,name:'Tests',conclusion:'failure'}]}]});
        if(p==='/actions/workflows/22/runs')return Response.json({workflow_runs:[]});
        if(p==='/contents/'+dir){
            assert.equal(u.search,'?ref='+head);
            return Response.json({path:dir,type:'file',name:'test.yml',size:n,sha:sha('sha1','blob '+n+'\0'+workflow),
                encoding:'base64',content:Buffer.from(workflow).toString('base64')});
        }
        if(p==='/actions/runs/71/attempts/2/logs')return new Response(null,{status:s.status??302,
            headers:{location:'https://example.test/no-fetch?private=do-not-log'}});
        if(p==='/actions/runs/71/artifacts'){
            const id=Number(u.searchParams.get('page'));
            return Response.json({total_count:2,artifacts:[{workflow_run:{id:71,repository_id:70,head_sha:head},
                id:s.duplicate?1:id,name:'build',expired:false,expires_at:s.expires??'2101-07-26T14:00:00Z',
                digest:'sha256:'+sha('sha256',id===1?'one':s.artifact??'two'),size_in_bytes:4}]});
        }
        if(p==='/pulls/5')return Response.json({number:5,head:{sha:head},base:{repo,sha:base,ref:'main'},changed_files:1,
            state:'open',locked:s.locked??false,merged:false,draft:false});
        if(p==='/pulls/5/files')return Response.json([{filename:path,additions:s.additions??2,deletions:1,patch:s.patch??patch}]);
        if(p==='/compare/'+base+'...'+head)return Response.json({base_commit:{sha:base},merge_base_commit:{sha:merge}});
        if(!p)return Response.json({...repo,id:s.repoId??70,permissions:s.permissions});
        throw Error('Unexpected request.');
    };
}
const run=(plan,variant)=>reviewCheck(plan,fake(variant),'local-test');

test('CI compares the workflow, reusable workflow, attempt log redirect and all artifact pages independently',async()=>{
    const {snapshot}=await run(ci),plan={...ci,baseline:JSON.parse(JSON.stringify(snapshot))};
    const again=await run(plan);
    assert.equal(again.evidenceReady,true);
    assert.equal(again.sources.contentVerified,false);
    assert.equal(again.rootCause,'unverified');
    assert.equal(again.snapshot.sources.artifacts.rows.length,2);
    assert.equal(again.snapshot.sources.workflow.executedRevision,'unverified');
    assert.doesNotMatch(JSON.stringify(again),/no-fetch|do-not-log/);
    for(const [key,variant] of [['workflow',{workflow:'name: different'}],['workflow',{ref:base}],
        ['logs',{status:410}],['logs',{status:403}],['artifacts',{artifact:'replaced'}],
        ['artifacts',{duplicate:true}],['artifacts',{expires:'2020-01-01T00:00:00Z'}]]){
        const changed=await run(plan,variant);
        assert.deepEqual(changed.sources.changes,[key]);
        assert.equal(changed.evidenceReady,false);
    }
    const gone=await run(ci,{status:404});
    assert.equal((await run({...ci,baseline:gone.snapshot},{status:404})).sources.state,'unverified');
    assert.equal((await run(plan,{latest:3})).evidenceReady,false);
});

test('PR line scoring rejects changed raw patches, incomplete hunks, lost coverage and stale repository identity',async()=>{
    const {snapshot:baseline}=await run(pr);
    const target=baseline.target,old={...row,side:'left',evidence:'old'},other={...row,line:10,evidence:'other'};
    const report={target,assessment:'Review',citations:[row]},plan={...pr,baseline,report};
    const ok=await run(plan,{permissions:{push:true}});
    assert.equal(ok.evidenceReady,true);
    assert.equal(ok.gates.viewer.pullRequestsWrite,'unverified');
    assert.equal(ok.gates.publishAuthorized,false);
    assert.equal((await run(plan)).gates.viewer.state,'write-unconfirmed');
    for(const variant of [{locked:true},{repoId:22},{additions:3},{patch:patch.replace('tested','copied')},
        {patch:patch.replace('-8,2','-8,3')},{patch:patch+'\n@@ -9 +9 @@\n-old\n+tested'}]){
        assert.equal((await run(plan,variant)).evidenceReady,false);
    }
    const reference={target,lines:[{...row,finding:true},{...old,finding:false}]};
    const scored=await run({...plan,reference,report:{...report,citations:[row,old,row,other,{...row,line:8,evidence:'still'}]}});
    assert.equal(scored.evidenceReady,false);
    assert.deepEqual(scored.score,{scope:'labelled-lines-only',positives:1,negatives:1,hit:1,falseAlarm:1,miss:0,
        correctNegative:0,duplicates:1,outside:1,unverified:1,precision:0.5,recall:1,correctnessVerified:false});
    await assert.rejects(run({...plan,reference},{additions:3}),/diff label/);
    await assert.rejects(run({...plan,reference:{...reference,target:{...target,head:base}}}),/label set/);
});
