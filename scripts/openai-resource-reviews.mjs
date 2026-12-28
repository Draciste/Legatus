// Join original SDK results, including the scope which existed only on the
// request path. A match describes the supplied snapshots, never current access.
import {validAnnotations} from './openai-stream-integrity.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {exactZonedTime,parseApiJson} from './openai-json.mjs';

const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const text=x=>typeof x==='string'&&x.trim().length>0&&x.isWellFormed();
const id=x=>text(x)&&/^[\w-]{1,256}$/.test(x);
const version=x=>text(x)&&/^[1-9]\d{0,15}$/.test(x);
const count=x=>Number.isSafeInteger(x)&&x>=0;
const digest=x=>text(x)&&/^[0-9a-f]{64}$/.test(x);
const dates=x=>count(x)&&x<=8640000000000;
const one=(v,why='Evidence, requested identity or page set does not match.')=>{if(!v)throw Error(why);};
const single=rows=>{one(rows.length===1,'Expected a unique matching row.');return rows[0];};
function at(x){
    const t=exactZonedTime(x);
    return t==null?NaN:Number(t/1000000n);
}
function frame(envelope,action,resource,project){
    const {receipt:r,data:d}=envelope??{};
    one(!envelope?.kind&&r?.action===action&&[200,201].includes(r.httpStatus)&&!r.outcomeUnconfirmed&&
        (!resource||r.requestedId===resource)&&(!project||r.projectId===project)&&obj(d)&&!d.error&&
        (!project||!Object.hasOwn(d,'project_id')||d.project_id===project));
    return d;
}
function pages(all,action,target,project,storeId){
    one(Array.isArray(all)&&all.length>0&&all.length<=1000);
    const out=[],seen=new Set();
    let after=null;
    for(const [i,page] of all.entries()){
        const data=frame(page,action,target,project),q=page.receipt.scope;
        one(q?.after===after&&q.before===null&&q.filter===null&&q.order===all[0].receipt.scope.order&&
            (!storeId||q.storeId===storeId)&&data.object==='list'&&Array.isArray(data.data)&&
            data.has_more===(i<all.length-1)&&(!data.has_more||data.data.length>0)&&
            data.first_id===(data.data[0]?.id??null)&&data.last_id===(data.data.at(-1)?.id??null));
        for(const v of data.data){
            one(id(v?.id)&&!seen.has(v.id)&&(!project||!v.project_id||v.project_id===project));
            seen.add(v.id);out.push(v);
        }
        after=data.last_id;
    }
    return out;
}
export function batchType(x){
    if(x==='vector_store.file_batch')return 'api';
    // SDK 7.82.1 declares a different literal from both its comment and the API.
    if(x==='vector_store.files_batch')return 'sdk-compatibility';
    return null;
}
export function containerLifetime(data,now=Date.now()){
    const last=data.last_active_at,minutes=data.expires_after?.minutes;
    const known=dates(last)&&last*1000<=now&&dates(data.created_at)&&data.created_at<=last&&
        data.expires_after?.anchor==='last_active_at'&&count(minutes)&&minutes>0&&dates(last+minutes*60);
    const end=known?(last+60*minutes)*1000:null;
    return {idleMinutes:known?minutes:null,estimatedExpiry:known?new Date(end).toISOString():null,
        state:data.status==='expired'?'expired':!known?'unknown':now>=end?'recheck-expiry':'retrieve-before-idle-limit',
        basis:known?'last_active_at + minutes':'insufficient-policy-or-time',remoteDeletion:'unverified'};
}
export function captureResourceScope(action,p,data,r){
    if(['sessions.items.list','vectorstores.batches.files','vectorstores.batches.retrieve','vectorstores.files.content',
        'vectorstores.search','memorystores.notes.retrieve','skills.versions.retrieve','skills.versions.content.retrieve'].includes(action)){
        r.scope={after:p.after??null,before:p.before??null,filter:p.filter??null,order:p.order??null,
            storeId:p.vector_store_id??p.store_id??null,skillId:p.skill_id??null};
    }
    if(['containers.create','containers.retrieve'].includes(action)&&data?.id)
        r.containerLifetime=containerLifetime(data);
    if(['skills.create','skills.update','skills.retrieve'].includes(action))
        r.skillSelection={defaultVersion:version(data?.default_version)?data.default_version:null,
            latestVersion:version(data?.latest_version)?data.latest_version:null,pinnedVersion:null};
    if(['skills.versions.retrieve','skills.versions.create'].includes(action))
        r.skillSelection={pinnedVersion:version(data?.version)?data.version:null,skillId:id(data?.skill_id)?data.skill_id:null};
    if(action==='environments.create'&&p.environment?.type==='openai_hosted'&&id(data?.id))
        r.prewarm={...r.prewarm,environmentId:data.id,clock:'local-first-dispatch-estimate',attached:'unverified'};
}
export function reviewPrewarm({first,recovery,latest,session,sessionId,projectId,proposedRequest},now=Date.now()){
    one(id(projectId)&&projectId.startsWith('proj_')&&id(first?.receipt?.idempotencyKey)&&digest(first.receipt.requestSha256));
    const r=first.receipt,origin=at(r.prewarm?.submittedAt);
    one(r.action==='environments.create'&&Number.isFinite(origin)&&origin<=now&&
        (!r.projectId||r.projectId===projectId),'Pin the first hosted creation time, project, key and request.');
    const age=now-origin,within=age<86400000;
    let selected=first;
    const prior=first.data?.id;
    const duplicate=!!recovery;
    if(duplicate){
        const rr=recovery?.receipt;
        const replay=at(rr?.prewarm?.submittedAt);
        one(rr?.action===r.action&&rr.idempotencyKey===r.idempotencyKey&&rr.requestSha256===r.requestSha256&&
            (!rr.projectId||rr.projectId===projectId)&&Number.isFinite(replay)&&replay>=origin&&replay<=now);
        if(recovery.data?.id&&((prior&&prior!==recovery.data.id)||replay-origin>=86400000))
            return {state:'possible-new-environment',automaticReplay:false,attachment:'unverified'};
        if(!prior&&recovery.data?.id)selected=recovery;
    }
    const matches=proposedRequest==null?null:createHash('sha256').update(JSON.stringify({action:r.action,params:proposedRequest})).digest('hex')===r.requestSha256;
    const result={automaticReplay:false,prewarmSeconds:300,unattachedDeadline:new Date(origin+300000).toISOString(),
        keyRetention:within?'within-24h':'elapsed',sameRequest:matches,attachment:'unverified',
        containerBilling:'unverified',setup:'unverified',isolation:'unverified'};
    if(!id(selected.data?.id))return {...result,state:!within?'new-key-may-create-another':
        recovery?.receipt?.httpStatus===409?'reconcile-conflict':matches===true?'check-first-attempt-before-same-key-recovery':'reconcile-first'};
    const created=frame(selected,r.action,null,projectId),env=created.id;
    one(created.object==='agent.environment'&&created.type==='openai_hosted'&&selected.receipt.prewarm.environmentId===env);
    const current=latest?frame(latest,'environments.retrieve',env,projectId):created;
    one(current.id===env&&current.object==='agent.environment'&&current.type==='openai_hosted'&&
        at((latest??selected).receipt.headerObservedAt)>=at(selected.receipt.headerObservedAt)&&
        at(selected.receipt.headerObservedAt)>=origin&&at((latest??selected).receipt.headerObservedAt)<=now);
    result.environmentId=env;result.setup=current.status;
    if(session){
        one(id(sessionId)&&['sessions.retrieve','sessions.create'].includes(session.receipt?.action));
        const s=frame(session,session.receipt.action,session.receipt.action==='sessions.retrieve'?sessionId:null,projectId);
        const attached=at(session.receipt.headerObservedAt);
        one(s.object==='agent.session'&&s.id===sessionId&&s.environment?.type==='openai_hosted'&&
            (s.environment.id??s.environment.environment_id)===env&&
            (s.environment.environment_id===undefined||s.environment.environment_id===env)&&
            attached>=origin&&attached<=now);
        return {...result,state:current.status==='failed'||current.status==='expired'?'check-environment':'attached',
            sessionId,attachment:'observed',observedAfterNominalDeadline:attached-origin>=300000,
            containerBilling:'standard-from-attachment',chargedAmount:'unverified'};
    }
    const state=current.status==='suspended'?'review-shared-checkpoint':
        ['failed','expired','connected','disconnected'].includes(current.status)?'reconcile-environment':
        age>=300000?'verify-possible-expiry':current.status==='ready'?'verify-installed-files-before-attachment':
        current.status==='pending'?'wait-for-readiness':'review-status';
    return {...result,state,containerBilling:'free-only-before-first-attachment',attachment:'not-demonstrated'};
}
function linked(session,type,storeId){
    one(session.object==='agent.session'&&Array.isArray(session.agent?.tools));
    const tool=single(session.agent.tools.filter(t=>t?.type===type));
    one((tool.store_id??tool.memory_store_id)===storeId&&
        (tool.memory_store_id==null||tool.memory_store_id===storeId),'Wrong or ambiguous store binding.');
}
export function reviewStores(plan){
    const {storeId,projectId,sessionId,turnId,items,callId,kind,source,sourceItems,session,expected}=plan;
    one(['memory','history'].includes(kind)&&[projectId,sessionId,turnId,storeId,callId].every(id)&&
        projectId.startsWith('proj_')&&obj(expected));
    const s=frame(session,'sessions.retrieve',sessionId,projectId);
    one(s.id===sessionId);linked(s,kind,storeId);
    const all=pages(items,'sessions.items.list',sessionId,projectId);
    const pair=all.filter(x=>x.call_id===callId);
    one(pair.length===2&&pair.every(x=>x.turn_id===turnId&&x.status==='completed'&&!x.error&&(!x.session_id||x.session_id===sessionId)));
    const call=single(pair.filter(x=>x.type==='function_call')),out=single(pair.filter(x=>x.type==='function_call_output'));
    one(call.name===(kind==='memory'?'notes.search':'history.search')&&Array.isArray(out.output)&&out.output.length===1&&text(out.output[0]?.text));
    const value=parseApiJson(out.output[0].text);
    const report={kind,sessionId,turnId,storeId,callId,searchResult:'matched',influenceOnFinalAnswer:'unverified'};
    if(kind==='memory'){
        one(id(expected.noteId)&&count(expected.revision)&&count(expected.line)&&expected.line>0);
        const note=frame(source,'memorystores.notes.retrieve',expected.noteId,projectId);
        one(note.id===expected.noteId&&note.revision===expected.revision&&text(note.path)&&
            source.receipt.scope?.storeId===storeId&&(note.store_id===undefined||note.store_id===storeId)&&
            typeof note.content==='string'&&Array.isArray(value.results)&&value.results.length===value.returned_files);
        const row=single(value.results.filter(r=>r.path===note.path));
        one(Array.isArray(row.matches)&&row.match_count>=row.matches.length);
        const line=single(row.matches.filter(l=>Array.isArray(l)&&l.length===2&&l[0]===expected.line));
        one(text(line[1])&&note.content.split(/\r\n?|\n/)[expected.line-1]===line[1]);
        return {...report,noteId:note.id,revisionCompared:note.revision,
            revisionAtRetrieval:'unverified',match:'path-line-text'};
    }
    const from=expected.sessionId;
    one(id(from)&&id(expected.itemId)&&from!==sessionId&&Array.isArray(value.hits));
    const previous=frame(source,'sessions.retrieve',from,projectId);
    one(previous.id===from);linked(previous,'history',storeId);
    const hit=single(value.hits.filter(h=>h.ref?.session_id===from&&h.ref.item_id===expected.itemId));
    const message=single(pages(sourceItems,'sessions.items.list',from,projectId).filter(x=>x.id===expected.itemId));
    one(text(hit.snippet)&&message.role==='user'&&message.type==='message'&&
        message.content?.some(part=>['text','input_text'].includes(part.type)&&typeof part.text==='string'&&part.text.includes(hit.snippet)));
    return {...report,sourceSessionId:from,sourceItemId:expected.itemId,match:'user-message-snippet'};
}

