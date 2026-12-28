import {observeHistory} from './openai-response-context.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
import {exactZonedTime} from './openai-json.mjs';
import {toolsIssue,tierEvidence} from './openai-contracts.mjs';
import {reviewCosts,decimalSum,costCursor} from './openai-review.mjs';
import {responseHandoffIssue} from './openai-stream-integrity.mjs';
import {rateBands,responseUsageIssue,tokenCharge} from './openai-response-usage.mjs';
import {hash} from './openai-recovery.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const token=v=>typeof v==='string'&&/^[\w.-]{1,190}$/.test(v);

export function daybreakAccess(plan,now=Date.now()){
    const {organization,project,model,observations=[],defaultProject,program}=plan;
    const selected=Object.hasOwn(plan,'program');
    const invalid=selected&&!['daybreak_red','daybreak_blue','standard'].includes(program);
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
            if(scoped&&o.allowed&&['organization','project','modelApproval'].includes(kind)&&
                !((cyber&&o.approval==null)||o.approval==='red'||(!redOnly&&o.approval==='blue')))disputed=true;
            return scoped;
        });
        const grants=valid.map(({source,checkedAt,approval,allowed})=>({source,checkedAt,allowed,
            ...(['red','blue'].includes(approval)?{approval}:{})}));
        const tiers=new Set(grants.filter(g=>g.allowed&&g.approval).map(g=>g.approval));
        if(disputed||tiers.size>1)return {state:'unknown',reason:'inconsistent-approval',grants};
        if(valid.length===0||valid.some(o=>o.allowed!==valid[0].allowed))return {state:'unknown',grants};
        return {state:valid[0].allowed?'reported':'denied',source:valid[0].source,checkedAt:valid[0].checkedAt,grants};
    }
    const checks={organization:observe('organization'),project:observe('project'),visibility:observe('visibility'),
        ...(model==='gpt-6.2-cyber'?{modelApproval:observe('modelApproval')}:{})};
    // Raw API observations may corroborate (or contradict) the dated
    // permissions, never mint a grant or demonstrate a Defense Factory run.
    const fresh=(envelope,action,id)=>{
        const r=envelope?.receipt,d=envelope?.data;
        const checked=exactZonedTime(r?.headerObservedAt),clock=BigInt(now)*1000000n;
        return r?.action===action&&(r?.httpStatus===200||action==='responses.create'&&r.httpStatus===201)&&!envelope.kind&&!r.outcomeUnconfirmed&&
            checked!=null&&checked<=clock&&clock-checked<300000000000n&&
            (r.headers?.['openai-organization']??r.organizationId)===organization&&
            (r.organizationId===undefined||r.organizationId===organization)&&
            (r.requestedId??r.resourceId)===id&&(r.resourceId===undefined||r.resourceId===id)&&d?.id===id&&!d.error;
    };
    const config=plan.projectSettings,detail=plan.modelDetail,response=plan.generation;
    const settings=fresh(config,'admin.projects.retrieve',project)&&config.data.object==='organization.project'&&
        config.receipt.projectAccess?.projectId===project&&
        config.receipt.projectAccess.configuration===config.data.access_programs?.cyber&&
        config.receipt.projectAccess.organizationManaged===(config.data.access_programs?.cyber==='organization_managed');
    const policy=settings&&['daybreak_blue','daybreak_red','standard','organization_managed'].includes(config.data.access_programs?.cyber)?
        config.data.access_programs.cyber:'unverified';
    const managed=policy==='organization_managed';
    const active=settings&&config.data.status==='active'&&config.receipt.projectAccess.active===true;
    const matched=active&&(policy==='daybreak_red'||policy==='daybreak_blue'&&!redOnly);
    const restricted=settings&&(config.data.archived_at!=null||config.data.status==='archived'||
        supported&&(policy==='standard'||policy==='daybreak_blue'&&redOnly));
    if(config!==undefined)checks.configuration={state:restricted?'denied':matched||active&&managed&&checks.organization.state==='reported'&&
        checks.project.state==='reported'?'reported':'unknown'};
    if(detail!==undefined){
        const visible=!checks.visibility.grants.some(g=>!g.allowed)&&fresh(detail,'models.retrieve',model)&&detail.receipt.projectId===project&&detail.data.object==='model';
        if(checks.visibility.state!=='denied')checks.visibility=visible?{state:'reported',source:'models.retrieve',
            checkedAt:detail.receipt.headerObservedAt,grants:checks.visibility.grants}:{state:'unknown',grants:checks.visibility.grants};
    }
    const immutableMatch=token(plan.responseId)&&['responses.create','responses.retrieve'].includes(response?.receipt?.action)&&
        fresh(response,response.receipt.action,plan.responseId)&&response.receipt.projectId===project&&
        response.data.object==='response'&&response.data.model===model&&response.data.access_programs?.cyber===required&&
        response.data.status==='completed'&&response.receipt.responseCompletion==='completed'&&
        response.receipt.daybreak?.observedProgram===required&&response.receipt.daybreak.configurationState!=='mismatch'&&
        !responseHandoffIssue(response.data)&&!response.receipt.safetyOutcome;
    const values=Object.values(checks).map(x=>x.state);
    const state=defaultProject===true||values.includes('denied')||invalid||supported&&selected&&program!==required?'blocked':
        !supported||defaultProject!==false||values.includes('unknown')?'unknown':'reported-eligible';
    return {organization,project,model,program:supported?required:null,requiredApproval:!supported?null:redOnly?'red':'blue-or-red',
        checks,state,dispatch:false,programSource:invalid?'invalid':selected?'selected':'inferred-from-model',
        evidencePolicy:'all-current-observations-must-agree',
        billing:{channel:'OpenAI API',defenseFactoryCreditsAssumed:false,coverage:'unknown'},
        projectConfiguration:policy,organizationManaged:managed,
        generation:immutableMatch?'matching-completion':'unverified',defenseFactoryRun:'unverified',
        accessVerifiedByRequest:!!immutableMatch};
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
            try{return {...reviewCosts({pages,organization,projectId,startTime,endTime}),pageCount:pages.length};}
            catch(e){
                if(e.costPage)throw e;
                throw Error('Cost reconciliation across '+pages.length+' pages failed. '+e.message);
            }
        }
        page=row.data?.next_page;
        check(costCursor(page)&&!seen.has(page),'Cannot verify the next page.');
        seen.add(page);
    }
    throw Error('Partial cost interval. Narrow the period.');
}

