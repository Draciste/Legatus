// Read-only GitHub evidence and explicit, resumable agent handoff. No comments, edits or re-runs.
import path from 'node:path';
import {ciSources,sourceComparison,githubPermission,gradeLines} from './openai-review-evidence.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
import {prepareAgent} from './openai-review.mjs';
import {hash,archiveRoot,projectClient,publishOnce,readRemote,rootTurn,confirmPage,bodyOf} from './openai-recovery.mjs';
import {recordSessionBudget} from './openai-session-budget.mjs';
import {existing} from './openai-handoff.mjs';
import {parseApiJson,parseZonedTime} from './openai-json.mjs';
import {visibleText} from './openai-stream-integrity.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const positive=n=>Number.isSafeInteger(n)&&n>0;
const sha=s=>typeof s==='string'&&/^[0-9a-f]{40}$/.test(s);
const bounded=s=>typeof s==='string'&&s.length<=512&&visibleText(s);
const repoName=name=>typeof name==='string'&&/^[a-zA-Z0-9][\w-]{0,99}\/[\w-][\w.-]{0,99}$/.test(name);
const sourceName=r=>repoName(r.head_repository?.full_name)?r.head_repository.full_name.toLowerCase():null;
const sameSource=(a,b)=>sourceName(a)&&sourceName(a)===sourceName(b)&&
    (a.head_repository.id==null&&b.head_repository.id==null||
        positive(a.head_repository.id)&&a.head_repository.id===b.head_repository.id);
const sessionId=s=>typeof s==='string'&&/^sess_[\w-]{1,190}$/.test(s);
const patchesByEvidence=new WeakMap();
const legacyComparisons=new WeakMap();
const cap={signal:undefined,maxRetries:0,timeout:30000};

