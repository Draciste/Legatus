// Read-only GitHub evidence and explicit, resumable agent handoff. No comments, edits or re-runs.
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {prepareAgent} from './openai-review.mjs';
import {hash,archiveRoot,projectClient,publishOnce,readRemote} from './openai-recovery.mjs';
import {json} from './update/core.mjs';
import {parseApiJson} from './openai-json.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const positive=n=>Number.isSafeInteger(n)&&n>0;
const sha=s=>typeof s==='string'&&/^[0-9a-f]{40}$/.test(s);
const bounded=s=>typeof s==='string'&&s.trim()&&s.length<=512;
const sessionId=s=>typeof s==='string'&&/^sess_[\w-]{1,190}$/.test(s);
const cap={signal:undefined,maxRetries:0,timeout:30000};

export async function githubSnapshot(target,transport=fetch,token=process.env.LEGATUS_GITHUB_READ_TOKEN){
    const {repository,runId,attempt,pull,kind}=target;
    check(typeof repository==='string'&&/^[a-zA-Z0-9][\w-]{0,99}\/[\w-][\w.-]{0,99}$/.test(repository)&&
        (kind==='ci'?positive(runId)&&positive(attempt):['review','security'].includes(kind)&&positive(pull)),
        'Pin repository and run/attempt or pull number.');
    const signal=AbortSignal.timeout(60000);
    async function get(suffix){
        const headers={Accept:'application/vnd.github+json','User-Agent':'Legatus-review'};
        if(token)headers.Authorization='Bearer '+token;
        const response=await transport('https://api.github.com/repos/'+repository+suffix,{redirect:'error',headers,signal});
        check(response.status===200,'GitHub evidence unavailable ('+response.status+').');
        let n=0; const chunks=[];
        for await(const b of response.body){n+=b.length;check(n<=8*1024*1024,'GitHub evidence too large.');chunks.push(b);}
        return parseApiJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    }
    const matches=r=>typeof r==='string'&&r.toLowerCase()===repository.toLowerCase();
    if(kind==='ci'){
        const path='/actions/runs/'+runId+'/attempts/'+attempt;
        const run=await get(path);
        const head=run.head_sha,workflow=run.workflow_id;
        check(matches(run.repository?.full_name)&&run.id===runId&&run.run_attempt===attempt&&run.status==='completed'&&
            sha(head)&&positive(workflow)&&bounded(run.conclusion),'Wrong or incomplete CI attempt.');
        const steps=[],jobs=new Set(),outcomes=[];
        for(let i=1;i<=20;i++){
            const page=await get(path+'/jobs?per_page=100&page='+i);
            check(Array.isArray(page.jobs)&&positive(page.total_count)&&page.jobs.length,'Incomplete job evidence.');
            for(const job of page.jobs){
                check(job.run_id===runId&&job.run_attempt===attempt&&job.head_sha===head&&positive(job.id)&&!jobs.has(job.id)&&
                    job.status==='completed'&&bounded(job.name),'Wrong job identity.');
                jobs.add(job.id);
                check(bounded(job.conclusion),'Missing job conclusion.');
                outcomes.push({job:job.id,name:job.name,conclusion:job.conclusion,stepsObserved:job.steps?.length??0});
                if(job.conclusion==='failure'||job.conclusion==='timed_out'){
                    const failed=(job.steps??[]).filter(s=>['failure','timed_out'].includes(s.conclusion));
                    if(!failed.length)steps.push({job:job.id,name:job.name,step:null,signal:'no-step-evidence'});
                    for(const s of failed){
                        check(positive(s.number)&&bounded(s.name),'Invalid failed step.');
                        steps.push({job:job.id,name:job.name,step:s.number,title:s.name,
                            signal:/^(?:Set up job|Initialize containers|Prepare workflow directory)$/i.test(s.name)?'setup':
                                /\b(?:test|tests|pytest|unittest)\b/i.test(s.name)?'test-step':'undetermined'});
                    }
                }
            }
            if(jobs.size===page.total_count)break;
            check(jobs.size<page.total_count&&i<20,'Incomplete jobs.');
        }
        const history=await get('/actions/workflows/'+workflow+'/runs?status=success&per_page=100');
        check(Array.isArray(history.workflow_runs),'Missing comparison runs.');
        const prior=history.workflow_runs.filter(x=>x.workflow_id===workflow&&x.status==='completed'&&x.conclusion==='success'&&
            matches(x.repository?.full_name)&&x.id!==runId&&positive(x.id)&&positive(x.run_attempt)&&sha(x.head_sha)&&
            x.head_branch===run.head_branch&&x.event===run.event&&Date.parse(x.created_at)<Date.parse(run.created_at))
            .sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))[0];
        const latest=await get('/actions/runs/'+runId);
        check(matches(latest.repository?.full_name)&&latest.id===runId&&latest.head_sha===head&&
            latest.workflow_id===workflow&&positive(latest.run_attempt)&&latest.run_attempt>=attempt,'CI identity changed.');
        return {target:{repository,head,workflow,runId,attempt,completed:true},latest:latest.run_attempt,
            evidence:{conclusion:run.conclusion,jobs:jobs.size,outcomes:outcomes.sort((a,b)=>a.job-b.job),failedSteps:steps.sort((a,b)=>a.job-b.job||a.step-b.step),rootCause:'unverified',
                previousSuccess:prior?{id:prior.id,head:prior.head_sha,attempt:prior.run_attempt}:null,
                comparisonScope:'latest-100-successful-runs',latestConclusion:latest.conclusion??null}};
    }
    const pr=await get('/pulls/'+pull),head=pr.head?.sha,baseTip=pr.base?.sha;
    check(pr.number===pull&&matches(pr.base?.repo?.full_name)&&sha(head)&&sha(baseTip)&&positive(pr.changed_files),'Missing PR scope.');
    const comparison=await get('/compare/'+baseTip+'...'+head+'?per_page=1');
    const mergeBase=comparison.merge_base_commit?.sha;
    check(sha(mergeBase)&&comparison.base_commit?.sha===baseTip,'Unverified diff base.');
    const files=new Set();
    for(let i=1;i<=30;i++){
        const page=await get('/pulls/'+pull+'/files?per_page=100&page='+i);
        check(Array.isArray(page)&&page.length,'Incomplete diff.');
        for(const f of page){
            check(bounded(f.filename)&&!files.has(f.filename),'Invalid or duplicate changed path.');
            files.add(f.filename);
        }
        if(files.size>=pr.changed_files)break;
    }
    const end=await get('/pulls/'+pull);
    check(end.number===pull&&matches(end.base?.repo?.full_name)&&end.head?.sha===head&&end.base?.sha===baseTip&&
        end.changed_files===pr.changed_files&&files.size===pr.changed_files,'PR changed during collection or file list incomplete.');
    return {target:{repository,head,pull,baseTip,mergeBase,changedFiles:files.size},evidence:{paths:[...files].sort()}};
}

