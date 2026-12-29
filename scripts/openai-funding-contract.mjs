// Public terms are a dated local aid. No code here activates a benefit, opts
// into sharing, follows a remote ref, dispatches work or claims a reservation.
import {exactZonedTime} from './openai-json.mjs';
import {sourceEvidence} from './public-contract.mjs';
import {bundledShutdown} from './openai-review.mjs';

const obj=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const pos=v=>Number.isSafeInteger(v) && v>0;
const clock=(value,now,span=300000)=>{
    const at=exactZonedTime(value), end=BigInt(now)*1000000n;
    return at!==null && at<=end && end-at<BigInt(span)*1000000n;
};
const dailyTerms={
    checked:'2026-12-28',
    source:'https://help.openai.com/en/articles/10306912',
    groups:{
        first:('gpt-6.1-sol gpt-6-astra gpt-6-sol gpt-6-luna gpt-5.6-sol gpt-5.5-2026-04-23 '+
            'gpt-5.4-2026-03-05 gpt-5.2-2025-12-11 gpt-5.1-2025-11-13 gpt-5.1-codex gpt-5-codex '+
            'gpt-5-2025-08-07 gpt-5-chat-latest gpt-4.1-2025-04-14 gpt-4o-2024-05-13 gpt-4o-2024-08-06 '+
            'gpt-4o-2024-11-20 o3-2025-04-16 o1-preview-2024-09-12 o1-2024-12-17').split(' '),
        second:('gpt-5.6-terra gpt-5.6-luna gpt-5.4-mini-2026-03-17 gpt-5.4-nano-2026-03-17 '+
            'gpt-5.1-codex-mini gpt-5-mini-2025-08-07 gpt-5-nano-2025-08-07 gpt-4.1-mini-2025-04-14 '+
            'gpt-4.1-nano-2025-04-14 gpt-4o-mini-2024-07-18 o4-mini-2025-04-16 o1-mini-2024-09-12 codex-mini-latest').split(' ')
    }
};

export function reviewedTerms(){return structuredClone(dailyTerms);}

export function termIssues(input,now){
    const evidence=input?.[sourceEvidence];
    const terms=evidence?.terms;
    const issues=[];
    const until=terms?.reviewUntil??Date.parse(dailyTerms.checked)+30*86400000;
    if(now<Date.parse(dailyTerms.checked)||now>=until ||
        input.expectedFinish!=null && exactZonedTime(input.expectedFinish)>=BigInt(until)*1000000n)
        issues.push('refresh-public-terms');
    if(terms?.state==='review')issues.push('public-terms-changed');
    if(evidence?.unreadable || ['invalid-clock','unverified'].includes(terms?.freshness))
        issues.push('unverified-public-terms');
    return issues;
}

export function assessDailyRequest(input,now){
    const {scope,sharing,model,tools,estimatedAmount,unit,modelGroup,sharingEligible,inputTokens}=input;
    const prepared=input.request!==undefined;
    const request=prepared?input.request:input;
    if(!prepared && ['model','tools','inputTokens','sharing','action','requestPath','preparedRequest','tool_choice','freeOnly'].every(k=>input[k]===undefined))return null;
    const issues=[];
    const id=request?.model;
    const name=typeof id==='string' && /^[a-zA-Z0-9][\w.-]{0,126}$/.test(id)?id:null;
    const group=Object.keys(dailyTerms.groups).find(k=>dailyTerms.groups[k].includes(name))??null;
    const ended=bundledShutdown(name);
    if(!group || ended && Date.parse(ended)<=now)issues.push(typeof id==='string' && id.startsWith('ft:')?'fine-tuning-excluded':'model-not-confirmed');
    if(model!==undefined && model!==id || modelGroup!==undefined && modelGroup!==group)issues.push('model-or-group-conflict');
    if(!obj(request) || input.requestPath!==undefined || input.preparedRequest!==undefined ||
        ![undefined,'responses.create','chat.completions.create'].includes(input.action) ||
        [request,input].some(r=>r?.action!=null && !['responses.create','chat.completions.create'].includes(r.action)) ||
        ['prompt','agent','agent_id','conversation','previous_response_id','audio','web_search_options','functions','function_call','background_options','modalities','additional_tools'].some(k=>request?.[k]!=null) ||
        request?.background || request?.n!=null && request.n!==1 ||
        request?.service_tier!=null && request.service_tier!=='default')
        issues.push('request-type-unverified');
    const toolRisk=[request?.tools,tools].some(v=>v!==undefined && (!Array.isArray(v)||v.length!==0)) ||
        [request?.tool_choice,input.tool_choice].some(v=>v!==undefined && v!=='none') ||
        (Array.isArray(request?.input) && request.input.some(item=>!obj(item)||
            item.type!==undefined && item.type!=='message'||!['system','developer','user','assistant'].includes(item.role)));
    if(toolRisk)issues.push('tools-not-covered');
    const tier=typeof sharing?.tier==='string'?sharing.tier.toLowerCase():null;
    const ceiling=group && ['build','launch','grow'].includes(tier)?(tier==='build'?250000:1000000)*(group==='first'?1:10):null;
    const day=Math.floor(now/86400000);
    const time=exactZonedTime(sharing?.checkedAt);
    const end=exactZonedTime(sharing?.validUntil);
    if(!ceiling || !scope?.project || !scope.organization || sharing?.project!==scope.project ||
        sharing?.organization!==scope.organization || sharing?.enabled!==true || sharing?.eligible!==true ||
        sharingEligible!==undefined && sharingEligible!==true || !clock(sharing?.checkedAt,now,86400000) ||
        time===null || end===null || end<BigInt(now)*1000000n || time/86400000000000n!==BigInt(day))
        issues.push('current-project-eligibility');
    issues.push(...termIssues(input,now));
    const {terms,retirement}=input[sourceEvidence]??{};
    const warning=retirement?.warningDate??ended;
    if(retirement?.conflict||retirement?.omitted ||
        warning && (Date.parse(warning)<=now||input.expectedFinish!=null&&
        exactZonedTime(input.expectedFinish)>=BigInt(Date.parse(warning))*1000000n))
        issues.push('check-daily-model-lifecycle');
    const allowance=[request?.max_output_tokens,request?.max_completion_tokens,request?.max_tokens].filter(v=>v!==undefined);
    const total=pos(inputTokens)&&allowance.length===1 && pos(allowance[0]) && pos(inputTokens+allowance[0])?inputTokens+allowance[0]:null;
    if(!prepared||!total||unit!==undefined && unit!=='tokens'||estimatedAmount!==undefined&&estimatedAmount!==total)
        issues.push('single-request-token-bound');
    if(input.expectedFinish!=null){
        const finish=exactZonedTime(input.expectedFinish);
        if(finish===null||finish<BigInt(now)*1000000n||finish/86400000000000n!==BigInt(day)||end===null||finish>end)
            issues.push('request-window-unconfirmed');
    }
    return {checked:dailyTerms.checked,source:dailyTerms.source,model:name,group,tier,ceiling,
        ...(terms?{publicReview:{state:terms.reviewState,base:terms.reviewBase,until:terms.reviewUntil,
            lastSuccess:terms.lastSuccess,freshness:terms.freshness}}:{}),
        modelListed:!!group,toolUseExcluded:toolRisk,projectConfirmed:!issues.includes('current-project-eligibility'),
        estimatedTokens:total,issues,qualified:issues.length===0};
}