export async function githubSnapshot(target,transport=fetch,token=process.env.LEGATUS_GITHUB_READ_TOKEN){
    const {repository,runId,attempt,pull,kind}=target;
    const select=kind==='ci'&&runId===undefined&&attempt===undefined&&!target.approve&&!target.resume;
    check(repoName(repository)&&
        (kind==='ci'?select||positive(runId)&&positive(attempt):['review','security'].includes(kind)&&positive(pull)),
        'Pin repository and run/attempt or pull number.');
    const signal=AbortSignal.timeout(60000);
    async function raw(suffix,redirect='error'){
        const headers={Accept:'application/vnd.github+json','User-Agent':'Legatus-review'};
        if(token)headers.Authorization='Bearer '+token;
        return await transport('https://api.github.com/repos/'+repository+suffix,{redirect,headers,signal});
    }
    async function get(suffix){
        const response=await raw(suffix);
        if(response.status!==200||response.headers.has('content-range')){
            await response.body?.cancel().catch(()=>{});
            throw Object.assign(Error('GitHub evidence unavailable ('+response.status+').'),{httpStatus:response.status});
        }
        let n=0; const chunks=[];
        for await(const b of response.body){n+=b.length;check(n<=8*1024*1024,'GitHub evidence too large.');chunks.push(b);}
        return parseApiJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    }
    const matches=r=>typeof r==='string'&&r.toLowerCase()===repository.toLowerCase();
    if(select){
        const {workflow_runs:runs}=await get('/actions/runs?status=completed&per_page=100');
        check(Array.isArray(runs),'Missing GitHub runs.');
        return {state:'selection-required',dispatch:false,repository,scope:'latest-100-completed',
            attempts:runs.filter(r=>matches(r.repository?.full_name)&&positive(r.id)&&positive(r.run_attempt)&&
                sha(r.head_sha)&&r.status==='completed'&&['failure','timed_out','startup_failure','action_required'].includes(r.conclusion))
                .map(r=>({runId:r.id,attempt:r.run_attempt,head:r.head_sha,conclusion:r.conclusion}))};
    }
    if(kind==='ci'){
        const path='/actions/runs/'+runId+'/attempts/'+attempt;
        const run=await get(path);
        const head=run.head_sha,workflow=run.workflow_id;
        check(matches(run.repository?.full_name)&&run.id===runId&&run.run_attempt===attempt&&run.status==='completed'&&
            sha(head)&&positive(workflow)&&bounded(run.conclusion),'Wrong or incomplete CI attempt.');
        const steps=[],jobs=new Set(),outcomes=[];let total;
        for(let i=1;i<=20;i++){
            const page=await get(path+'/jobs?per_page=100&page='+i);
            if(i===1&&page.total_count===0&&Array.isArray(page.jobs)&&!page.jobs.length)break;
            total??=page.total_count;
            check(Array.isArray(page.jobs)&&positive(page.total_count)&&page.total_count===total&&page.jobs.length,'Incomplete job evidence.');
            for(const job of page.jobs){
                check(job.run_id===runId&&job.run_attempt===attempt&&job.head_sha===head&&positive(job.id)&&!jobs.has(job.id)&&
                    job.status==='completed'&&bounded(job.name),'Wrong job identity.');
                jobs.add(job.id);
                check(bounded(job.conclusion),'Missing job conclusion.');
                const numbers=new Set();
                for(const step of job.steps??[]){
                    check(positive(step.number)&&!numbers.has(step.number)&&
                        (step.status===undefined||step.status==='completed'),'Ambiguous or incomplete CI step.');
                    numbers.add(step.number);
                }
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
        const candidates=history.workflow_runs.filter(x=>x.workflow_id===workflow&&x.status==='completed'&&x.conclusion==='success'&&
            matches(x.repository?.full_name)&&x.id!==runId&&positive(x.id)&&positive(x.run_attempt)&&sha(x.head_sha)&&
            x.head_branch===run.head_branch&&x.event===run.event);
        const prior=candidates.filter(x=>sameSource(run,x)&&bounded(run.head_branch)&&bounded(run.event)&&
            parseZonedTime(x.created_at)<parseZonedTime(run.created_at))
            .sort((a,b)=>parseZonedTime(b.created_at)-parseZonedTime(a.created_at))[0];
        const latest=await get('/actions/runs/'+runId);
        check(matches(latest.repository?.full_name)&&latest.id===runId&&latest.head_sha===head&&
            latest.workflow_id===workflow&&positive(latest.run_attempt)&&latest.run_attempt>=attempt,'CI identity changed.');
        const revisions=new Map();
        for(const entry of history.workflow_runs){
            if(entry.id===runId)check(positive(entry.run_attempt)&&entry.run_attempt<=latest.run_attempt&&
                entry.head_sha===head&&entry.workflow_id===workflow,'Conflicting latest CI attempt. Refresh GitHub evidence.');
            const key=entry.id+':'+entry.run_attempt;
            const facts=[entry.head_sha,entry.head_branch,entry.workflow_id,sourceName(entry),
                entry.head_repository?.id,entry.status,entry.conclusion,entry.event,entry.created_at];
            check(!revisions.has(key)||equal(revisions.get(key),facts),'Conflicting CI history for one attempt.');
            revisions.set(key,facts);
        }
        if(latest.run_attempt===attempt){
            check(latest.status===run.status&&latest.conclusion===run.conclusion&&
                !history.workflow_runs.some(x=>x.id===runId&&x.run_attempt===attempt&&
                    (x.status!==run.status||x.conclusion!==run.conclusion)),'Conflicting status or conclusion for the same CI attempt.');
            check(latest.event===run.event&&latest.head_branch===run.head_branch&&
                (!sourceName(run)&&!sourceName(latest)||sameSource(run,latest)),'Conflicting CI source.');
        }
        const comparison=x=>x?{id:x.id,head:x.head_sha,attempt:x.run_attempt}:null;
        const evidence={conclusion:run.conclusion,...(!jobs.size?{missing:'no-jobs-reported'}:{}),jobs:jobs.size,outcomes:outcomes.sort((a,b)=>a.job-b.job),failedSteps:steps.sort((a,b)=>a.job-b.job||a.step-b.step),rootCause:'unverified',
                source:{repository:sourceName(run),id:run.head_repository?.id??null,branch:run.head_branch??null,event:run.event??null},
                previousSuccess:comparison(prior),comparisonScope:'latest-100-successful-runs',latestConclusion:latest.conclusion??null};
        // 0.1.35 could select another fork. Reconstruct only its local intent key.
        // This baseline must never enter a new preview or a request.
        const old=candidates.filter(x=>Date.parse(x.created_at)<Date.parse(run.created_at))
            .sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))[0];
        legacyComparisons.set(evidence,comparison(old));
        const sources=target.checkSources||run.path||run.logs_url||run.artifacts_url?
            await ciSources(run,latest,{get,raw,repository}):undefined;
        return {target:{repository,head,workflow,runId,attempt,completed:true},latest:latest.run_attempt,evidence,
            ...(sources?{sources,sourceDigest:hash(sources)}:{})};
    }
    const pr=await get('/pulls/'+pull),head=pr.head?.sha,baseTip=pr.base?.sha;
    check(pr.number===pull&&matches(pr.base?.repo?.full_name)&&sha(head)&&sha(baseTip)&&positive(pr.changed_files),'Missing PR scope.');
    const comparison=await get('/compare/'+baseTip+'...'+head+'?per_page=1');
    const mergeBase=comparison.merge_base_commit?.sha;
    check(sha(mergeBase)&&comparison.base_commit?.sha===baseTip,'Unverified diff base.');
    const files=new Set(),patches=[],fragments=new Map(),descriptors=[];
    for(let i=1;i<=30;i++){
        const page=await get('/pulls/'+pull+'/files?per_page=100&page='+i);
        check(Array.isArray(page)&&page.length,'Incomplete diff.');
        for(const f of page){
            check(bounded(f.filename)&&!files.has(f.filename),'Invalid or duplicate changed path.');
            files.add(f.filename);
            descriptors.push([f.filename,f.previous_filename??null,f.status??null,f.sha??null,f.additions??null,f.deletions??null]);
            if(typeof f.patch==='string'){
                patches.push([f.filename,hash(f.patch)]);
                if(target.checkSources){
                    const lines=indexPatch(f.patch);
                    if(!lines?.size)continue;
                    const rows=[...lines.values()];
                    if(f.additions!==undefined&&f.additions!==rows.filter(row=>row[0]==='+').length||
                        f.deletions!==undefined&&f.deletions!==rows.filter(row=>row[0]==='-').length)continue;
                }
                fragments.set(f.filename,f.patch);
            }
        }
        if(files.size>=pr.changed_files)break;
    }
    const end=await get('/pulls/'+pull);
    check(end.number===pull&&matches(end.base?.repo?.full_name)&&end.head?.sha===head&&end.base?.sha===baseTip&&
        end.changed_files===pr.changed_files&&files.size===pr.changed_files,'PR changed during collection or file list incomplete.');
    check(end.base?.ref===pr.base?.ref&&(pr.base.ref===undefined||bounded(pr.base.ref)),'PR target branch changed.');
    const publication=target.checkSources?{state:end.state,locked:end.locked,draft:end.draft,merged:end.merged,
        changedSet:hash(descriptors.sort(([a],[b])=>a<b?-1:1)),viewer:await githubPermission(get,repository)}:undefined;
    const evidence={paths:[...files].sort(),...(pr.base.ref===undefined?{}:{baseRef:pr.base.ref})};
    // Keep patch bytes out of the request, the public snapshot and the receipt.
    patchesByEvidence.set(evidence,fragments);
    return {target:{repository,head,pull,baseTip,mergeBase,changedFiles:files.size},evidence,
        ...(publication?{publication}:{}),
        ...(patches.length?{patchDigests:patches.sort(([a],[b])=>a<b?-1:1)}:{})};
}

