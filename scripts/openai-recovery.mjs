// Remote reads are opt-in. The caller selects an API identity, never an arbitrary URL or local path.
import {observeHistory} from './openai-response-context.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,mkdir,open,link,unlink,lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

import {responseHandoffIssue,visibleText,matchesResponseText} from './openai-stream-integrity.mjs';
import {batchEvidenceIssue,batchCountIssue} from './openai-batch-recovery.mjs';
import {cacheEvidence,baselineId} from './openai-response-cache.mjs';
import {responseUsageIssue} from './openai-response-usage.mjs';
import {commitRecords,conflict,existing,trackStage} from './openai-handoff.mjs';
import {reviewWebhook} from './openai-review.mjs';
import {claimPins,checkClaims} from './openai-wif.mjs';
import {parseApiJson} from './openai-json.mjs';

export const hash=x=>createHash('sha256').update(JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v)).digest('hex');
const valid=(s,re)=>typeof s==='string'&&re.test(s);
const allowed=(s)=>valid(s,/^(resp|batch|sess)_[A-Za-z0-9_-]{1,190}$/);
const turnId=s=>valid(s,/^turn_[A-Za-z0-9_-]{1,190}$/);
const projectId=s=>valid(s,/^proj_[A-Za-z0-9_-]{1,190}$/);
const check=(condition,text)=>{if(!condition)throw Error(text);};

export async function archiveRoot(project) {
    const {stateBase}=await import('./update/core.mjs');
    check(projectId(project),'Pin a project ID.');
    return path.join(stateBase(),'recoveries',hash(project));
}

// Complete a local handoff once. Concurrent readers can return the same artifact.
// The hard link is atomic, cannot replace another publisher and exposes no partial bytes.
export async function publishOnce(dir,key,value,observe=()=>{},limit=4*1024*1024) {
    check(valid(key,/^[a-f0-9]{64}$/),'Invalid recovery key.');
    await mkdir(dir,{recursive:true,mode:0o700});
    check((await lstat(dir)).isDirectory(),'Invalid handoff directory.');
    const file=path.join(dir,key+'.json'),tmp=path.join(dir,randomUUID()+'.tmp');
    const data=JSON.stringify(value);
    check(Buffer.byteLength(data)<limit,'Use explicit export for large results.');
    const handle=await open(tmp,'wx',0o600);
    let release;
    try {
        try{
            release=await trackStage(tmp,handle);
            await handle.writeFile(data);observe('written');await handle.sync();observe('synced');
        }finally{await handle.close();}
        try {await link(tmp,file);observe('published');return {first:true,key};}
        catch(error){if(error.code!=='EEXIST')throw error;}
        if(hash(await existing(file,limit))!==hash(value))throw conflict();
        return {first:false,key};
    } finally {
        try{await unlink(tmp);}finally{release?.();}
    }
}

export function identityConfig(env=process.env) {
    const {LEGATUS_WIF_PROVIDER:identityProviderId,LEGATUS_WIF_ACCOUNT:serviceAccountId,
        LEGATUS_WIF_TOKEN_FILE:file,LEGATUS_WIF_TYPE:tokenType='id'}=env;
    const pins=claimPins(env);
    if(![identityProviderId,serviceAccountId,file,env.LEGATUS_WIF_TYPE,env.LEGATUS_WIF_PROJECT,pins].some(x=>x!=null))return undefined;
    check([identityProviderId,serviceAccountId].every(v=>valid(v,/^[a-zA-Z0-9_-]{3,190}$/))&&
        file&&path.isAbsolute(file)&&['id','jwt'].includes(tokenType),'Incomplete workload identity. No key fallback.');
    return {identityProviderId,serviceAccountId,provider:{tokenType,async getToken(){
        const st=await lstat(file);
        check(st.isFile()&&st.size>0&&st.size<=65536,'Invalid identity token file.');
        const jwt=(await readFile(file,'utf8')).trim();
        check(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)&&jwt.length<=65536,'Invalid identity token shape.');
        const bytes=Buffer.from(jwt.split('.')[1],'base64url');
        check(bytes.toString('base64url')===jwt.split('.')[1],'Invalid identity payload.');
        checkClaims(parseApiJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),pins);
        return jwt;
    }}};
}