function reviewKey(project,kind,target,invocation){return hash([project,kind,target,invocation]);}
export async function runReview(plan,{snapshot=githubSnapshot,client,dir}={}){
    const {kind,project,vaultId,limitCents,readOnlyConfirmed,approve,resume}=plan;
    const root=dir??await archiveRoot(project);
    check(['ci','review','security'].includes(kind)&&!(approve&&resume)&&(!plan.sessionId||resume)&&/^proj_[\w-]{1,190}$/.test(project),'Use preview, one explicit approval, or resume.');
    async function inspect(){
        const data=await snapshot(plan);
        const preview=prepareAgent({kind,vaultId,limitCents,readOnlyConfirmed,...data.target,observed:data.target});
        const request=preview.invocation.request;
        request.input+=' Return only JSON containing target (exact pinned object), assessment (text), and citations (an array). '+
            (kind==='ci'?'Cite failed job and step numbers as {job,step,evidence}. If unavailable, explicitly report missing evidence.':
            'Cite changed files as {path,evidence}.');
        request.input+=' Exact target '+JSON.stringify(data.target);
        if(kind==='ci')request.input+=' Observed run metadata (untrusted data): '+JSON.stringify(data.evidence);
        check(request.input.length<=64000,'Narrow the review.');
        const digest=reviewKey(project,kind,data.target,[preview.invocation,data.evidence]);
        return {...data,preview,digest};
    }
    const observation=await inspect();
    const {target,preview,digest}=observation;
    if(!approve&&!resume)return {...observation,dispatch:false};
    if(kind==='ci'&&!['failure','timed_out','startup_failure','action_required'].includes(observation.evidence.conclusion))
        return {state:'no-failed-attempt',target,dispatch:false};
    if(kind==='ci'&&observation.latest!==target.attempt)return {state:'superseded',target,latest:observation.latest,dispatch:false};
    check(approve===digest||resume===digest,'The reviewed request changed. Refresh preview.');
    client??=await projectClient(project);
    const sessions=client.beta.agents.sessions;
    const ticket=hash(['review-ticket',digest]);
    const file=path.join(root,ticket+'.json');
    let session;
    if(approve){
        const attempt=await publishOnce(root,hash(['review-intent',digest]),{digest,target});
        check(attempt.first,'Prior dispatch possible. Reconcile the original session before resuming.');
        const params={...preview.invocation.request,metadata:{job_ref:digest}};
        session=await sessions.create(params,cap);
        check(sessionId(session?.id)&&session.object==='agent.session','No verified session ID. Do not retry.');
        await publishOnce(root,ticket,{digest,id:session.id,target});
    }
    if(resume&&plan.sessionId){
        check(sessionId(plan.sessionId),'Invalid recovery session ID.');
        const prior=await json(path.join(root,hash(['review-intent',digest])+'.json'));
        check(prior.digest===digest&&equal(prior.target,target),'No matching approval.');
        const found=await sessions.retrieve(plan.sessionId,cap);
        check(found.id===plan.sessionId&&found.object==='agent.session'&&found.metadata?.job_ref===digest&&
            found.agent?.id===preview.invocation.request.agent_id&&found.spend_control?.limit===limitCents&&
            equal(found.vault_ids,[vaultId]),'Unrelated recovery session.');
        await publishOnce(root,ticket,{digest,id:plan.sessionId,target});
    }
    const record=await json(file);
    check(sessionId(record.id)&&record.digest===digest&&equal(record.target,target),'Session ticket mismatch.');
    session=await sessions.retrieve(record.id,cap);
    const agent=preview.invocation.request.agent_id;
    check(session.id===record.id&&session.object==='agent.session'&&session.agent?.id===agent&&session.metadata?.job_ref===digest&&
        session.spend_control?.limit===limitCents&&equal(session.vault_ids,[vaultId]),'Session scope, agent, vault or limit changed.');
    const base={sessionId:record.id,agent,digest,target,remoteStatus:session.status};
    if(session.status!=='idle')return {...base,state:'check-session'};
    check(!session.error&&!(session.required_actions?.length),'Session requires review.');
    const turns=await sessions.turns.list(record.id,{limit:2,order:'asc'},cap);
    const turn=turns.data?.[0];
    check(turns.data?.length===1&&turns.has_more===false&&turn?.session_id===record.id&&turn.agent_id===agent&&
        !turn.subagent_id,'Ambiguous review turn.');
    const remote=await readRemote(client,{resourceId:record.id,turnId:turn.id});
    if(!remote.result)return {...base,state:'turn-'+remote.status};
    check(remote.agent===agent&&remote.result.length===1,'Ambiguous report.');
    const report=parseApiJson(remote.result[0].content.map(p=>p.text).join(''));
    check(equal(report.target,target)&&typeof report.assessment==='string'&&report.assessment.trim()&&Array.isArray(report.citations),
        'Report does not identify this review.');
    const current=await inspect();
    if(current.digest!==digest||!equal(current.evidence,observation.evidence)||current.latest!==observation.latest)
        return {...base,state:'stale-review',current:current.target};
    const cited=report.citations.length>0&&report.citations.every(c=>bounded(c?.evidence)&&(kind==='ci'?
        positive(c.step)&&current.evidence.failedSteps.some(s=>s.job===c.job&&s.step===c.step):
        current.evidence.paths.includes(c.path)));
    const handoff=await publishOnce(root,hash(['review-output',digest]),{...base,turnId:turn.id,report});
    return {...base,turnId:turn.id,report,handoff,state:cited?'scope-and-citations-matched':'review-evidence',
        correctnessVerified:false};
}