// Parse complete unified hunks, including the opposite side. A quote in a
// truncated, overlapping or impossible hunk does not establish a location.
function indexPatch(patch){
    if(typeof patch!=='string')return;
    const rows=patch.split('\n'),lines=new Map();
    if(rows.at(-1)==='')rows.pop();
    let left,right,l,r,previous;
    for(const row of rows){
        const h=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:\s.*)?$/.exec(row);
        if(h){
            const a=Number(h[1]),b=Number(h[3]);
            if(l||r||a<left||b<right)return;
            left=a;right=b;l=Number(h[2]??1);r=Number(h[4]??1);
            if(!Number.isSafeInteger(a+l)||!Number.isSafeInteger(b+r)||!l&&!r||!a&&l||!b&&r)return;
            previous=false;
            continue;
        }
        if(row==='\\ No newline at end of file'&&previous){previous=false;continue;}
        if(![' ','-','+'].includes(row[0])||left===undefined)return;
        if(row[0]!=='+'){
            if(!l--)return;
            lines.set('left:'+left++,row);
        }
        if(row[0]!=='-'){
            if(!r--)return;
            lines.set('right:'+right++,row);
        }
        previous=true;
    }
    return !l&&!r?lines:undefined;
}

function indexedCitation(lines,c,changedOnly=false){
    if(c.line===undefined&&c.startLine===undefined&&c.endLine===undefined)return 'path-only';
    if(!positive(c.line)||c.startLine!==undefined||c.endLine!==undefined||
        !['left','right'].includes(c.side)||!bounded(c.evidence))return 'unverified';
    const row=lines?.get(c.side+':'+c.line);
    return row?.slice(1)===c.evidence&&(!changedOnly||row[0]!==' ')?'line-matched':'unverified';
}
export function checkCitation(patch,c){return indexedCitation(indexPatch(patch),c);}

