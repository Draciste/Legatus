// Public, credential-free revisions in Legatus's existing update cache.
// They can invalidate an assumption but cannot grant a capability or authorize a call.
import {readFileSync} from 'node:fs';
import {interfacePin,revisionUrl,specificationChanges} from './openai-interface-check.mjs';
import {reviewedTerms} from './openai-funding-contract.mjs';
import {sha,termSnapshot,priceChanges} from './public-contract.mjs';
import {zoneOrigin,zoneRevision,validRevision} from './zone-clock.mjs';
import {baseModel,normalizedTier} from './openai-routing.mjs';
import {day} from './update/core.mjs';

const index=interfacePin(),policy=reviewedTerms();
const pins=JSON.parse(readFileSync(new URL('./public-pins.json',import.meta.url),'utf8'));
const flexModels=new Set(pins.prices.tables.filter(t=>t.mode==='flex' && t.id==='model')
    .flatMap(t=>Object.values(t.rows).map(row=>row[0])));
// A reviewed listing makes a comparison worth considering. It does not
// prove eligibility, a regional rate or future availability.
export const listedFlex=model=>flexModels.has(baseModel(model));
const validDigest=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const active=(stamp,now)=>Number.isSafeInteger(stamp)&&stamp>0&&stamp<=now;
const termsPage=policy.source+'-sharing-feedback-evaluation-and-fine-tuning-data-and-api-inputs-and-outputs-with-openai';
const contract={
    terms:[termsPage,'daily-sharing',day,pins.terms.textSha256],
    pricing:[index.documents.pricing.url,'cost',day,index.documents.pricing.sha256],
    'fast-mode':[index.documents['fast-mode'].url,'fast',day,index.documents['fast-mode'].sha256],
    'ultrafast-mode':[index.documents['ultrafast-mode'].url,'ultrafast',day,index.documents['ultrafast-mode'].sha256],
    'rate-limits':[index.documents['rate-limits'].url,'capacity',day,index.documents['rate-limits'].sha256],
    specification:[revisionUrl,'routes',day,index.revision],
    timezone:[zoneOrigin,'automations.preview',7*day,zoneRevision],
};
const names=Object.keys(contract);
import {sourceEvidence} from './public-contract.mjs';