export function previewBenefits(raw,scope,now){
    if(raw===undefined)return null;
    const result={state:'unverified',observations:[],source:'preview_api_credit_promo',countsTowardBalance:false};
    if(!obj(raw)||!scope?.organization||raw.organization!==scope.organization||!clock(raw.checkedAt,now))return result;
    for(const [kind,key] of [['offer','claimable_credit_amount_usd'],['benefit','period_credit_amount_usd']]){
        const row=raw[kind];
        if(row==null)continue;
        const v=row[key];
        if(!obj(row)||row.currency!==undefined&&row.currency!=='USD'||
            row.organization!=null && row.organization!==scope.organization ||
            !['number','string'].includes(typeof v)||!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/.test(String(v)))return {...result,observations:[]};
        const ex=exactZonedTime(row.expires_at);
        if(row.expires_at!=null && ex===null)return {...result,observations:[]};
        result.observations.push({kind,key,usd:Number(v),expiresAt:row.expires_at??null,
            expiry:ex===null?'unknown':ex<=BigInt(now)*1000000n?'expired':'future',
            cadence:['annual','monthly','yearly','one_time'].includes(row.cadence)?row.cadence:null});
    }
    if(result.observations.length){result.state='preview';result.checkedAt=raw.checkedAt;}
    return result;
}

// Only the schema vocabulary needed for the four fields of a candidate.
// No loaders or general JSON Schema evaluator. All unions are indeterminate.
export function readBalanceSchema(document,node){
    const names=['remaining','organization','currency','asOf'];
    const visiting=new Set();
    let remaining=160;
    function merge(out,part){
        for(const key of ['type','format']){
            if(part[key]===undefined)continue;
            if(out[key]!==undefined && out[key]!==part[key])throw Error();
            out[key]=part[key];
        }
        if(part.required!==undefined){
            if(!Array.isArray(part.required)||part.required.length>128||part.required.some(k=>typeof k!=='string'))throw Error();
            out.required=[...new Set([...(out.required??[]),...part.required])];
        }
        if(part.properties!==undefined){
            if(!obj(part.properties))throw Error();
            out.properties??={};
            for(const k of names) if(Object.hasOwn(part.properties,k)){
                out.properties[k]??={};
                merge(out.properties[k],resolve(part.properties[k]));
            }
        }
    }
    function resolve(schema){
        if(!obj(schema)||--remaining<0||visiting.size>16||visiting.has(schema)||
            ['anyOf','oneOf','not','if','then','else','$dynamicRef','patternProperties'].some(k=>Object.hasOwn(schema,k))||
            schema.nullable===true || schema.writeOnly===true)throw Error();
        visiting.add(schema);
        const out={};
        if(schema.$ref!==undefined){
            if(typeof schema.$ref!=='string'||schema.$ref.length>512||!/^#\/(?:components\/schemas|\$defs|definitions)\//.test(schema.$ref))throw Error();
            let part=document;
            for(const word of schema.$ref.slice(2).split('/')){
                if(/~(?![01])/.test(word))throw Error();
                const k=word.replace(/~1/g,'/').replace(/~0/g,'~');
                if(!obj(part)||!Object.hasOwn(part,k))throw Error();
                part=part[k];
            }
            merge(out,resolve(part));
        }
        if(schema.allOf!==undefined){
            if(!Array.isArray(schema.allOf)||schema.allOf.length<1||schema.allOf.length>24)throw Error();
            for(const part of schema.allOf)merge(out,resolve(part));
        }
        merge(out,schema);
        visiting.delete(schema);
        return out;
    }
    try{
        const result=resolve(node);
        return names.every(k=>result.required?.includes(k))?result:null;
    }catch{return null;}
}