export async function reviewCheck(plan,transport=fetch,token=process.env.LEGATUS_GITHUB_READ_TOKEN){
    const {kind,repository,runId,attempt,pull,baseline,report,reference}=plan;
    check((kind==='ci'?positive(runId)&&positive(attempt):['review','security'].includes(kind)&&positive(pull))&&
        !plan.approve&&!plan.resume,'Choose one attempt or pull. This check is read-only.');
    const current=await githubSnapshot({kind,repository,runId,attempt,pull,checkSources:true},transport,token);
    const {target,evidence,patchDigests=[],publication}=current;
    const checkedAt=new Date().toISOString();
    const snapshot={kind,target,evidence,...(kind==='ci'?{latest:current.latest,sources:current.sources}:
        {patchDigests,changedSet:publication.changedSet,repositoryId:publication.viewer.repositoryId??null})};
    const same=baseline!==undefined&&hash(snapshot)===hash(baseline);
    const base={snapshot,checkedAt,dispatch:false,published:false,correctnessVerified:false,
        state:baseline===undefined?'baseline':same?'same-scope':'changed'};
    if(kind==='ci'){
        const sources=sourceComparison(baseline?.sources,current.sources);
        return {...base,sources,rootCause:'unverified',currentAttempt:attempt===current.latest,
            evidenceReady:same&&evidence.jobs>0&&attempt===current.latest&&sources.state==='observations-match'};
    }
    const patched=patchesByEvidence.get(evidence);
    const index=new Map();
    const cite=(patch,c)=>{
        if(!index.has(c.path))index.set(c.path,indexPatch(patch));
        return indexedCitation(index.get(c.path),c,true);
    };
    const available=publication.state==='open'&&publication.merged===false&&publication.locked===false&&
        publication.viewer.state!=='inactive';
    const gates={reportMatches:false,changeSetMatches:same,openAndUnlocked:available,viewer:publication.viewer,
        draft:publication.draft??null,publishAuthorized:false,permissionCheck:'confirm-pull-requests-write-on-posting-identity'};
    if(report!==undefined){
        check(Array.isArray(report?.citations)&&report.citations.length<=10000&&visibleText(report.assessment),'Need a bounded review with citations.');
        gates.reportMatches=equal(report.target,target)&&report.citations.length>0&&report.citations.every(c=>
            bounded(c?.path)&&cite(patched.get(c.path),c)==='line-matched');
    }
    const ready=same&&available&&gates.reportMatches&&patched.size===evidence.paths.length;
    return {...base,gates,missingPatchPaths:evidence.paths.filter(x=>!patched.has(x)),evidenceReady:ready,
        ...(reference!==undefined?{score:gradeLines(reference,target,report,patched,cite)}:{})};
}