export async function projectClient(project,env=process.env,transport=fetch) {
    await archiveRoot(project);
    const identity=identityConfig(env);
    if(identity)check(project===env.LEGATUS_WIF_PROJECT,'Wrong workload project.');
    const key=identity?null:env.OPENAI_API_KEY;
    check(identity||valid(key,/^sk-[A-Za-z0-9_-]{16,}$/),'A project API key or workload identity is required.');
    const {buildClient}=await import('./openai-agents.mjs');
    return buildClient(key,fileURLToPath(new URL('./agents-sdk/',import.meta.url)),transport,null,identity,project);
}

export function confirmPage(page,limit=100){
    check(Array.isArray(page?.data)&&page.data.length<=limit&&typeof page.has_more==='boolean'&&
        (!Object.hasOwn(page,'object')||page.object==='list')&&page.error==null&&
        (page.errors==null||Array.isArray(page.errors)&&!page.errors.length)&&
        (!page.has_more||page.data.length!==0),'Invalid turn item page.');
    for(const [name,item] of [['first_id',page.data[0]],['last_id',page.data.at(-1)]]){
        if(Object.hasOwn(page,name))check(page[name]===(item?.id??null),'Unverified turn page cursor.');
    }
}

export function rootTurn(turn){
    if (turn?.subagent_id!==null) return false;
    const times=[turn.created_at,turn.started_at,turn.completed_at].filter(v=>v!=null);
    return times.every((v,i)=>Number.isSafeInteger(v)&&v>=0&&(!i||v>=times[i-1]));
}

// CursorPage replaces a missing has_more with false. Read the actual bytes
// before deriving any completeness, identity or uniqueness claim.
export async function bodyOf(promise,creation=false,scope){
    const res=await promise.asResponse();
    if(!(creation?[200,201,202].includes(res.status):res.status===200)||res.headers.has('content-range')){
        await res.body?.cancel().catch(()=>{});
        if(creation)throw Object.assign(Error('Partial session creation response. Reconcile before resuming.'),{code:'legatus_partial_creation'});
        throw Error('Remote read failed or partial.');
    }
    if(scope){
        const p=res.headers.get('openai-project'),o=res.headers.get('openai-organization');
        if((p!=null&&scope.project&&p!==scope.project)||scope.organization&&(o!==scope.organization||p!==scope.project)){
            await res.body?.cancel().catch(()=>{});
            throw Error('Missing or conflicting read scope.');
        }
    }
    const parts=[];
    let size=0;
    for await(const bytes of res.body){
        size+=bytes.length;
        check(size<=4*1024*1024,'Remote read too large. Use explicit export.');
        parts.push(bytes);
    }
    const result=parseApiJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
    if(scope)check((!scope.project||result?.project_id===undefined||result.project_id===scope.project)&&
        (!scope.organization||result?.organization_id===undefined||result.organization_id===scope.organization),
        'Conflicting resource scope.');
    return result;
}

const agentId=id=>valid(id,/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,189}$/);
const itemId=id=>valid(id,/^[a-zA-Z0-9_-]{1,190}$/);
function finalMessage(item,turn,requirePhase=false){
    return itemId(item?.id)&&item.turn_id===turn&&item.type==='message'&&item.role==='assistant'&&
        item.status==='completed'&&item.error==null&&(item.phase==='final_answer'||!requirePhase&&item.phase===null)&&
        Array.isArray(item.content)&&item.content.length>0&&item.content.every(c=>c?.type==='output_text'&&visibleText(c.text));
}