function observation(name,raw){
    const text=raw.replaceAll('\r\n','\n').trim();
    if(name==='timezone'){
        if(!validRevision(text))throw Error('Missing zone revision.');
        return {state:text===zoneRevision?'unchanged':'review',revision:text,sha256:sha(raw)};
    }
    if(name==='terms'){
        const data=termSnapshot(raw,policy);
        const matches=data.textSha256===pins.terms.textSha256 && Object.values(data.checks).every(Boolean);
        return {...data,state:matches?'unchanged':'review',sha256:sha(raw)};
    }
    if(!/^# |^---/.test(text)||text.length<120)throw Error('Incomplete rules document.');
    const sha256=sha(text);
    const changed=sha256!==contract[name][3];
    const out={state:changed?'review':'unchanged',sha256};
    if(changed && name==='pricing'){
        if(pins.pricingSha256!==contract.pricing[3])throw Error('Review pricing pins.');
        out.impact=priceChanges(pins.prices,text);
    }
    return out;
}

async function sourceText(name,fetcher){
    const limit=name==='timezone'?64:1024*1024;
    const r=await fetcher(contract[name][0],{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{Accept:name==='terms'?'text/html':'text/markdown, text/plain'}});
    if(r.status!==200||r.headers.has('content-range')||!(Number(r.headers.get('content-length'))<=limit)){
        await r.body?.cancel().catch(()=>{});
        throw Error('Partial or unavailable source.');
    }
    let size=0;
    const chunks=[];
    for await(const b of r.body){
        if((size+=b.length)>limit)throw Error('Public metadata exceeded limit.');
        chunks.push(b);
    }
    return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}

async function probe(name,fetcher,readCatalog){
    if(name!=='specification')return observation(name,await sourceText(name,fetcher));
    const r=await specificationChanges(fetcher,{revisionOnlyIfUnchanged:true,readCatalog});
    const impacted=r.impacted.map(i=>i.action);
    // Keep an actionable summary, never executable names, values or headers from a remote spec.
    return {state:r.state,revision:r.revision,sha256:r.sha256??sha(r.revision),scope:r.scope??'field-comparison',
        ...(r.routeChecks?{routeChecks:r.routeChecks}:{}),
        reference:index.revision,compared:r.compared??0,changedEntries:r.updates?.length??0,impacted,
        changedFields:r.updates?.reduce((sum,row)=>sum+row.total,0)??0,
        fieldKinds:[...new Set((r.updates??[]).flatMap(row=>row.paths.map(f=>f.kind??f.type)))],
        newBehaviorEnabled:false,serviceVerified:false};
}

const fingerprint=(name,at,facts)=>sha(JSON.stringify([name,contract[name],at,facts]));
function preserved(name,prior){
    if(!prior?.facts||!object(prior.facts)||!validDigest(prior.facts.sha256)||
        !['review','unchanged'].includes(prior.facts.state)||!Number.isSafeInteger(prior.success)||
        prior.success<=0||prior.digest!==fingerprint(name,prior.success,prior.facts))return {};
    return {facts:prior.facts,success:prior.success,digest:prior.digest};
}
const due=(old,name,now)=>!active(old?.attempt,now)||now-old.attempt>=contract[name][2]||
    old.reference!==contract[name][3]||old.success!=null&&!preserved(name,old).facts;
export function publicDue(old,now){
    return names.some(name=>due(old?.[name],name,now));
}

export async function refreshSources(previous,now,fetcher=fetch,force=false,readCatalog){
    const results={},pending=[...names];
    await Promise.all(Array.from({length:3},async()=>{
        while(pending.length){
            const name=pending.shift(),old=previous?.[name];
            if(!force&&!due(old,name,now)){results[name]=old;continue;}
            const entry={attempt:now,reference:contract[name][3]};
            try{
                const facts=await probe(name,fetcher,readCatalog);
                results[name]={...entry,facts,success:now,digest:fingerprint(name,now,facts)};
            }catch{
                results[name]={...entry,...preserved(name,old),error:'source-unavailable'};
            }
        }
    }));
    return Object.fromEntries(names.map(k=>[k,results[k]]));
}

export function sourceStatus(sources,now=Date.now()){
    const out={};
    for(const [name,[origin,affects,interval,reference]]of Object.entries(contract)){
        const old=sources?.[name];
        const {facts,success}=preserved(name,old);
        const attempted=active(old?.attempt,now);
        const last=attempted&&active(success,old.attempt)?success:null;
        const age=!old?'not-checked':!attempted?'invalid-clock':!last?old.error?'unavailable':'unverified':
            old.error||last!==old.attempt?'refresh-failed':now-last>=2*interval?'stale':'fresh';
        const id=facts?.revision??facts?.textSha256??facts?.sha256;
        out[name]={origin,affects,reference,lastAttempt:attempted?old.attempt:null,lastSuccess:last,
            nextEligibleAt:attempted?old.attempt+interval:null,freshness:age,state:last?facts.state:'unknown',
            ...(last?{observation:facts}:{}),...(id&&last?{changeId:sha(name+':'+id)}:{})};
    }
    const proof=out.terms;
    const checked=Date.parse(policy.checked);
    const complete=proof.state==='unchanged'&&proof.observation?.textSha256===proof.reference&&
        Object.keys(pins.terms.checks).every(k=>proof.observation.checks?.[k]===true);
    proof.reviewBase=complete?Math.max(checked,proof.lastSuccess):checked;
    proof.reviewUntil=proof.reviewBase+30*day;
    proof.reviewState=proof.state==='review'?'changed':now<checked?'future':now>=proof.reviewUntil?'expired':
        now>=proof.reviewUntil-7*day?'due-soon':complete?'matches':'bundled';
    return out;
}

export function publicNotices(status){
    const messages=[];
    for(const name of names){
        const row=status?.[name];
        if(!row)continue;
        if(row.state==='review')messages.push('Check '+name+' for '+row.affects+' ('+row.changeId.slice(0,12)+').');
        if(['stale','refresh-failed','unavailable','invalid-clock','unverified'].includes(row.freshness))
            messages.push(name+' reference '+row.freshness+'. See update status.');
        if(name==='terms'&&['expired','due-soon','future'].includes(row.reviewState))
            messages.push('Daily sharing terms '+row.reviewState+' ('+new Date(row.reviewUntil).toISOString()+').');
    }
    return messages;
}

function relevantPrice(data,plan){
    if(!data||data.broad||!Array.isArray(data.changes)||!data.changes.length)return true;
    const mode=normalizedTier(plan.mode,plan.model);
    const model = typeof plan.model==='string' && plan.model.startsWith('ft:')?plan.model.split(':')[1]:plan.model;
    return data.changes.some(change=>change.kind==='tool'?!!plan.tools?.length||!!plan.context?.usesTools:
        (!model||!change.name||baseModel(change.name)===baseModel(model))&&
        (!mode||mode==='auto'||mode==='scale'||change.mode==='other'||change.mode===mode));
}

export function planningReview(input){
    const sources=input[sourceEvidence];
    if(!sources)return [];
    const mode=normalizedTier(input.mode,input.model);
    const warnings=[];
    for(const name of ['pricing','rate-limits','fast-mode','ultrafast-mode','specification']){
        const row=sources[name];
        if(!row||name.endsWith('-mode')&&name!==mode+'-mode')continue;
        if(name==='specification'&&row.state==='review'&&row.observation?.routeChecks?.state!=='unverified'){
            const routes=row.observation?.impacted??[];
            if(!routes.length||input.action&&!routes.includes(input.action))continue;
        }
        if(row.state==='review'){
            if(name==='pricing'&&!relevantPrice(row.observation?.impact,input))continue;
            warnings.push('review-public-'+name);
        }else if(!['fresh','not-checked'].includes(row.freshness))warnings.push('unverified-public-'+name);
    }
    return warnings;
}