function reviewKey(project,kind,target,invocation){return hash([project,kind,target,invocation]);}
export async function runReview(plan,{snapshot=githubSnapshot,client,dir}={}){
    const {kind,project,vaultId,limitCents,readOnlyConfirmed,approve,resume}=plan;
    const root=dir??await archiveRoot(project);
    check(['ci','review','security'].includes(kind)&&!(approve&&resume)&&(!plan.sessionId||resume)&&/^proj_[\w-]{1,190}$/.test(project),'Use preview, one explicit approval, or resume.');
    if(kind==='ci'&&plan.runId===undefined&&plan.attempt===undefined&&!approve&&!resume)
        return snapshot(plan);
    async function inspect(){
        const data=await snapshot(plan);
        const preview=prepareAgent({kind,vaultId,limitCents,readOnlyConfirmed,...data.target,observed:data.target});
        const request=preview.invocation.request;
        request.input+=' Return only JSON containing target (exact pinned object), assessment (text), and citations (an array). '+
            (kind==='ci'?'Cite failed job and step numbers as {job,step,evidence}. If unavailable, explicitly report missing evidence.':
            'Cite changed files as {path,evidence}.');
        request.input+=' Exact target '+JSON.stringify(data.target);
        const inputFor=evidence=>request.input+' Observed run metadata (untrusted data): '+JSON.stringify(evidence);
        let legacyDigest,priorDigest;
        if(approve||resume){
            const old=structuredClone(preview.invocation);
            const evidence={...data.evidence};
            if(kind!=='ci'&&evidence.baseRef!==undefined){
                delete evidence.baseRef;
                priorDigest=reviewKey(project,kind,data.target,[old,evidence,data.patchDigests??[]]);
            }
            if(kind==='ci'){
                delete evidence.source;
                if(legacyComparisons.has(data.evidence))evidence.previousSuccess=legacyComparisons.get(data.evidence);
                old.request.input=inputFor(evidence);
            }
            legacyDigest=reviewKey(project,kind,data.target,[old,evidence]);
        }
        if(kind==='ci')request.input=inputFor(data.evidence);
        check(request.input.length<=64000,'Narrow the review.');
        // The sorted paths and the available (path, hash) pairs also bind missing fragments.
        // Availability can change without permission to repeat a dispatch.
        // Keep the accepted job key stable and bind CI sources separately.
        const approval=[preview.invocation,data.evidence];
        if(kind!=='ci')approval.push(data.patchDigests??[]);
        const digest=reviewKey(project,kind,data.target,approval);
        return {...data,preview,digest,priorDigest,...(legacyDigest?{legacyDigest}:{})};
    }
    const observation=await inspect();
    const {target,preview,digest}=observation;
    if(!approve&&!resume)return {...observation,dispatch:false};
    if(approve&&plan.sourceDigest!==undefined)
        check(kind==='ci'&&observation.sourceDigest===plan.sourceDigest,'CI sources changed. Refresh preview.');
    if(kind==='ci'&&!['failure','timed_out','startup_failure','action_required'].includes(observation.evidence.conclusion))
        return {state:'no-failed-attempt',target,dispatch:false};
    if(kind==='ci'&&observation.latest!==target.attempt)return {state:'superseded',target,latest:observation.latest,dispatch:false};
    // An earlier approval cannot attest to the new evidence. It can still
    // identify a possibly dispatched job, including one without a ticket.
    const legacyIntent=path.join(root,hash(['review-intent',observation.legacyDigest])+'.json');
    async function checkUpgrade(){
        if(observation.legacyDigest!==digest && await existing(legacyIntent)!==undefined||
            observation.priorDigest&&await existing(path.join(root,hash(['review-intent',observation.priorDigest])+'.json'))!==undefined)
            throw Error('Prior dispatch possible under the earlier approval. Reconcile the original session before any new submission.');
    }
    if(approve||resume===observation.legacyDigest||resume===observation.priorDigest)await checkUpgrade();
    check(approve===digest||resume===digest,'The reviewed request changed. Refresh preview.');
    client??=await projectClient(project);
    const sessions=client.beta.agents.sessions;
    const ticket=hash(['review-ticket',digest]);
    const file=path.join(root,ticket+'.json');
    const intent=hash(['review-intent',digest]);
    const receipt={digest,target};
    const sourceKey=hash(['review-sources',digest]);
    if(kind!=='ci'){
        if(observation.evidence.baseRef!==undefined)receipt.baseRef=observation.evidence.baseRef;
        receipt.patchDigests=observation.patchDigests??[];
        const supplied=new Set(receipt.patchDigests.map(([name])=>name));
        receipt.missingPatchPaths=observation.evidence.paths.filter(name=>!supplied.has(name));
    }
    const request=preview.invocation.request;
    const agent=request.agent_id;
    const matchesSession=(s,id)=>s.id===id&&s.object==='agent.session'&&s.agent?.id===agent&&
        (s.agent_id===undefined||s.agent_id===agent)&&
        s.metadata?.job_ref===digest&&s.spend_control?.limit===limitCents&&equal(s.vault_ids,[vaultId])&&
        equal(s.environment,request.environment);
    const alerts=new Map();
    const flags=['invalid','over-limit'];
    const alertKey=state=>hash(['review-consumption',digest,state]);
    // Issued under separate keys so a previous good ticket, later valid charge
    // or an otherwise usable report cannot overwrite a spending discrepancy.
    async function budgetOf(value,stage){
        const row={};
        recordSessionBudget(row,value,request.spend_control);
        const state=row.sessionBudget?.consumptionState;
        if(flags.includes(state)){
            const key=alertKey(state),marker={digest,consumptionState:state,limit:limitCents};
            await publishOnce(root,key,marker);
            alerts.set(state,{...marker,key,stage,...row.sessionBudget});
        }
        return row.sessionBudget;
    }
    const warnings=()=>alerts.size?{nextStep:'review',sessionBudgetReview:[...alerts.values()]}:{};
    let session;
    if(approve){
        const duplicate='Prior dispatch possible. Reconcile the original session before resuming.';
        check(await existing(path.join(root,intent+'.json'))===undefined,duplicate);
        const claim=async()=>{
            await checkUpgrade();
            const attempt=await publishOnce(root,intent,receipt);
            check(attempt.first,duplicate);
            if(observation.sources)await publishOnce(root,sourceKey,{target,sources:observation.sources});
        };
        const create=()=>bodyOf(sessions.create({...request,metadata:{job_ref:digest}},cap),true);
        // Claim atomically after credential exchange and before any possible POST.
        // Never roll back an intent when the request could have left this process.
        try {
            if(client.legatusDispatch)session=await client.legatusDispatch({before:async(url,method)=>{
                check(method==='POST'&&url.href==='https://api.openai.com/v1/agents/sessions','Unexpected review destination.');
                await claim();
            }},create);
            else {await claim();session=await create();}
        } catch(error) {
            if(error?.code==='legatus_partial_creation')await publishOnce(root,ticket,{...receipt,creationIssue:'partial'});
            if(error?.code==='legatus_project_conflict')await publishOnce(root,ticket,{...receipt,scopeConflict:true});
            throw error;
        }
        session??={};
        // A contradictory POST is evidence even when subsequent GETs look right.
        // Persist the conflict so a supplied session ID cannot bypass it on resume.
        const conflict=(session.agent!==undefined&&session.agent?.id!==agent)||
            (session.agent_id!==undefined&&session.agent_id!==agent)||
            (session.metadata!==undefined&&session.metadata?.job_ref!==digest)||
            (session.spend_control!==undefined&&session.spend_control?.limit!==limitCents)||
            (session.vault_ids!==undefined&&!equal(session.vault_ids,[vaultId]))||
            (session.environment!==undefined&&!equal(session.environment,request.environment));
        if(conflict){
            await publishOnce(root,ticket,{...receipt,...(sessionId(session.id)?{id:session.id}:{}),scopeConflict:true});
            throw Error('Session environment changed or approval conflicts with initial response. Do not retry.');
        }
        await budgetOf(session,'creation');
        if(session.status==='failed'||session.error!=null){
            await publishOnce(root,ticket,{...receipt,...(sessionId(session.id)?{id:session.id}:{}),creationIssue:'failed'});
            throw Error('Session creation reported a failed status or error. Reconcile before resuming.');
        }
        check(sessionId(session.id)&&session.object==='agent.session','No verified session ID. Do not retry.');
        await publishOnce(root,ticket,{...receipt,id:session.id});
    }
    const saved=await existing(file);
    check(!saved?.scopeConflict,'Initial session scope conflict. Reconcile before resuming.');
    check(!saved?.creationIssue,'Failed or partial initial session response. Reconcile before resuming.');
    let record=saved;
    if(resume&&plan.sessionId){
        check(sessionId(plan.sessionId),'Invalid recovery session ID.');
        const prior=await existing(path.join(root,intent+'.json'));
        check(equal(prior,receipt),'No matching approval.');
        record={...receipt,id:plan.sessionId};
        check(saved===undefined||equal(saved,record),'Unrelated recovery session.');
    }
    check(record!==undefined,'No session ticket. Reconcile any possible prior dispatch before resuming.');
    check(sessionId(record?.id)&&equal(record,{...receipt,id:record.id}),'Session ticket mismatch.');
    if(resume)for(const state of flags){
        const key=alertKey(state),savedAlert=await existing(path.join(root,key+'.json'));
        if(savedAlert!==undefined){
            check(equal(savedAlert,{digest,consumptionState:state,limit:limitCents}),'Review spending record mismatch.');
            alerts.set(state,{...savedAlert,key,stage:'previous'});
        }
    }
    async function confirmSession(stage){
        const session=await bodyOf(sessions.retrieve(record.id,cap));
        check(matchesSession(session,record.id),'Session scope, environment, agent, vault or limit changed.');
        await budgetOf(session,stage);
        return session;
    }
    session=await confirmSession('before');
    const base={sessionId:record.id,agent,...receipt,remoteStatus:session.status};
    if(session.status!=='idle')return {...base,...warnings(),state:'check-session'};
    check(!session.error&&!(session.required_actions?.length),'Session requires review.');
    async function onlyTurn(){
        const turns=await bodyOf(sessions.turns.list(record.id,{limit:2,order:'asc'},cap));
        confirmPage(turns,2);
        const turn=turns.data?.[0];
        check(turns.data?.length===1&&turns.has_more===false&&turn?.session_id===record.id&&turn.object==='agent.session.turn'&&turn.agent_id===agent&&
            rootTurn(turn),'Ambiguous review turn.');
        return turn;
    }
    const turn=await onlyTurn();
    const clock=new Map();
    function checkTimes(row){
        for(const key of ['created_at','started_at','completed_at']){
            if(row[key]==null)continue;
            check(!clock.has(key)||row[key]===clock.get(key),'Review turn timestamps changed.');
            clock.set(key,row[key]);
        }
        const ordered=['created_at','started_at','completed_at'].filter(k=>clock.has(k)).map(k=>clock.get(k));
        check(ordered.every((v,i)=>!i||v>=ordered[i-1]),'Review turn timestamp order changed.');
    }
    checkTimes(turn);
    const remote=await readRemote(client,{resourceId:record.id,turnId:turn.id,expectedInput:request.input},undefined,checkTimes);
    if(turn.status!==remote.status||turn.error!=null)
        return {...base,...warnings(),state:'check-session',turnConflict:true};
    if(!remote.result)return {...base,...warnings(),state:'turn-'+remote.status};
    check(remote.agent===agent&&remote.result.length===1,'Ambiguous report.');
    const report=parseApiJson(remote.result[0].content.map(p=>p.text).join(''));
    check(equal(report.target,target)&&visibleText(report.assessment)&&Array.isArray(report.citations),
        'Report does not identify this review.');
    check(report.citations.every(c=>visibleText(c?.evidence)&&(kind==='ci'||visibleText(c.path))),
        'Each citation needs visible evidence and a PR citation needs a visible path.');
    const current=await inspect();
    if(current.digest!==digest||!equal(current.patchDigests,observation.patchDigests)||!equal(current.evidence,observation.evidence)||current.latest!==observation.latest)
        return {...base,...warnings(),state:'stale-review',current:current.target};
    const pinned=kind==='ci'?await existing(path.join(root,sourceKey+'.json')):undefined;
    if(pinned!==undefined)check(equal(pinned.target,target),'Unrelated CI evidence.');
    const sources=kind==='ci'?sourceComparison(pinned?.sources,current.sources):undefined;
    if(sources?.state==='changed')return {...base,...warnings(),state:'stale-review',sources};
    const githubCheckedAt=new Date().toISOString();
    const again=await onlyTurn();
    check(again.id===turn.id&&again.status==='completed'&&!again.error,'Review turn changed.');
    checkTimes(again);
    const final=await confirmSession('after');
    const checks={githubCheckedAt,...(sources?{sources,rootCause:'unverified'}:{}),sessionCheckedAt:new Date().toISOString(),artifactRevision:target.head,
        turnId:turn.id,artifactVerified:false,correctnessVerified:false};
    if(final.status!=='idle'||final.error||final.required_actions?.length)
        return {...base,...checks,...warnings(),remoteStatus:final.status,state:'check-session'};
    const citationChecks=report.citations.map(c=>{
        if(!bounded(c?.evidence))return 'unverified';
        if(kind==='ci')return positive(c.step)&&current.evidence.failedSteps.some(s=>s.job===c.job&&s.step===c.step)?
            'step-only':'unverified';
        if(!current.evidence.paths.includes(c.path))return 'unverified';
        return checkCitation(patchesByEvidence.get(current.evidence)?.get(c.path),c);
    });
    const cited=citationChecks.length>0&&!citationChecks.includes('unverified');
    if(saved===undefined)await publishOnce(root,ticket,record);
    if(alerts.size)return {...base,...checks,...warnings(),state:'review-budget',report,citationChecks};
    const handoff=await publishOnce(root,hash(['review-output',digest]),{...base,turnId:turn.id,report});
    return {...base,...checks,report,handoff,citationChecks,verifiedScope:kind==='ci'?'job-step-only':'changed-path-only',state:cited?'scope-and-citations-matched':'review-evidence',
        correctnessVerified:false};
}