import {cacheEvidence} from './openai-response-cache.mjs';
import {normalizedTier} from './openai-routing.mjs';

// Two ordered, project-labelled receipts. A matching baseline allows comparing
// the observations but cannot prove which prefix produced a cache read.
function cacheImpact({project,runs,alert}){
    check(token(project)&&Array.isArray(runs)&&runs.length===2,'Supply a project and two response observations.');
    const [a,b]=runs;
    const issues=[];
    const parts=runs.map(({project:observed,request:q,response:r,prices:p,expectedId},index)=>{
        check(project===observed&&/^resp_[\w-]+$/.test(expectedId)&&expectedId===r?.id&&r.object==='response'&&
            token(q?.model)&&q.model===r.model&&r.status==='completed'&&!responseHandoffIssue(r)&&
            natural(r.created_at)&&natural(r.completed_at)&&r.created_at<=r.completed_at&&
            !responseUsageIssue(r.usage,{required:true}),'Pin matching completed responses with times and actual usage.');
        const tier=normalizedTier(r.service_tier,r.model);
        const u=r.usage,d=u.input_tokens_details;
        const cached=d?.cached_tokens,writes=d?.cache_write_tokens,split=d?.cache_write_tokens_details;
        const bands=rateBands(r.model,p);
        const long=bands.splitRate&&u.input_tokens>bands.threshold;
        const rates=long?p?.longPerMillion:p?.perMillion;
        let net=null;
        if(!natural(cached)||!natural(writes)||writes>0&&!split)issues.push('missing-cache-usage-'+index);
        else if(bands.invalid||!['standard','fast','ultrafast','flex'].includes(tier)||
            q.service_tier!=null&&q.service_tier!=='auto'&&normalizedTier(q.service_tier,q.model)!==tier||
            p?.currency!=='USD'||r.model!==p.model||normalizedTier(p.mode,r.model)!==tier||
            q.background_options?.completion_window && q.background_options.completion_window!=='soonest')
            issues.push('unmatched-card-'+index);
        else {
            const read=[cached,'cachedInput'], write=[[split?.ttl_30m_tokens??0,'cacheWrite30m'],[split?.ttl_12h_tokens??0,'cacheWrite12h']];
            const plain=tokenCharge([[cached+writes,'input']],rates);
            const observed=tokenCharge([read,...write],rates);
            if([plain,observed].every(Number.isFinite)){
                const delta=decimalSum([plain,-observed]);
                if(Number.isFinite(delta))net=delta;
            }
            if(net==null)issues.push('missing-cache-rates-'+index);
        }
        return {id:r.id,tier,model:r.model,cached:cached??null,writes:writes??null,netAtGivenRatesUSD:net};
    });
    check(parts[0].id!==parts[1].id&&a.response.completed_at<=b.response.created_at,'Pin distinct ordered responses.');
    const cache=cacheEvidence(b.response,b.request.prompt_cache_options?.comparison_response_id);
    if(!cache?.comparison.verifiedForComparison||cache.comparisonResponseId!==parts[0].id)issues.push('comparison-not-bound');
    let correlation=null;
    if(alert!==undefined){
        const start=alert?.window?.started_at,end=alert?.window?.ended_at;
        const d=alert?.dimensions,m=alert?.measurement;
        const valid=['health.alert','service_health.alert'].includes(alert?.object)&&token(alert.id)&&token(alert.alert_rule_id)&&
            ['triggered','resolved'].includes(alert.type)&&natural(start)&&natural(end)&&start<end&&
            natural(alert.created_at)&&natural(alert.occurred_at)&&alert.created_at>=alert.occurred_at&&
            d?.project_id===project&&d.model===b.response.model&&d.service_tier!=null&&
            normalizedTier(d.service_tier,d.model)===parts[1].tier&&d.observability_tag==null&&d.http_status==null&&
            m?.type==='prompt_cache_hit_rate'&&natural(m.input_token_count)&&m.input_token_count>0&&
            natural(m.cached_input_token_count)&&m.cached_input_token_count<=m.input_token_count&&
            [m.threshold,m.value].every(v=>Number.isFinite(v)&&v>=0&&v<=1)&&
            Math.abs(m.value-m.cached_input_token_count/m.input_token_count)<1e-6;
        const selected=valid?runs.filter(({response:r})=>r.created_at>=start&&r.completed_at<end&&
            r.model===d.model&&normalizedTier(r.service_tier,r.model)===parts[1].tier).map(s=>s.expectedId):[];
        correlation={state:!valid?'unverified':selected.includes(parts[1].id)?'within-window':'outside-window',
            ...(valid?{id:alert.id,start,end,value:m.value}:{}),ids:selected,causationEstablished:false};
    }
    const changes=q=>[q.tools,...(Array.isArray(q.input)?q.input.filter(t=>['additional_tools','configuration_update'].includes(t?.type)):[])];
    const net=issues.length?null:decimalSum(parts.map(x=>x.netAtGivenRatesUSD));
    return {mode:'observed-traffic',parts,cache,issues,correlation,
        toolsChanged:!equal(changes(a.request),changes(b.request)),tierChanged:parts[0].tier!==parts[1].tier,
        comparedWithOrdinaryInputUSD:Number.isFinite(net)?net:null,
        actualBill:null,causationEstablished:false,scope:'recorded-reads-and-writes-only'};
}

