// Remote reads are opt-in. The caller selects an API identity, never an arbitrary URL or local path.
import {createHash,randomUUID} from 'node:crypto';
import {readFile,mkdir,open,link,unlink,lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

import {reviewWebhook} from './openai-review.mjs';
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
export async function publishOnce(dir,key,value,observe=()=>{}) {
    check(valid(key,/^[a-f0-9]{64}$/),'Invalid recovery key.');
    await mkdir(dir,{recursive:true,mode:0o700});
    check((await lstat(dir)).isDirectory(),'Invalid handoff directory.');
    const file=path.join(dir,key+'.json'),tmp=path.join(dir,randomUUID()+'.tmp');
    const data=JSON.stringify(value);
    check(Buffer.byteLength(data)<4*1024*1024,'Use explicit export for large results.');
    const handle=await open(tmp,'wx',0o600);
    try {
        try{await handle.writeFile(data);observe('written');await handle.sync();observe('synced');}finally{await handle.close();}
        try {await link(tmp,file);observe('published');return {first:true,key};}
        catch(error){if(error.code!=='EEXIST')throw error;}
        const stat=await lstat(file);
        check(stat.isFile()&&stat.size<4*1024*1024,'Invalid existing handoff.');
        check(hash(parseApiJson(await readFile(file,'utf8')))===hash(value),'Existing receipt conflicts with this handoff.');
        return {first:false,key};
    } finally {await unlink(tmp);}
}

export function identityConfig(env=process.env) {
    const {LEGATUS_WIF_PROVIDER:identityProviderId,LEGATUS_WIF_ACCOUNT:serviceAccountId,
        LEGATUS_WIF_TOKEN_FILE:file,LEGATUS_WIF_TYPE:tokenType='id'}=env;
    if(![identityProviderId,serviceAccountId,file,env.LEGATUS_WIF_TYPE,env.LEGATUS_WIF_PROJECT].some(x=>x!=null))return undefined;
    check([identityProviderId,serviceAccountId].every(v=>valid(v,/^[a-zA-Z0-9_-]{3,190}$/))&&
        file&&path.isAbsolute(file)&&['id','jwt'].includes(tokenType),'Incomplete workload identity. No key fallback.');
    return {identityProviderId,serviceAccountId,provider:{tokenType,async getToken(){
        const st=await lstat(file);
        check(st.isFile()&&st.size>0&&st.size<=65536,'Invalid identity token file.');
        const jwt=(await readFile(file,'utf8')).trim();
        check(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)&&jwt.length<=65536,'Invalid identity token shape.');
        // Local expiry is only a preflight. OpenAI verifies issuer, mapping and signature.
        const {exp,nbf}=parseApiJson(Buffer.from(jwt.split('.')[1],'base64url').toString('utf8'));
        const now=Date.now()/1000;
        check(Number.isSafeInteger(exp)&&exp>now+5&&(nbf==null||Number.isSafeInteger(nbf)&&nbf<=now),
            'Workload identity expired or not active. No key fallback.');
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

async function bodyOf(promise){
    const res=await promise.asResponse();
    check(res.ok,'Remote read failed.');
    const parts=[];
    let size=0;
    for await(const bytes of res.body){
        size+=bytes.length;
        check(size<=4*1024*1024,'Remote read too large. Use explicit export.');
        parts.push(bytes);
    }
    return parseApiJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
}

export async function readRemote(client,{resourceId:id,turnId:turn,project},signal=AbortSignal.timeout(30000)){
    check(allowed(id)&&(!turn||turnId(turn)&&id.startsWith('sess_')),'Invalid API resource or turn.');
    const opts={signal,maxRetries:0,...(project?{headers:{'OpenAI-Project':project}}:{})};
    if(turn){
        const sessions=client.beta.agents.sessions;
        const args={session_id:id};
        const t=await bodyOf(sessions.turns.retrieve(turn,args,opts));
        check(t.id===turn&&t.session_id===id&&t.object==='agent.session.turn'&&!t.subagent_id&&
            ['queued','in_progress','waiting','completed','failed','cancelled'].includes(t.status),'Mismatched turn.');
        if(t.status!=='completed')return {id,turn,status:t.status};
        check(t.error==null,'Turn has error.');
        const items=[],seen=new Set();
        let cursor;
        for(let i=0;i<32;i++){
            const page=await bodyOf(sessions.turns.items.list(turn,{...args,limit:100,order:'asc',after:cursor},opts));
            check(Array.isArray(page.data)&&typeof page.has_more==='boolean','Invalid turn item page.');
            for(const item of page.data){
                check(valid(item.id,/^[a-zA-Z0-9_-]{1,190}$/)&&!seen.has(item.id)&&
                    (item.turn_id==null||item.turn_id===turn),'Duplicate or foreign item.');
                seen.add(item.id);
                if(item.type==='message'&&item.role==='assistant'&&item.phase!=='commentary'){
                    check(item.turn_id===turn&&item.status==='completed'&&Array.isArray(item.content)&&item.content.length&&
                        item.content.every(c=>c.type==='output_text'&&typeof c.text==='string'&&c.text.trim()),'Incomplete agent output.');
                    items.push(item);
                }
            }
            if(!page.has_more){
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
    const data=await bodyOf(api.retrieve(id,opts));
    check(data.id===id&&data.object===object&&states.split(' ').includes(data.status),'API identity or status mismatch.');
    const result={id,status:data.status};
    if(data.status==='completed'){
        check(!data.error,'Failed result.');
        if(object==='response'){
            check(Array.isArray(data.output)&&data.output.length&&!data.incomplete_details&&
                data.output.every(o=>o && valid(o.type,/^[\w-]+$/)&&(!o.status||o.status==='completed')&&
                    (o.type!=='message'||o.role==='assistant'&&Array.isArray(o.content)&&o.content.length>0&&
                     o.content.every(c=>c?.type==='output_text'&&typeof c.text==='string'||c?.type==='refusal'&&typeof c.refusal==='string'))),'Missing or incomplete response output.');
            result.result=data.output;
        }else{
            const c=data.request_counts;
            check(c&&[c.total,c.completed,c.failed].every(x=>Number.isSafeInteger(x)&&x>=0)&&
                c.total>0&&c.total===c.completed+c.failed&&(!c.completed||valid(data.output_file_id,/^file[-_][\w-]+$/))&&
                (!c.failed||valid(data.error_file_id,/^file[-_][\w-]+$/)),'Missing batch result references.');
            result.result={output:data.output_file_id??null,errors:data.error_file_id??null,counts:c};
        }
    }
    if(object==='agent.session')result.next='pin-turn-to-retrieve-output';
    return result;
}

export async function recover(plan,client,dir,{signal,expectedText}={}) {
    const {project,resourceId,turnId:turn}=plan;
    check(allowed(resourceId)&&projectId(project)&&(turn===undefined||turnId(turn)&&resourceId.startsWith('sess_')),'Pin API identity.');
    dir??=await archiveRoot(project);
    const remote=await readRemote(client??await projectClient(project),plan,signal);
    const summary={project,resourceId,turnId:turn,status:remote.status,remoteStatusVerified:true,next:remote.next};
    if(remote.result){
        const key=hash([project,resourceId,turn??null]);
        summary.handoff=await publishOnce(dir,key,{project,...remote});
        summary.handoff.digest=hash(remote.result);
        summary.handoff.kind=resourceId.startsWith('batch_')?'file-references':'output';
        summary.contentVerified=false;
        summary.handoff.relativePath=path.join('recoveries',hash(project),key+'.json');
        if(expectedText && resourceId.startsWith('resp_')){
            const answer=remote.result.filter(o=>o.type==='message'&&o.phase!=='commentary').flatMap(o=>o.content);
            summary.expectedOutput=answer.length>0&&answer.every(c=>c.type==='output_text')&&answer.map(c=>c.text).join('').trim()===expectedText;
        }
    }
    return summary;
}

export async function reconcile(input,client,dir) {
    const {project,turnId,delivery}=input;
    const event=await reviewWebhook({...delivery,seen:[]});
    const resourceId=event.expectedId;
    dir??=await archiveRoot(project);
    // A replay still reads authoritative state. Only a verified read can close the entry.
    const remote=await recover({project,resourceId,turnId},client,dir);
    const first=await publishOnce(dir,hash(['event',project,event.eventId]),{project,resourceId,eventId:event.eventId,type:event.type});
    const seen=await publishOnce(dir,hash(['delivery',project,event.delivery]),{project,resourceId,eventId:event.eventId});
    return {...remote,eventId:event.eventId,duplicate:!first.first||!seen.first,reported:event.type,source:'retrieve'};
}

export async function measureRecovery({resourceId,project,stored,disconnectedAt,signal,expectedText,now=()=>performance.now()},client,dir) {
    const start=now();
    if(!Number.isFinite(disconnectedAt)||disconnectedAt>start)throw Error('Use the monotonic disconnect time.');
    const measurement={resubmissions:0,resourceId,reads:0};
    if(!resourceId||stored!==true)return {...measurement,state:!resourceId?'unconfirmed':'not-retrievable',elapsedMs:now()-disconnectedAt};
    try {
        signal?.throwIfAborted();
        measurement.reads++;
        const result=await recover({resourceId,project},client,dir,{signal,expectedText});
        return {...measurement,state:result.handoff?(result.expectedOutput===false?'answer-mismatch':'recovered'):'not-complete',result,elapsedMs:now()-disconnectedAt};
    }catch{return {...measurement,state:'unconfirmed',elapsedMs:now()-disconnectedAt};}
}