const file=id=>valid(id,/^file[-_][\w-]+$/);
function partialBatch(data){
    const files=[data.input_file_id,data.output_file_id,data.error_file_id];
    const validCounts=!batchCountIssue(data,true);
    const counts=validCounts?data.request_counts:null;
    const validFiles=file(files[0])&&files.slice(1).every(v=>v==null||file(v))&&
        new Set(files.filter(v=>v!=null)).size===files.filter(v=>v!=null).length;
    const terminal=['expired','failed','cancelled'].includes(data.status);
    const reasons=[!validCounts && 'invalid-or-missing-counts',!validFiles && 'invalid-file-identities',
        batchEvidenceIssue(data),terminal&&counts?.completed>0&&!file(files[1])&&'missing-output-file',
        terminal&&counts?.failed>0&&!file(files[2])&&'missing-error-file'].filter(Boolean);
    return {
        counts:counts&&{total:counts.total,completed:counts.completed,failed:counts.failed},
        unresolved:counts?counts.total-counts.completed-counts.failed:null,
        // A missing result alone never establishes that a request did not start.
        notStarted:null,
        files:validFiles?{input:files[0],output:files[1]??null,errors:files[2]??null}:null,
        reviewRequired:reasons.length>0,reviewReasons:reasons,
        next:reasons.length?'Reconcile missing or invalid evidence using the original Batch ID. Do not retry by counts.':
            terminal?'Compare available files with the input IDs. Retry only proven unexecuted rows.':'Monitor the original Batch ID.'
    };
}

function batchIssue(data){
    const reason=batchEvidenceIssue(data)||batchCountIssue(data,true);
    if(reason)return reason;
    const c=data.request_counts;
    if(!c.total || !file(data.input_file_id) ||
        (c.completed||data.output_file_id!=null)&&!file(data.output_file_id) ||
        (c.failed||data.error_file_id!=null)&&!file(data.error_file_id))return 'missing-or-invalid-file-references';
}