export function reviewIndex({projectId,storeId,batchId,fileIds,batch,inventory,control,excludedFileId}){
    one([projectId,storeId,batchId,excludedFileId].every(id)&&projectId.startsWith('proj_')&&
        Array.isArray(fileIds)&&fileIds.length&&fileIds.every(id)&&new Set(fileIds).size===fileIds.length&&!fileIds.includes(excludedFileId));
    const summary=frame(batch,'vectorstores.batches.retrieve',batchId,projectId),fc=summary.file_counts;
    one(summary.id===batchId&&batchType(summary.object)&&summary.vector_store_id===storeId&&
        batch.receipt.scope?.storeId===storeId&&summary.status==='completed'&&fc?.total===fileIds.length&&
        fc.completed===fc.total&&['failed','cancelled','in_progress'].every(k=>fc[k]===0));
    const files=pages(inventory,'vectorstores.batches.files',batchId,projectId,storeId);
    one(files.length===fileIds.length&&files.every(f=>f.object==='vector_store.file'&&fileIds.includes(f.id)&&
        f.vector_store_id===storeId&&f.status==='completed'&&f.last_error===null));
    const {fileId,marker,query,content,search,response,answerText}=control??{};
    one(fileIds.includes(fileId)&&[marker,query,answerText].every(text)&&answerText.includes(marker));
    const indexed=frame(content,'vectorstores.files.content',fileId,projectId);
    one(indexed.object==='vector_store.file_content.page'&&content.receipt.scope?.storeId===storeId&&indexed.has_more===false&&
        indexed.next_page===null&&indexed.data.some(v=>v.type==='text'&&v.text.includes(marker)));
    const results=frame(search,'vectorstores.search',storeId,projectId);
    one(results.object==='vector_store.search_results.page'&&equal(results.search_query,[query])&&
        results.has_more===false&&results.next_page===null&&results.data.every(h=>fileIds.includes(h.file_id)&&Number.isFinite(h.score)&&h.score>=0&&h.score<=1));
    const hit=single(results.data.filter(h=>h.file_id===fileId&&h.content.some(p=>p.type==='text'&&p.text.includes(marker))));
    one(['responses.create','responses.retrieve'].includes(response?.receipt?.action)&&id(control.responseId));
    const answer=frame(response,response.receipt.action,response.receipt.action==='responses.retrieve'?control.responseId:null,projectId);
    one(answer.id===control.responseId&&answer.object==='response'&&answer.status==='completed'&&Array.isArray(answer.output));
    const selected=answer.output.filter(x=>x.type==='message'&&x.role==='assistant'&&x.status==='completed')
        .flatMap(m=>m.content??[]).filter(p=>p.type==='output_text'&&p.text===answerText);
    const p=single(selected);
    const cites=p.annotations?.filter(a=>a.type==='file_citation');
    one(validAnnotations(p)&&cites?.length&&cites.every(a=>fileIds.includes(a.file_id))&&
        cites.some(a=>a.file_id===fileId&&a.filename===hit.filename));
    one(!answer.output.some(x=>x.type==='file_search_call'&&x.results?.some(h=>h.file_id===excludedFileId)));
    return {scope:'provided-snapshots',batchId,storeId,documents:files.length,controlFile:fileId,reportedCitation:'matched',
        evidence:'indexed-content-query-and-citation',excludedFileReturned:false,entireCorpusVerified:false,semanticTruth:'unverified'};
}
