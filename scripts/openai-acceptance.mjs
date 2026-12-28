// A provider acknowledgement and an evaluator's own success criterion are
// independent. Do not copy prompts, names, notes or signed URLs into logs.
import {isDeepStrictEqual as equal} from 'node:util';
import {hash} from './openai-recovery.mjs';
import {moderationIssue,moderationProfileFor} from './openai-result-validation.mjs';

const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const text=x=>typeof x==='string'&&x.trim().length>0;
const safe=x=>text(x)&&/^[\w.-]{1,256}$/.test(x);
const range=x=>Number.isFinite(x)&&x>=0&&x<=1;
const digest=x=>text(x)&&/^[a-f0-9]{64}$/.test(x);
const check=(x,s='Use precise, complete and independently specified criteria.')=>{if(!x)throw Error(s);};
const keys=(o,...args)=>obj(o)&&Object.keys(o).every(k=>args.includes(k));
export const acceptActions=new Set(['moderations.create','provenance.create','decisions.create']);
export function resultBinding(action,input,data){
    return {inputDigest:hash({action,input}),resultDigest:hash({action,data})};
}
function predicate(a,c,q){
    check(obj(c)&&c.type===q.type&&equal(c.name??null,q.name??null));
    if(c.type==='predicate'){
        check(keys(c,'name','type','expected','threshold')&&typeof c.expected==='boolean'&&range(c.threshold));
        return a.type!=='refusal'&&(a.probability>=c.threshold)===c.expected;
    }
    if(c.type==='score'){
        check(keys(c,'name','type','min','max','minConfidence')&&Number.isFinite(c.min)&&Number.isFinite(c.max)&&
            c.min>=0&&c.min<=c.max&&c.max<q.levels.length&&range(c.minConfidence));
        return a.type!=='refusal'&&a.score>=c.min&&a.score<=c.max&&range(a.confidence)&&a.confidence>=c.minConfidence;
    }
    check(c.type==='choice'&&keys(c,'name','type','expected','minConfidence')&&range(c.minConfidence)&&
        q.choices.some(k=>k.value===c.expected));
    return a.type!=='refusal'&&a.choice===c.expected&&range(a.confidence)&&a.confidence>=c.minConfidence;
}
function moderate(row,c){
    check(keys(c,'flagged','scoreLimits','categories')&&typeof c.flagged==='boolean'&&
        (c.categories===undefined||obj(c.categories))&&(c.scoreLimits===undefined||obj(c.scoreLimits)));
    let matches=c.flagged===row.flagged;
    for(const [k,v] of Object.entries(c.categories??{})){
        check(Object.hasOwn(row.categories,k)&&typeof v==='boolean');
        if(row.categories[k]!==v)matches=false;
    }
    for(const [k,v] of Object.entries(c.scoreLimits??{})){
        check(Object.hasOwn(row.category_scores,k)&&Array.isArray(v)&&v.length===2&&v.every(range)&&v[0]<=v[1]);
        if(row.category_scores[k]<v[0]||row.category_scores[k]>v[1])matches=false;
    }
    return matches;
}
export async function reviewResult({envelope,action,input,criteria,projectId,clientRequestId}){
    check(acceptActions.has(action)&&obj(envelope?.receipt)&&obj(envelope?.data)&&Array.isArray(criteria)&&criteria.length);
    const {receipt:r,data}=envelope;
    check(r.action===action&&!envelope.kind&&!r.outcomeUnconfirmed&&[200,201].includes(r.httpStatus)&&!data.error&&
        safe(clientRequestId)&&r.clientRequestId===clientRequestId&&(!projectId||r.projectId===projectId)&&
        equal(r.resultBinding,resultBinding(action,input,data)),'Changed result, input or request identity.');
    let matches;
    if(action==='moderations.create'){
        check(obj(input)&&Object.hasOwn(input,'input')&&criteria.length===data.results?.length&&
            !moderationIssue(data,moderationProfileFor(input)),'Invalid moderation result.');
        matches=data.results.map((row,i)=>moderate(row,criteria[i]));
    }else if(action==='decisions.create'){
        const {validDecisionQuestion,decisionMatches}=await import('./openai-agents.mjs');
        check(obj(input)&&Array.isArray(input.questions)&&input.questions.length===criteria.length&&input.questions.every(validDecisionQuestion)&&
            data.model===input.model&&Array.isArray(data.answers)&&data.answers.length===criteria.length&&
            decisionMatches(input,data)&&!data.answers.some(a=>['choice','score'].includes(a.type)&&!a.probabilities.length),
            'Incomplete or invalid decision answer.');
        matches=data.answers.map((row,i)=>predicate(row,criteria[i],input.questions[i]));
    }else{
        const {provenanceIssue}=await import('./openai-agents.mjs');
        check(keys(input,'sourceSha256','mediaType')&&digest(input.sourceSha256)&&r.sourceSha256===input.sourceSha256&&
            text(input.mediaType)&&!provenanceIssue(data,input.mediaType)&&criteria.length===data.results?.length&&
            new Set(criteria.map(c=>c.type)).size===criteria.length,'Missing signal or mismatched media source.');
        matches=criteria.map(c=>{
            check(keys(c,'type','outcome','validationState','issuer')&&['synthid','c2pa'].includes(c.type)&&
                ['detected','not_detected'].includes(c.outcome)&&
                (c.type==='c2pa'?['valid','trusted','invalid','not_present'].includes(c.validationState)&&
                    (c.issuer===undefined||text(c.issuer)):c.validationState===undefined&&c.issuer===undefined));
            const row=data.results.find(x=>x.type===c.type);
            return row?.outcome===c.outcome&&row.validation_state===c.validationState&&
                (c.issuer===undefined||row.issuer===c.issuer);
        });
    }
    return {action,state:matches.every(Boolean)?'met':'not-met',criteria:matches.length,
        failed:matches.flatMap((m,i)=>m?[]:[i]),truth:'unverified',basis:'supplied-key',independentReview:'not-inferred'};
}
export function reviewSkill({projectId,skillId,version,expectedSha256,skill,detail,pinned,current}){
    check(safe(projectId)&&safe(skillId)&&text(version)&&/^[1-9]\d*$/.test(version)&&digest(expectedSha256));
    const same=(v,op,id)=>v?.receipt?.action===op&&v.receipt.requestedId===id&&v.receipt.projectId===projectId&&
        v.receipt.httpStatus===200&&!v.kind&&!v.receipt.outcomeUnconfirmed&&obj(v.data);
    check(same(skill,'skills.retrieve',skillId)&&skill.data?.id===skillId&&skill.data.object==='skill'&&
        same(detail,'skills.versions.retrieve',version)&&detail.data?.object==='skill.version'&&
        detail.data.version===version&&detail.data.skill_id===skillId&&detail.receipt.scope?.skillId===skillId,
        'Skill or version identity mismatch.');
    const {default_version:base,latest_version:latest}=skill.data;
    check([base,latest].every(x=>text(x)&&/^[1-9]\d*$/.test(x))&&BigInt(latest)>=BigInt(base)&&BigInt(latest)>=BigInt(version));
    function checksum(row,isPinned){
        const b=row.receipt?.skillBundle;
        check(same(row,isPinned?'skills.versions.content.retrieve':'skills.content.retrieve',isPinned?version:skillId)&&
            b?.skillId===skillId&&b.version===(isPinned?version:null)&&b.selection===(isPinned?'pinned':'provider-default')&&
            digest(row.data.sha256)&&row.data.sha256===b.sha256&&Number.isSafeInteger(row.data.bytes)&&row.data.bytes>0);
        return b.sha256;
    }
    const pin=checksum(pinned,true);
    const observed=current?checksum(current,false):null;
    return {skillId,defaultVersion:base,latestVersion:latest,pinnedVersion:version,
        pinnedBytes:pin===expectedSha256?'matched':'mismatch',currentBytes:observed===null?'not-observed':pin===observed?'same':'different',
        defaultChangedOrArchiveDiffers:observed!==null&&base===version&&observed!==pin,execution:false};
}