export async function readRemote(client,{resourceId:id,turnId:turn,project,organization,expectedModel,expectedParent,expectedConversation,expectedInput,expectedCacheBaseline},signal=AbortSignal.timeout(30000),observeTurn){
    check(allowed(id)&&(turn===undefined||turnId(turn)&&id.startsWith('sess_')),'Invalid API resource or turn.');
    const request={previous_response_id:expectedParent,conversation:expectedConversation};
    check((expectedParent===undefined && expectedConversation===undefined || id.startsWith('resp_')) &&
        !observeHistory({},request),'Invalid expected response parent or conversation.');
    check(expectedCacheBaseline===undefined||id.startsWith('resp_')&&baselineId(expectedCacheBaseline)&&expectedCacheBaseline!==id,
        'Pin a distinct baseline Response ID for cache comparison.');
    check(expectedInput===undefined||turn&&visibleText(expectedInput),'Pin the review input and turn.');
    const opts={signal,maxRetries:0,...(project?{headers:{'OpenAI-Project':project}}:{})};
    if(turn){
        const sessions=client.beta.agents.sessions;
        const args={session_id:id};
        const t=await bodyOf(sessions.turns.retrieve(turn,args,opts),false,{project,organization});
        check(t.id===turn&&t.session_id===id&&t.object==='agent.session.turn'&&rootTurn(t)&&agentId(t.agent_id)&&
            ['queued','in_progress','waiting','completed','failed','cancelled'].includes(t.status),'Mismatched turn.');
        observeTurn?.(t);
        if(t.status!=='completed')return {id,turn,status:t.status};
        check(t.error==null,'Turn has error.');
        const items=[],seen=new Set();
        let cursor,inputMatched=false;
        for(let i=0;i<32;i++){
            const page=await bodyOf(sessions.turns.items.list(turn,{...args,limit:100,order:'asc',after:cursor},opts),false,{project,organization});
            confirmPage(page);
            for(const item of page.data){
                const legacyUser=item?.type==='message'&&item.role==='user'&&item.id===null;
                check((legacyUser||itemId(item?.id)&&!seen.has(item.id))&&
                    (item.turn_id==null||item.turn_id===turn),'Duplicate or foreign item.');
                seen.add(item.id);
                // These are optional extension fields. An explicit conflicting
                // origin cannot support attribution to this root turn.
                if(item.type==='message')check((item.session_id===undefined||item.session_id===id)&&
                    (item.agent_id===undefined||item.agent_id===t.agent_id)&&item.subagent_id==null,
                    'An agent message carries a foreign session, agent or subagent.');
                if(expectedInput!==undefined&&(item.type==='message'||Object.hasOwn(item,'role'))){
                    check(item.type==='message','Review turn input mismatch.');
                    if(item.role==='user'){
                        check(!inputMatched&&item.turn_id===turn&&item.status==='completed'&&item.phase===null&&item.error==null&&
                            Array.isArray(item.content)&&item.content.every(c=>c?.type==='input_text'&&typeof c.text==='string')&&
                            item.content.map(c=>c.text).join('')===expectedInput,'Review turn input mismatch.');
                        inputMatched=true;
                    }else check(item.role==='assistant'&&inputMatched,'Review turn input mismatch.');
                }
                if(item.type==='message'&&item.role==='assistant'&&item.phase!=='commentary'){
                    check(finalMessage(item,turn,expectedInput!==undefined),'Incomplete agent output.');
                    items.push(item);
                }
            }
            if(!page.has_more){
                check(expectedInput===undefined||inputMatched,'Review turn input mismatch.');
                check(items.length>0,'Missing final answer.');
                return {id,turn,agent:t.agent_id,status:'completed',result:items};
            }
            cursor=page.data.at(-1)?.id;
            check(cursor&&page.last_id===cursor,'Unverified turn page cursor.');
        }
        throw Error('Turn pagination incomplete.');
    }
    const [api,object,states]=id.startsWith('resp_')?[client.responses,'response','queued in_progress completed cancelled failed incomplete']:
        id.startsWith('batch_')?[client.batches,'batch','validating in_progress finalizing completed failed expired cancelling cancelled']:
        [client.beta.agents.sessions,'agent.session','idle in_progress failed requires_action budget_reached'];
    const data=await bodyOf(api.retrieve(id,opts),false,{project,organization});
    check(data.id===id&&data.object===object&&states.split(' ').includes(data.status),'API identity or status mismatch.');
    if(object==='response'){
        const observed={};
        const issue=observeHistory(observed,request,data);
        check(!issue && (expectedParent===undefined||expectedParent===null||data.previous_response_id!==undefined) &&
            (expectedConversation==null||data.conversation!==undefined),
            expectedConversation!==undefined?'Response conversation mismatch.':'Response parent mismatch.');
    }
    const result={id,status:data.status};
    if(data.status==='completed'){
        check(!data.error,'Failed result.');
        if(object==='response'){
            checkedOutput(data);
            const comparison=cacheEvidence(data,expectedCacheBaseline,'pinned-recovery');
            if(comparison)result.promptCache=comparison;
            const reason=responseUsageIssue(data.usage);
            result.responseUsageVerification=reason?{state:'unverified',reason}:
                {state:data.usage==null?'not-reported':'verified'};
            if(expectedModel!==undefined)check(data.model===expectedModel,'Response model mismatch.');
            result.result=data.output;
        }else{
            const issue=batchIssue(data);
            if(issue)throw Error('Unverified batch result: '+issue);
            result.result={input:data.input_file_id,output:data.output_file_id??null,errors:data.error_file_id??null,counts:data.request_counts};
        }
    }
    if(object==='batch'&&!result.result)result.batchProgress=partialBatch(data);
    if(object==='agent.session')result.next='pin-turn-to-retrieve-output';
    return result;
}

function checkedOutput(data){
    const reason=responseHandoffIssue(data)||(data.usage!=null && responseUsageIssue(data.usage,{partial:true}));
    if(reason)throw Object.assign(Error('Unverified response output: '+reason),{code:'UNVERIFIED_RESPONSE',digest:hash(data.output??null)});
}

// Only evidence present in the immutable legacy receipt can justify a correction.
function invalidPrior(prior,plan,remote){
    const {project,resourceId,turnId:turn}=plan;
    check(prior?.project===project&&prior.id===resourceId&&prior.turn===turn&&prior.status==='completed'&&
        prior.supersedes===undefined,'No matching handoff to correct.');
    const result=prior.result;
    if(resourceId.startsWith('batch_')){
        check(result&&typeof result==='object'&&!Array.isArray(result)&&Object.hasOwn(result,'output')&&
            Object.hasOwn(result,'errors')&&Object.hasOwn(result,'counts'),'No matching batch to correct.');
        return batchIssue({status:prior.status,input_file_id:result.input,request_counts:result.counts,output_file_id:result.output,error_file_id:result.errors});
    }
    check(Array.isArray(result),'No matching output to correct.');
    if(turn){
        check((!agentId(prior.agent)||prior.agent===remote.agent)&&result.every(item=>item?.turn_id===turn),
            'No matching agent turn to correct.');
        return !agentId(prior.agent)||!result.length||new Set(result.map(item=>item.id)).size!==result.length||
            result.some(item=>!finalMessage(item,turn));
    }
    return responseHandoffIssue({status:prior.status,output:result});
}