export function cacheComparison(input){
    const {runs,prices,expected,mode='configuration-update'}=input;
    if(mode==='observed-traffic')return cacheImpact(input);
    check(['configuration-update','additional-tools','static-tools'].includes(mode),'Choose a known comparison mode.');
    const baseline=runs?.[0]?.request;
    check(Array.isArray(runs)&&runs.length>=2&&runs.length<=256&&runs.length%2===0&&typeof expected==='string'&&expected.trim(),
        'Supply pairs of responses and the independent expected answer.');
    const priced=prices!=null;
    if(priced)check(['input','cached','output'].every(k=>Number.isFinite(prices[k])&&prices[k]>=0)&&
        prices.cached<=prices.input&&prices.currency==='USD'&&prices.model===runs[0]?.request?.model,'Invalid matched price card.');
    const bands=rateBands(baseline?.model,prices);
    check(!bands.invalid,'Invalid long-context price threshold.');
    const seen=new Set(),pairs=[],warnings=new Set();
    // Compare explicit echoes across all pairs, including settings inherited
    // by the provider. Missing response fields are not proof of a change.
    const settings=new Map();
    function observe(obj,key,name=key) {
        if (!obj || !Object.hasOwn(obj,key)) return;
        let value=obj[key];
        if (key==='conversation' && value!==null && typeof value==='object') {
            check(!Array.isArray(value) && typeof value.id==='string','Invalid conversation identity.');
            value=value.id;
        }
        check(value===null || (typeof value==='string' && !!value.trim()),'Invalid cache context.');
        check(!settings.has(name)||settings.get(name)===value,'Conflicting cache context: '+name);
        settings.set(name,value);
    }
    for(let i=0;i<runs.length;i+=2){
        const [control,changed]=runs.slice(i,i+2);
        const {request:requestA}=control,{request:requestB}=changed;
        check(Array.isArray(requestA.input)&&requestA.input.length&&Array.isArray(requestB.input)&&!toolsIssue(requestB),'Missing paired history.');
        check(equal(requestA,baseline)&&equal(requestB,runs[1].request)&&
            control.response?.service_tier===runs[0].response?.service_tier,'Unmatched test conditions.');
        const updates=requestB.input.filter(x=>x.type==='configuration_update');
        if(mode==='static-tools'){
            const {tools,...rest}=requestB;
            check(!updates.length&&requestA.tools===undefined&&Array.isArray(tools)&&tools.length>0&&
                tools.every(t=>token(t?.type))&&equal(requestA,rest),'Change only the initial tools.');
        }else if(mode==='additional-tools'){
            const last=requestB.input.at(-1);
            check(!updates.length && last?.type==='additional_tools' && last.role==='developer' && last.tools?.length>0 &&
                Object.keys(last).every(k=>['role','type','tools'].includes(k)) &&
                equal(requestA,{...requestB,input:requestB.input.slice(0,-1)}),'Append only developer additional_tools.');
        }else{
            const update=updates[0],tools=update?.tools;
            const prior=requestA.tools?.length||requestA.previous_response_id||requestA.conversation||
                requestA.input.some(x=>x.type==='additional_tools'&&x.tools?.length);
            check(updates.length===1&&update===requestB.input.at(-1)&&tools&&
                (tools.add?.length||tools.replace?.length||prior&&(tools.remove?.length||tools.replace))&&
                Object.keys(update).every(k=>['type','tools'].includes(k))&&
                !requestA.input.some(x=>x.type==='configuration_update')&&
                equal(requestA,{...requestB,input:requestB.input.slice(0,-1)}),'Append one tool change to the same history.');
        }
        const rows=[control,changed].map(({request,response:r,expectedId})=>{
            const usage=r?.usage, input=usage?.input_tokens,cached=usage?.input_tokens_details?.cached_tokens,output=usage?.output_tokens;
            check((r?.object===undefined||r.object==='response')&&typeof r?.id==='string'&&
                (r.created_at==null||natural(r.created_at))&&(r.completed_at==null||natural(r.completed_at)&&
                    (r.created_at==null||r.completed_at>=r.created_at))&&/^resp_[\w-]+$/.test(r?.id)&&token(request?.model)&&token(r?.service_tier)&&!seen.has(r.id)&&
                (expectedId===undefined||expectedId===r.id)&&r.status==='completed'&&!responseHandoffIssue(r)&&r.model===request.model&&
                (request.store===undefined||request.store===r.store)&&
                r.service_tier===control.response.service_tier&&[input,cached,output].every(natural)&&cached<=input&&!responseUsageIssue(usage,{partial:true})&&
                r.output.filter(o=>o.type==='message'&&o.role==='assistant'&&o.phase!=='commentary')
                .flatMap(o=>o.content).map(c=>c.type==='output_text'?c.text:'\0').join('')===expected,
                'Unmatched result, usage, model or answer.');
            check(!observeHistory({},request,r,true),'Conflicting cache context: conversation or parent.');
            for(const obj of [request,r]){
                for(const key of ['temperature','top_p','max_output_tokens','max_tool_calls']){
                    if(!Object.hasOwn(obj,key))continue;
                    const value=obj[key];
                    check(value===null||(key.startsWith('max_')?Number.isSafeInteger(value)&&value>0:
                        Number.isFinite(value)&&value>=0&&value<=(key==='temperature'?2:1)),
                        'Invalid cache context: '+key);
                    check(!settings.has(key)||settings.get(key)===value,'Conflicting cache context: '+key);
                    settings.set(key,value);
                }
                if(obj.reasoning!=null){
                    check(typeof obj.reasoning==='object'&&!Array.isArray(obj.reasoning),'Invalid reasoning settings.');
                    observe(obj.reasoning,'effort','reasoning.effort');
                }
                if(Object.hasOwn(obj,'instructions')){
                    check(!settings.has('instructions')||equal(settings.get('instructions'),obj.instructions),
                        'Conflicting cache context: instructions.');
                    settings.set('instructions',obj.instructions);
                }
                observe(obj,'previous_response_id');
                observe(obj,'conversation');
                observe(obj,'prompt_cache_key');
                if (obj.prompt_cache_options!=null) {
                    check(typeof obj.prompt_cache_options==='object'&&!Array.isArray(obj.prompt_cache_options),'Invalid cache options.');
                    observe(obj.prompt_cache_options,'ttl','prompt_cache_options.ttl');
                } else if (Object.hasOwn(obj,'prompt_cache_options')) observe(obj,'prompt_cache_options','prompt_cache_options.ttl');
            }
            if(r.instructions!=null && request.instructions==null)
                check(equal(r.instructions,control.response.instructions)&&equal(r.instructions,changed.response.instructions),
                    'Conflicting cache context: instructions.');
            seen.add(r.id);
            const details=usage.input_tokens_details,split=details.cache_write_tokens_details;
            const writes=details.cache_write_tokens;
            const long=bands.splitRate&&input>bands.threshold;
            const rates=long?prices?.longPerMillion:priced?{input:prices.input,cachedInput:prices.cached,
                output:prices.output,cacheWrite30m:prices.write30m,cacheWrite12h:prices.write12h}:null;
            const tier={};
            tierEvidence(tier,request,r);
            const tierConflict=tier.serviceTier?.state==='mismatch'||
                (priced&&r.service_tier!=='default'&&prices.mode==null&&prices.service_tier==null)||
                !['default','priority','fast','flex','ultrafast'].includes(r.service_tier)||
                [prices?.mode,prices?.service_tier].some(t=>{
                    if(t===undefined)return false;
                    const card={};
                    tierEvidence(card,{model:request.model,service_tier:t==='standard'?'default':t},r);
                    return card.serviceTier?.state!=='matched';
                });
            if(tierConflict)warnings.add('service-tier-conflict');
            const bill=[[input-cached-writes,'input'],[cached,'cachedInput'],[output,'output']];
            if(writes)bill.push([split?.ttl_30m_tokens,'cacheWrite30m'],[split?.ttl_12h_tokens,'cacheWrite12h']);
            const amount=priced&&!tierConflict&&natural(writes)?tokenCharge(bill,rates):null;
            if(priced&&long&&!tierConflict&&natural(writes)&&!Number.isFinite(amount))warnings.add('long-context-rate-required');
            return {id:r.id,input,cached,writes:writes??null,output,costUSD:Number.isFinite(amount)?amount:null};
        });
        pairs.push({prefix:hash(requestA),control:rows[0],changed:rows[1],cachedDelta:rows[1].cached-rows[0].cached,
            estimatedCostDeltaUSD:rows.every(r=>r.costUSD!=null)?decimalSum([rows[1].costUSD,-rows[0].costUSD]):null});
    }
    return {mode,pairs,warnings:[...warnings],scope:'observed-pairs-only',causationEstablished:false,actualBill:null};
}
