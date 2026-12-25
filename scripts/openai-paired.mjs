import {isDeepStrictEqual as equal} from 'node:util';
import {exactZonedTime} from './openai-json.mjs';
import {toolsIssue} from './openai-contracts.mjs';
import {reviewCosts} from './openai-review.mjs';
import {responseHandoffIssue} from './openai-stream-integrity.mjs';
import {responseUsageIssue} from './openai-response-usage.mjs';
import {hash} from './openai-recovery.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const token=v=>typeof v==='string'&&/^[\w.-]{1,190}$/.test(v);

export function daybreakAccess({organization,project,model,observations=[],defaultProject,program},now=Date.now()){
    check(token(organization)&&token(project)&&token(model)&&Array.isArray(observations),'Pin organization, project and model.');
    const cyber=['gpt-6.2-cyber','gpt-6-cyber','gpt-5.6-cyber','gpt-5.5-cyber-preview'].includes(model);
    const redOnly=cyber||['gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-sol','gpt-6.1-terra','gpt-6-astra'].includes(model);
    const supported=redOnly||['gpt-6-sol','gpt-6-luna','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna'].includes(model);
    const required=cyber?'daybreak_red':'daybreak_blue';
    function observe(kind){
        let disputed=false;
        const valid=observations.filter(o=>{
            const at=exactZonedTime(o?.checkedAt), clock=BigInt(now)*1000000n;
            const scoped=o?.kind===kind&&o.organization===organization&&o.project===project&&o.model===model&&o.program===required&&
                at!=null&&at<=clock&&clock-at<300000000000n&&
                (kind==='visibility'?o.source==='models.retrieve':o.source==='organization-admin'||o.source==='developers-panel')&&
                typeof o.allowed==='boolean';
            if(scoped&&o.allowed&&['organization','project'].includes(kind)&&
                !((cyber&&o.approval==null)||o.approval==='red'||(!redOnly&&o.approval==='blue')))disputed=true;
            return scoped;
        });
        const grants=valid.map(({source,checkedAt,approval,allowed})=>({source,checkedAt,allowed,
            ...(['red','blue'].includes(approval)?{approval}:{})}));
        if(disputed)return {state:'unknown',reason:'inconsistent-approval',grants};
        if(valid.length===0||valid.some(o=>o.allowed!==valid[0].allowed))return {state:'unknown',grants};
        return {state:valid[0].allowed?'reported':'denied',source:valid[0].source,checkedAt:valid[0].checkedAt,grants};
    }
    const checks={organization:observe('organization'),project:observe('project'),visibility:observe('visibility'),
        ...(model==='gpt-6.2-cyber'?{modelApproval:observe('modelApproval')}:{})};
    const values=Object.values(checks).map(x=>x.state);
    const state=defaultProject===true||values.includes('denied')||supported&&program&&program!==required?'blocked':
        !supported||defaultProject!==false||values.includes('unknown')?'unknown':'reported-eligible';
    return {organization,project,model,program:supported?required:null,requiredApproval:!supported?null:redOnly?'red':'blue-or-red',
        checks,state,dispatch:false,programSource:program?'selected':'inferred-from-model',
        evidencePolicy:'all-current-observations-must-agree',
        billing:{channel:'OpenAI API',defenseFactoryCreditsAssumed:false,coverage:'unknown'},
        accessVerifiedByRequest:false};
}

export async function collectCosts({organization,projectId,startTime,endTime},client){
    check(typeof organization==='string'&&/^org[-_][\w-]{1,120}$/.test(organization)&&
        typeof projectId==='string'&&/^proj_[\w-]{1,120}$/.test(projectId)&&natural(startTime)&&natural(endTime)&&
        startTime<endTime&&endTime-startTime<=366*86400,'Pin one organization, project and a period of up to 366 days.');
    const {buildClient,runInvocation}=await import('./openai-agents.mjs');
    if(!client){
        check(/^sk-[\w-]{16,}$/.test(process.env.OPENAI_ADMIN_KEY??''),'Use an explicit admin credential.');
        client=await buildClient(null,new URL('./agents-sdk/',import.meta.url),fetch,process.env.OPENAI_ADMIN_KEY);
    }
    const pages=[],seen=new Set();
    let page;
    for(let i=0;i<64;i++){
        const request={start_time:startTime,end_time:endTime,bucket_width:'1d',project_ids:[projectId],
            group_by:['project_id','api_source','completion_window','model_family'],api_source:'agents_api',...(page?{page}:{})};
        let row;
        await runInvocation(client,{action:'admin.usage.costs',request},v=>{row=v;});
        const issue=row?.receipt?.adminMetricVerification?.reason;
        const invalid=message=>Error('Cost page '+(i+1)+' incomplete. '+message);
        if(row?.receipt?.headers?.['openai-organization']!==organization)throw invalid('Missing or different organization.');
        if(issue)throw invalid(issue);
        check(row?.data&&typeof row.data.has_more==='boolean',
            'Cost page '+(i+1)+' incomplete. Check project, currency, scope and response format.');
        pages.push({...row,organization});
        if(row.data.has_more===false){
            try{return {...reviewCosts({pages,organization,projectId,startTime,endTime}),pageCount:pages.length,complete:true};}
            catch(e){throw invalid(e.message);}
        }
        page=row.data?.next_page;
        check(token(page)&&!seen.has(page),'Cannot verify the next page.');
        seen.add(page);
    }
    throw Error('Partial cost interval. Narrow the period.');
}