async function commitRemote(plan,remote,dir,{expectedText,bindings=[],observe}={}){
    const {project,resourceId,turnId:turn,acknowledge,supersedeDigest}=plan;
    const summary={project,resourceId,turnId:turn,status:remote.status,remoteStatusVerified:true,next:remote.next};
    if(remote.batchProgress)summary.batchProgress=remote.batchProgress;
    const records=[...bindings];
    let ackKey;
    if(remote.result){
        let key=hash([project,resourceId,turn??null]);
        // Delivery identity is the output, not whether a later GET fills in optional accounting.
        const {responseUsageVerification,promptCache,...delivery}=remote;
        const value={project,...delivery};
        const digest=hash(remote.result);
        const replacement=hash(['supersession',key]);
        const prior=await existing(path.join(dir,key+'.json'));
        const revised=await existing(path.join(dir,replacement+'.json'));
        if(supersedeDigest!==undefined||revised!==undefined){
            // A correction must name the exact previous invalid output. Never
            // replace a valid value, a foreign receipt or the original bytes.
            const invalid=invalidPrior(prior,plan,remote);
            const previous=hash(prior.result);
            check((supersedeDigest===undefined||supersedeDigest===previous)&&
                (!revised||revised.supersedes===previous),'Invalid prior output digest.');
            check(invalid,'Cannot supersede a valid handoff.');
            key=replacement;
            value.supersedes=previous;
            summary.supersedes=previous;
        }
        records.push({key,value});
        if(promptCache){
            summary.promptCache=promptCache;
            summary.cacheObservationKey=hash(['cache-observation',key,digest,promptCache]);
            records.push({key:summary.cacheObservationKey,value:{project,resourceId,digest,promptCache}});
            if(promptCache.comparison.state==='review')summary.next='review-cache-evidence';
        }
        if(responseUsageVerification){
            summary.responseUsageVerification=responseUsageVerification;
            if(responseUsageVerification.state==='unverified'){
                summary.usageReviewKey=hash(['usage-review',key,digest,responseUsageVerification]);
                records.push({key:summary.usageReviewKey,value:{project,resourceId,digest,responseUsageVerification}});
            }
        }
        ackKey=hash(['ack',key,digest]);
        const ack={project,resourceId,turnId:turn??null,digest};
        if(acknowledge!==undefined){
            check(acknowledge===digest&&prior&&hash(revised??prior)===hash(value),'Acknowledge an existing, matching output digest.');
            records.push({key:ackKey,value:ack});
        }
        summary.handoff={key,digest,kind:resourceId.startsWith('batch_')?'file-references':'output',
            relativePath:path.join('recoveries',hash(project),key+'.json')};
        summary.contentVerified=false;
        if(expectedText && resourceId.startsWith('resp_'))summary.expectedOutput=matchesResponseText(remote.result,expectedText);
    }else check(acknowledge===undefined&&supersedeDigest===undefined,'No completed result to acknowledge or correct.');
    let first;
    try{first=records.length?await commitRecords(dir,records,{hash,publishOnce,observe}):new Set();}
    catch(error){
        if(error.code==='HANDOFF_CONFLICT'&&summary.handoff){
            const saved=await existing(path.join(dir,summary.handoff.key+'.json'));
            if(saved?.project===project&&saved.id===resourceId&&saved.turn===turn&&saved.result!=null&&
                (hash(saved.result)!==summary.handoff.digest||saved.agent!==remote.agent))
                error.message+=' Prior output digest '+hash(saved.result)+'.';
        }
        throw error;
    }
    if(summary.handoff){
        summary.handoff.first=first.has(summary.handoff.key);
        const ack=await existing(path.join(dir,ackKey+'.json'));
        summary.handoff.acknowledged=ack!==undefined&&hash(ack)===hash({project,resourceId,turnId:turn??null,digest:summary.handoff.digest});
    }
    return {summary,first};
}

