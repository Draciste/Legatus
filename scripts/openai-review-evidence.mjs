// Read-only evidence. Never forward a token to a redirect, retain signed
// URLs, run workflow code or infer permission to post from a successful read.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {hash} from './openai-recovery.mjs';
import {parseZonedTime} from './openai-json.mjs';

const check=(x,s)=>{if(!x)throw Error(s);};
const positive=n=>Number.isSafeInteger(n)&&n>0;
const sha=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
const text=x=>typeof x==='string'&&x.trim().length>0&&x.length<=1024&&x.isWellFormed();
const complete=async read=>{
    try{return await read();}
    catch(error){return {state:'unavailable',status:error.httpStatus??null};}
};

export async function ciSources(run,latest,{get,raw,repository}){
    const path=run.path;
    const refs=run.referenced_workflows;
    const base='/actions/runs/'+run.id;
    const locator=base+'/attempts/'+run.run_attempt+'/logs';
    const matches=(value,route)=>value===undefined||typeof value==='string'&&
        value.toLowerCase()===('https://api.github.com/repos/'+repository+route).toLowerCase();
    const workflow=await complete(async()=>{
        if(!text(path)||!/^\.github\/workflows\/[^/\\\p{Cc}]+\.ya?ml$/u.test(path))
            return {state:'no-resolvable-path'};
        if((latest.path!=null&&latest.path!==path)||latest.run_attempt===run.run_attempt&&
            !equal(refs??[],latest.referenced_workflows??[]))return {state:'conflicting-version'};
        const data=await get('/contents/'+path.split('/').map(encodeURIComponent).join('/')+'?ref='+run.head_sha);
        if(data.type!=='file'||!sha(data.sha)||data.path!==path||data.encoding!=='base64'||!text(data.name)||
            typeof data.content!=='string'||data.size>1048576||data.size<1)return {state:'unverified'};
        const encoded=data.content.replace(/\s/g,''),bytes=Buffer.from(encoded,'base64');
        if(bytes.toString('base64')!==encoded||bytes.length!==data.size||
            createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==data.sha)
            return {state:'unverified'};
        if(refs!=null&&(!Array.isArray(refs)||!refs.every(x=>text(x?.path)&&sha(x.sha))))return {state:'unverified'};
        return {state:'head-file',path,blob:data.sha,sha256:createHash('sha256').update(bytes).digest('hex'),
            referencedWorkflows:refs==null?null:hash(refs),executedRevision:'unverified'};
    });
    const logs=await complete(async()=>{
        if(!matches(run.logs_url,locator))return {state:'foreign-locator'};
        const response=await raw(locator,'manual');
        try{
            const status=response.status;
            if(status!==302)return {state:status===404||status===410?'unavailable':
                status===403||status===401?'access-unconfirmed':'unverified',status};
            const u=new URL(response.headers.get('location'));
            if(u.protocol!=='https:'||u.username||u.password||u.hash)return {state:'unverified',status};
            return {state:'redirect-issued',status,expiresInSeconds:60,archiveRead:false};
        }finally{await response.body?.cancel().catch(()=>{});}
    });
    const artifacts=await complete(async()=>{
        if(!matches(run.artifacts_url,base+'/artifacts'))return {state:'foreign-locator'};
        const rows=[],ids=new Set();
        let count;
        for(let i=1;i<=20;i++){
            const data=await get(base+'/artifacts?per_page=100&page='+i);
            count??=data.total_count;
            if(!(count===0||positive(count))||data.total_count!==count||!Array.isArray(data.artifacts)||
                data.artifacts.length>100||(!data.artifacts.length&&count>0))return {state:'incomplete'};
            for(const a of data.artifacts){
                const origin=a.workflow_run;
                if(!positive(a.id)||ids.has(a.id)||!text(a.name)||typeof a.expired!=='boolean'||origin?.id!==run.id||
                    origin.head_sha!==run.head_sha||run.repository.id!=null&&run.repository.id!==origin.repository_id||
                    !Number.isSafeInteger(a.size_in_bytes)||a.size_in_bytes<0)return {state:'inconsistent'};
                ids.add(a.id);
                const expires=parseZonedTime(a.expires_at);
                const expired=a.expired||Number.isFinite(expires)&&expires<=Date.now();
                const digest=typeof a.digest==='string'&&/^sha256:[a-f0-9]{64}$/.test(a.digest)?a.digest:null;
                rows.push({id:a.id,nameDigest:hash(a.name),size:a.size_in_bytes,digest,expired,expiresAt:Number.isFinite(expires)?expires:null});
            }
            if(count===rows.length)return {state:rows.some(a=>a.expired||!a.digest||a.expiresAt===null)?'review':'listed',
                rows:rows.sort((a,b)=>a.id-b.id),scope:'run-not-attempt',bytesVerified:false};
            if(count<rows.length)break;
        }
        return {state:'incomplete'};
    });
    return {workflow,logs,artifacts};
}

export function sourceComparison(previous,current){
    if(!current||!previous)return {state:'unverified'};
    const changes=['workflow','logs','artifacts'].filter(k=>!equal(previous[k],current[k]));
    const all=current.workflow?.state==='head-file'&&current.logs?.state==='redirect-issued'&&current.artifacts?.state==='listed';
    return {state:changes.length?'changed':all?'observations-match':'unverified',changes,contentVerified:false};
}

export async function githubPermission(get,repository){
    return complete(async()=>{
        const repo=await get('');
        if(repo.full_name?.toLowerCase()!==repository.toLowerCase()||!positive(repo.id))return {state:'unverified'};
        return {repositoryId:repo.id,state:repo.archived||repo.disabled?'inactive':
            repo.permissions?.push===true?'repository-push-reported':'write-unconfirmed',pullRequestsWrite:'unverified'};
    });
}

// One vote per labelled changed line, not per repeated comment. Only score
// the supplied ground truth. An unlabelled citation is neither true nor false.
export function gradeLines(reference,target,report,patches,cite){
    check(equal(reference?.target,target)&&equal(report?.target,target)&&Array.isArray(report?.citations)&&
        Array.isArray(reference.lines)&&reference.lines.length>0&&reference.lines.length<=10000&&
        report.citations.length<=10000,'Pin the label set and report to the current diff.');
    const labels=new Map(),seen=new Set();
    let positives=0,negatives=0,hit=0,falseAlarm=0,outside=0,duplicates=0,unverified=0;
    const key=x=>JSON.stringify([x.path,x.side,x.line]);
    const line=x=>text(x?.path)&&cite(patches.get(x.path),x)==='line-matched';
    for(const row of reference.lines){
        check(line(row)&&typeof row.finding==='boolean'&&!labels.has(key(row)),'Missing, duplicate or unverified diff label.');
        labels.set(key(row),row.finding);
        if(row.finding)positives++;else negatives++;
    }
    for(const c of report.citations){
        if(!line(c)){unverified++;continue;}
        const k=key(c);
        if(seen.has(k)){duplicates++;continue;}
        seen.add(k);
        if(!labels.has(k))outside++;
        else if(labels.get(k))hit++;else falseAlarm++;
    }
    return {scope:'labelled-lines-only',positives,negatives,hit,falseAlarm,miss:positives-hit,correctNegative:negatives-falseAlarm,
        duplicates,outside,unverified,precision:hit+falseAlarm?hit/(hit+falseAlarm):null,recall:positives?hit/positives:null,
        correctnessVerified:false};
}