export function cacheComparison({runs,prices,expected,mode='configuration-update'}){
    check(['configuration-update','static-tools'].includes(mode),'Choose a known comparison mode.');
    const baseline=runs?.[0]?.request;
    check(Array.isArray(runs)&&runs.length>=2&&runs.length<=256&&runs.length%2===0&&typeof expected==='string'&&expected.trim(),
        'Supply pairs of responses and the independent expected answer.');
    const priced=prices!=null;
    if(priced)check(['input','cached','output'].every(k=>Number.isFinite(prices[k])&&prices[k]>=0)&&
        prices.cached<=prices.input&&prices.currency==='USD'&&prices.model===runs[0]?.request?.model,'Invalid matched price card.');
    const seen=new Set(),pairs=[];
    for(let i=0;i<runs.length;i+=2){
        const [control,changed]=runs.slice(i,i+2);
        const {request:requestA}=control,{request:requestB}=changed;
        check(Array.isArray(requestA.input)&&requestA.input.length&&Array.isArray(requestB.input)&&!toolsIssue(requestB),'Missing paired history.');
        check(equal(requestA,baseline)&&control.response?.service_tier===runs[0].response?.service_tier,'Unmatched test conditions.');
        const updates=requestB.input.filter(x=>x.type==='configuration_update');
        if(mode==='static-tools'){
            const {tools,...rest}=requestB;
            check(!updates.length&&requestA.tools===undefined&&Array.isArray(tools)&&tools.length>0&&
                tools.every(t=>token(t?.type))&&equal(requestA,rest),'Change only the initial tools.');
        }else
        check(updates.length===1&&updates[0].tools&&Object.values(updates[0].tools).some(xs=>xs?.length)&&Object.keys(updates[0]).every(k=>['type','tools'].includes(k))&&
            !requestA.input.some(x=>x.type==='configuration_update')&&
            equal(requestA,{...requestB,input:requestB.input.filter(x=>x!==updates[0])}),'Keep the same history with one tool change.');
        const rows=[control,changed].map(({request,response:r,expectedId})=>{
            const usage=r?.usage, input=usage?.input_tokens,cached=usage?.input_tokens_details?.cached_tokens,output=usage?.output_tokens;
            check(/^resp_[\w-]+$/.test(r?.id)&&token(request?.model)&&token(r?.service_tier)&&!seen.has(r.id)&&
                (expectedId===undefined||expectedId===r.id)&&r.status==='completed'&&!responseHandoffIssue(r)&&r.model===request.model&&
                (request.store===undefined||request.store===r.store)&&
                r.service_tier===control.response.service_tier&&[input,cached,output].every(natural)&&cached<=input&&!responseUsageIssue(usage,{partial:true})&&
                r.output.filter(o=>o.type==='message'&&o.role==='assistant'&&o.phase!=='commentary')
                .flatMap(o=>o.content).map(c=>c.type==='output_text'?c.text:'\0').join('')===expected,
                'Unmatched result, usage, model or answer.');
            seen.add(r.id);
            const details=usage.input_tokens_details,split=details.cache_write_tokens_details;
            const writes=details.cache_write_tokens;
            const canPrice=priced&&natural(writes)&&(!writes||split&&[prices.write30m,prices.write12h].every(x=>Number.isFinite(x)&&x>=0));
            const extra=canPrice&&writes?split.ttl_30m_tokens*prices.write30m+split.ttl_12h_tokens*prices.write12h:0;
            const amount=canPrice?((input-cached-writes)*prices.input+cached*prices.cached+output*prices.output+extra)/1e6:null;
            return {id:r.id,input,cached,writes:writes??null,output,costUSD:Number.isFinite(amount)?amount:null};
        });
        pairs.push({prefix:hash(requestA),control:rows[0],changed:rows[1],cachedDelta:rows[1].cached-rows[0].cached,
            estimatedCostDeltaUSD:rows.every(r=>r.costUSD!=null)?rows[1].costUSD-rows[0].costUSD:null});
    }
    return {mode,pairs,scope:'observed-pairs-only',causationEstablished:false,actualBill:null};
}