async function readForHandoff(client,plan,dir,signal){
    try{return await readRemote(client??await projectClient(plan.project),plan,signal);}
    catch(error){
        if(error.code==='UNVERIFIED_RESPONSE'){
            // Isolate only the reason and fingerprints. Never retain rejected content.
            const notice={project:plan.project,resourceId:plan.resourceId,issue:error.message,digest:error.digest};
            await publishOnce(path.join(dir,'.rejected'),hash(notice),notice);
        }
        throw error;
    }
}

export async function recover(plan,client,dir,{signal,expectedText,observe,conflictingWitness=false}={}) {
    const {project,resourceId,turnId:turn}=plan;
    check(allowed(resourceId)&&projectId(project)&&(turn===undefined||turnId(turn)&&resourceId.startsWith('sess_')),'Pin API identity.');
    dir??=await archiveRoot(project);
    const remote=await readForHandoff(client,plan,dir,signal);
    check(!conflictingWitness,'Conflicting stream and recovery identities.');
    return (await commitRemote(plan,remote,dir,{expectedText,observe})).summary;
}

export async function reconcile(input,client,dir,{observe}={}) {
    const {project,turnId:turn,delivery}=input;
    const event=await reviewWebhook({...delivery,seen:[]});
    const resourceId=event.expectedId;
    check(allowed(resourceId)&&projectId(project)&&(turn===undefined||turnId(turn)&&resourceId.startsWith('sess_')),'Pin API identity.');
    dir??=await archiveRoot(project);
    const review=input.target!==undefined?await import('./openai-scope-review.mjs'):null;
    const target=review?.endpointReview(input,event);
    const plan={project,resourceId,turnId:turn,organization:target?.organization};
    const agentState=target&&turn?await readForHandoff(client,{...plan,turnId:undefined},dir):null;
    const remote=await readForHandoff(client,plan,dir);
    const bindings=[
        {key:hash(['event',project,event.eventId]),value:{project,resourceId,eventId:event.eventId,type:event.type}},
        {key:hash(['delivery',project,event.delivery]),value:{project,resourceId,eventId:event.eventId}}
    ];
    if(target)bindings.push({key:hash(['signed-event',project,event.eventId,target.scope,target.id]),
        value:{project,resourceId,eventId:event.eventId,payloadSha256:createHash('sha256').update(delivery.payload).digest('hex')}});
    const {summary,first}=await commitRemote(plan,remote,dir,{bindings,observe});
    if(target)summary.endpoint=review.endpointResult(target,agentState?.status??remote.status);
    const eventSeen=!first.has(bindings[0].key),deliverySeen=!first.has(bindings[1].key);
    const resultDelivery=!summary.handoff?'not-ready':summary.handoff.first?'first-handoff':'existing-handoff';
    return {...summary,eventId:event.eventId,duplicate:eventSeen||deliverySeen,eventSeen,deliverySeen,
        resultDelivery,eventShape:event.eventShape,reported:event.type,source:'retrieve'};
}

export async function measureRecovery({resourceId,project,stored,disconnectedAt,signal,expectedText,expectedModel,
    expectedParent,conflictingWitness,now=()=>performance.now()},client,dir) {
    const start=now();
    if(!Number.isFinite(disconnectedAt)||disconnectedAt>start)throw Error('Use the monotonic disconnect time.');
    const measurement={resubmissions:0,resourceId,reads:0};
    if(!resourceId||stored!==true)return {...measurement,state:!resourceId?'unconfirmed':'not-retrievable',elapsedMs:now()-disconnectedAt};
    try {
        signal?.throwIfAborted();
        measurement.reads++;
        const result=await recover({resourceId,project,expectedModel,expectedParent},client,dir,{signal,expectedText,conflictingWitness});
        return {...measurement,state:result.handoff?(result.expectedOutput===false?'answer-mismatch':'recovered'):'not-complete',result,elapsedMs:now()-disconnectedAt};
    }catch{return {...measurement,state:'unconfirmed',elapsedMs:now()-disconnectedAt};}
}
