// An advisory preflight for one SDK invocation. Do not fetch, switch
// accounts, serialize a prompt, reserve capacity or submit anything here.
import {operationCatalog,previewInvocation,checkAdminRead} from './openai-agents.mjs';
import {listedFlex} from './openai-source-watch.mjs';
import {estimateWork,assessWorkPlan} from './openai-estimate.mjs';
import {withLifecycle,fundingEvidence} from './openai-watch.mjs';
import {normalizedTier,baseModel,endpointInfo} from './openai-routing.mjs';
import {responseIssues} from './openai-batch-recovery.mjs';
import {fundingReview} from './openai-funding.mjs';
import {retentionPlan,requestTools} from './openai-retention.mjs';
import {exactZonedTime as time} from './openai-json.mjs';
import {decimalSum} from './openai-review.mjs';
import {pin} from './openai-scope-review.mjs';

const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const text=x=>typeof x==='string'&&x.trim().length>0;
const usd=n=>Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER;
const qty=n=>Number.isSafeInteger(n)&&n>=0;
const has=(x,key)=>Object.hasOwn(x,key);
const hour=3600000000000n;
const costTypes='tools files storage service additional-rounds media other'.split(' ');

// Publish the same required fields and bounds that the CLI and MCP accept.
const organization=/^org[-_][\w-]{1,190}$/;
const project=/^proj_[\w-]{1,190}$/;
const fields=names=>Object.fromEntries(names.split(' ').map(key=>[key,{type:'object'}]));
const requestFlags=[['singleRequest','single_request',true],['multiStep','multi_step',false]];
const flagFields=Object.fromEntries(requestFlags.flatMap(([key,alias,value])=>[
    [key,{type:'boolean',enum:[value]}],
    [alias,{type:'boolean',enum:[value],description:'Alternate spelling of '+key+'.'}]
]));
export const workPlanSchema={
    type:'object',required:['action','request','scope'],additionalProperties:false,
    properties:{
        action:{type:'string',minLength:1},request:{type:'object',description:'Sanitized API parameters only. Omit credentials.'},
        scope:{type:'object',required:['organization','project'],additionalProperties:false,properties:{
            organization:{type:'string',pattern:organization.source},project:{type:'string',pattern:project.source},
            limitGroup:{type:'string',minLength:1}
        }},
        forecast:{type:'object',required:['inputTokens','outputTokens'],
            description:'Optional for a local preview. Supply both token counts for one Responses request to assess cost, capacity and context.',
            properties:{
                inputTokens:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},
                outputTokens:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER,description:'Include reasoning tokens.'},
                ...flagFields
            }},
        ...fields('options context pricing batchPricing flexPricing routing capacity modelDetail settings reservation funding'),
        expectedFinish:{type:'string'},otherCosts:{type:'array',items:{type:'object'},maxItems:costTypes.length},freeOnly:{type:'boolean'}
    }
};

// Only messages from trusted, fixed field names may cross the MCP boundary.
export class WorkPlanInputError extends Error {}
function requirePlan(condition,message='Use one documented action, request, project scope and matching planning fields.'){
    if(!condition)throw new WorkPlanInputError(message);
}
function validatePlan(plan){
    const rules=workPlanSchema.properties;
    requirePlan(obj(plan)&&Object.keys(plan).every(k=>has(rules,k)));
    requirePlan(text(plan.action),'Specify a documented action.');
    requirePlan(obj(plan.request),'Supply request as an object of sanitized API parameters.');
    const {scope,forecast}=plan;
    requirePlan(keys(scope,'organization project limitGroup'),'Supply scope with scope.organization and scope.project.');
    requirePlan(text(scope.organization)&&organization.test(scope.organization),'Use an organization ID in scope.organization (org-example or org_example).');
    requirePlan(text(scope.project)&&project.test(scope.project),'Use a project ID in scope.project (proj_example).');
    requirePlan(scope.limitGroup===undefined||text(scope.limitGroup),'Use a nonempty string for scope.limitGroup.');
    for(const [key,rule] of Object.entries(rules)){
        if(rule.type==='object'&&plan[key]!==undefined)requirePlan(obj(plan[key]),'Supply '+key+' as an object or omit it.');
    }
    if(forecast===undefined)return;
    requirePlan(qty(forecast.inputTokens)&&forecast.inputTokens>0,'Use a positive safe integer for forecast.inputTokens.');
    requirePlan(qty(forecast.outputTokens),'Use a nonnegative safe integer for forecast.outputTokens, including reasoning.');
    for(const [key,alias,expected] of requestFlags){
        for(const field of [key,alias]){
            const name='forecast.'+field+(field===alias?' (alternate spelling of forecast.'+key+')':'');
            requirePlan(!has(forecast,field)||forecast[field]===expected,
                'Plan one request. Set '+name+' to '+expected+' or omit it.');
        }
    }
}
function keys(o,allowed){return obj(o)&&Object.keys(o).every(k=>allowed.split(' ').includes(k));}
const problems=items=>[...new Set(items)];

function observeSettings({scope:{organization,project},settings={},modelDetail},request,now){
    const read=(key,action,projectScoped=true)=>{
        if(!has(settings,key))return;
        try{
            const value=pin(settings[key],action,organization,null,action==='admin.projects.retrieve'?project:null,now);
            if(projectScoped&&settings[key].receipt.requestedId!==project)return;
            checkAdminRead(action,projectScoped?project:undefined,value);
            return value;
        }catch{return;}
    };
    const conflicts=[],missing=[];
    const settingsKeys='project modelPermissions hostedTools retention organizationRetention';
    requirePlan(keys(settings,settingsKeys));
    let observation;
    const model=request.model;
    if(model){
        try{
            const data=pin(modelDetail,'models.retrieve',organization,project,model,now);
            if(data.object==='model')observation={id:model,...(has(data,'shutdown_date')?{shutdown_date:data.shutdown_date}:{})};
        }catch{/* Visibility may be unavailable to a project key. */}
        if(!observation)missing.push('model-detail');
        const perms=read('modelPermissions','admin.projects.modelpermissions.retrieve');
        if(!perms)missing.push('project-model-policy');
        else if(perms.model_ids.includes(model)!==(perms.mode==='allow_list'))conflicts.push('model-policy-denial');
    }
    const projectInfo=read('project','admin.projects.retrieve');
    if(projectInfo?.archived_at!=null||projectInfo?.status==='archived')conflicts.push('archived-project');
    else if(projectInfo?.status!=='active')missing.push('project-status');
    if(request.access_programs?.cyber&&request.access_programs.cyber!=='standard')missing.push('check-daybreak-eligibility');
    const tools=requestTools(request);
    if(tools.length){
        const hosted=read('hostedTools','admin.projects.hostedtoolpermissions.retrieve');
        for(const tool of tools){
            if(['function','custom','namespace'].includes(tool.type))continue;
            const type=tool.type.startsWith('web_search')?'web_search':tool.type;
            if(!hosted||!has(hosted,type)||typeof hosted[type]?.enabled!=='boolean')missing.push('hosted-tool-policy');
            else if(!hosted[type].enabled)conflicts.push('hosted-tool-denial');
        }
    }
    return {observation,missing,conflicts,projectSettings:read('retention','admin.projects.retention.retrieve')?settings.retention:undefined,
        organizationSettings:read('organizationRetention','admin.organization.retention.retrieve',false)?settings.organizationRetention:undefined};
}

function reserved(plan,request,tier,now,finish,tokenEstimate){
    const r=plan.reservation;
    if(!r)return {state:'not-supplied'};
    const details={unit:'USD/min',paidWhenIdle:true,overage:'pay-as-you-go-and-ordinary-limits',free:false,
        billedAmount:null,appliedByProvider:'unverified'};
    const start=time(r.start),end=time(r.end),checked=time(r.checkedAt),valid=time(r.validUntil);
    if(!keys(r,'organization project model source eligible checkedAt validUntil start end usdPerMinute peakMinuteUsd sharedUsedUsd')||
        !text(r.source)||r.organization!==plan.scope.organization||r.project!==undefined&&r.project!==plan.scope.project||
        r.model!==request.model||r.eligible!==true||!usd(r.usdPerMinute)||!r.usdPerMinute||
        [start,end,checked,valid,finish].some(v=>v==null)||checked>now||start>now||end<=finish||valid<finish||
        finish<=now||!['standard','fast'].includes(tier)||!['fast','priority','default'].includes(request.service_tier)||
        request.background_options!=null||!['responses.create','responses.multiagent.create'].includes(plan.action))
        return {...details,state:'not-confirmed'};
    const bound={...details,state:'eligible-as-declared',usdPerMinute:r.usdPerMinute,end:r.end};
    if(!usd(r.peakMinuteUsd)||!usd(r.sharedUsedUsd)||!usd(tokenEstimate)||
        (finish-now<=hour/60n&&r.peakMinuteUsd<tokenEstimate))return {...bound,peak:'unverified'};
    const peak=decimalSum([r.peakMinuteUsd,r.sharedUsedUsd]);
    return {...bound,peak:!usd(peak)?'unverified':peak<=r.usdPerMinute?'within-estimate':'overage-risk'};
}

// Keep the bytes of a single plain-text component separate from the
// projection understood by the input-token endpoint. No counter is run here.
function counting(action,request,hasForecast){
    const text=typeof request.input==='string' && request.input.isWellFormed();
    const length=text?Buffer.byteLength(request.input):null;
    const methods=[];
    if(text&&length<=32*1024*1024)methods.push('tokens.local');
    if(text&&length<=1024*1024)methods.push('cli.tokens');
    const countAction=action==='responses.multiagent.create'?'responses.multiagent.inputtokens':'responses.inputtokens';
    let api;
    try{
        const result=previewInvocation({action:countAction,request,countFromResponse:true});
        const fields=result.inputCountRequest;
        api={action:result.action,countFromResponse:true,requiresPermission:true,
            state:fields.unclassifiedFields.length?'review-fields':'projection-checked',
            omitted:fields.omittedFields.length,unclassified:fields.unclassifiedFields.length,
            scope:fields.scope??'input-only'};
    }catch{api={state:'review-input-and-routing',requiresPermission:true};}
    const basis=hasForecast?{basis:'declared-forecast'}:{basis:'not-supplied',
        next:'Supply forecast.inputTokens and forecast.outputTokens (including reasoning) for one request to check cost, capacity and context.'};
    return {...basis,serverRequest:false,billedUsage:false,api,
        local:{scope:'input-string-only',bytes:length,methods,requiresExplicitEncoding:true,fullRequest:false}};
}

function alternatives(action,params,plan,input,horizon){
    if(action!=='responses.create')return [];
    const {background_options:_,background:__,service_tier:___,...normal}=params;
    const fixed=normal.reasoning?.experimental?.persistent===undefined;
    const results=[];
    function candidate(kind,hours,plan,permitted=true){
        const required=BigInt(hours)*hour;
        const queued=hours>0&&kind!=='persistent';
        const timeFit=horizon==null||!required?'unconfirmed':horizon>=required?'window-fits':'too-short';
        if(!permitted){results.push({kind,state:'not-applicable'});return;}
        if(plan.forecast===undefined){
            results.push({kind,state:timeFit==='too-short'?'deadline-risk':'needs-forecast',timeFit,
                maximumWindowHours:hours||null,queueFit:queued?null:undefined,
                tokenEstimateUsd:null,requiresNewEstimate:true,deliveryGuaranteed:false});
            return;
        }
        const estimate=estimateWork(plan);
        const queue=estimate.checks.find(c=>c.kind==='sharedQueueInputTokens');
        const supported=!estimate.referenceWarnings?.length&&estimate.planValidation==='valid'&&!estimate.planningWarnings.includes('unsupported-background-window');
        results.push({kind,state:!supported?'support-unconfirmed':timeFit==='too-short'?'deadline-risk':
            queued&&queue?.fitsEstimate===false?'queue-shortfall':'candidate',timeFit,maximumWindowHours:hours||null,
            queueFit:queued?queue?.fitsEstimate??null:undefined,
            tokenEstimateUsd:supported&&estimate.currency==='USD'?estimate.tokenBudget.amount:null,
            requiresNewEstimate:kind==='persistent',deliveryGuaranteed:false});
    }
    const standard={...input,mode:'standard',service_tier:'default',background:false,background_options:undefined};
    const coupled=normal.conversation!=null||normal.previous_response_id!=null;
    candidate('standard',0,standard,fixed);
    for(const n of [2,8])candidate('defer-'+n+'h',n,{...standard,background:true,background_options:{completion_window:n+'h'}},
        fixed&&!params.stream);
    candidate('batch',24,{...standard,mode:'batch',pricing:plan.batchPricing,service_tier:undefined},
        fixed&&plan.context?.partitioning==='independent-parts'&&!coupled&&!params.stream&&
        !responseIssues(normal,true).length&&!normal.access_programs);
    // Flex is winding down. Never apply Batch rates or retry online at the
    // standard tier on behalf of the caller.
    const flex={...standard,mode:'flex',service_tier:'flex',pricing:plan.flexPricing};
    const applies=fixed&&listedFlex(params.model)&&!normal.access_programs&&
        !responseIssues({...normal,service_tier:'flex'},false).length;
    candidate('flex',0,flex,applies);
    const option=results.at(-1);
    if(applies){
        option.availability='wind-down';
        option.automaticRetry=false;
        if(!plan.flexPricing||option.tokenEstimateUsd==null){
            option.state='support-unconfirmed';
            option.requiresNewEstimate=true;
        }
    }
    candidate('persistent',24,{...standard,pricing:undefined},baseModel(params.model)==='gpt-6.3-astra'&&!params.stream);
    return results;
}

function extraCosts(required,entries,now,finish){
    requirePlan(Array.isArray(entries)&&entries.length<=costTypes.length);
    const fresh=new Set(),costs=[];
    for(const row of entries){
        requirePlan(keys(row,'kind usd source checkedAt validUntil')&&costTypes.includes(row.kind)&&text(row.source)&&usd(row.usd)&&
            entries.filter(x=>x?.kind===row.kind).length===1);
        const at=time(row.checkedAt),until=time(row.validUntil);
        if(at!=null&&until!=null&&at<=now&&until>=now&&until>=(finish??now)){
            fresh.add(row.kind);costs.push(row.usd);
        }else required.add(row.kind);
    }
    const amount=decimalSum(costs);
    return {knownOtherUsd:usd(amount)?amount:null,missing:[...required].filter(k=>!fresh.has(k))};
}

export async function planWork(plan){
    validatePlan(plan);
    const {action,request,scope,options={},routing={},freeOnly=false,funding={},forecast,context}=plan;
    const now=Date.now(),stamp=BigInt(now)*1000000n;
    const finish=time(plan.expectedFinish);
    requirePlan(typeof freeOnly==='boolean'&&!['action','rawRequest','request'].some(k=>has(options,k))&&
        keys(routing,'region endpoint regionalProcessing privateInference fedRAMP')&&
        keys(funding,'sharing observations panel preview')&&
        (plan.otherCosts===undefined||Array.isArray(plan.otherCosts)));
    if(plan.expectedFinish!==undefined)requirePlan(finish!=null&&finish>stamp,'Use a future timestamp with a time zone for expectedFinish.');
    const catalogue=operationCatalog();
    requirePlan(has(catalogue,action),'Use a supported API action.');
    const op=catalogue[action];
    const base={action,apiVersion:'v1',beta:action.startsWith('responses.multiagent.')?'responses_multi_agent=v1':null,checkedAt:new Date(now).toISOString(),advisoryOnly:true,dispatch:false,
        intendedCredential:op.credential,remoteChange:!!op.mutatesRemoteState,startsJob:!!op.startsJob,
        accepted:'unverified',freeOnly,recovery:{beforeRetry:'reconcile-original-request',replayAuthorized:false}};
    let checked;
    try{checked=previewInvocation({...options,action,request});}
    catch{return {...base,state:'blocked',conflicts:['local-request-preflight'],next:'check-operation-input-and-options'};}
    const {params}=checked;
    const response=['responses.create','responses.multiagent.create'].includes(action);
    const nonTokens=new Set();
    if(!response)nonTokens.add('service');
    const settings=response?observeSettings(plan,params,now):null;
    const storage=response?retentionPlan({action,request:params,projectId:scope.project,organizationId:scope.organization,
        ...settings}):null;
    if(!response)return {...base,state:freeOnly?'blocked':'review',localRequest:'shape-checked',scope:'operation-only',
        costs:extraCosts(nonTokens,plan.otherCosts??[],stamp,finish),
        unresolved:['service-specific-terms','check-input-files-and-permissions','confirm-retention-and-recovery']};
    const hasForecast=forecast!==undefined;
    const {observation,conflicts,missing}=settings;
    if(!params.previous_response_id&&!params.conversation&&!(text(params.input)||Array.isArray(params.input)&&params.input.length))
        missing.push('task-input');
    if(!params.max_output_tokens)missing.push('output-limit-unconfirmed');
    if(options.projectHint!=null&&options.projectHint!==scope.project)conflicts.push('project-hint-conflict');
    if(routing.endpoint!==undefined&&endpointInfo(routing.endpoint).path!=='/v1/responses')conflicts.push('wrong-api-route');
    const tier=normalizedTier(params.service_tier??'auto',params.model);
    const mode=tier==='auto'?'standard':tier;
    const inherited=tier==='auto';
    if(inherited)missing.push('effective-tier');
    if(!['standard','default','priority','fast','flex','ultrafast','auto','scale'].includes(params.service_tier??'auto'))
        missing.push('unknown-tier');
    if(!routing.region&&!routing.endpoint)missing.push('regional-terms');
    if(routing.endpoint&&endpointInfo(routing.endpoint).origin&&!['global'].includes(endpointInfo(routing.endpoint).origin))
        missing.push('dispatch-origin-unchanged');
    const persistent=!!params.reasoning?.experimental?.persistent;
    const reason=persistent?'persistent':params.reasoning?.effort?'fixed-effort':'model-default';
    const tools=requestTools(params).length>0;
    const additional=tools||params.previous_response_id!=null||params.conversation!=null||params.multi_agent!=null;
    if(tools){nonTokens.add('tools');nonTokens.add('additional-rounds');}
    if(additional||persistent)nonTokens.add('additional-rounds');
    if(params.multi_agent!=null||action==='responses.multiagent.create')nonTokens.add('service');
    if(Array.isArray(params.input))for(const item of params.input){
        if(['function_call','mcp_call','custom_tool_call','program','program_output'].includes(item?.type)){
            nonTokens.add('tools');nonTokens.add('additional-rounds');
        }
        for(const part of Array.isArray(item?.content)?item.content:[item]){
            if(part?.type==='input_file'){nonTokens.add('files');nonTokens.add('storage');}
            if(['input_audio','input_image','input_video'].includes(part?.type))nonTokens.add('media');
        }
    }
    const duration=finish==null?null:finish-stamp;
    const window=params.background_options?.completion_window;
    if((persistent||['2h','8h'].includes(window))&&!finish)missing.push('completion-deadline');
    if(persistent&&window&&window!=='soonest')missing.push('persistent-window-combination');
    if(finish&&(persistent&&duration<24n*hour||window==='8h'&&duration<8n*hour||window==='2h'&&duration<2n*hour))
        missing.push('completion-window-may-exceed-deadline');
    const input=await withLifecycle({action,model:params.model,mode,background:params.background,background_options:params.background_options,
        ...(observation?{modelObservation:observation}:{}),service_tier:params.service_tier,stream:params.stream,tools:params.tools,
        pricing:plan.pricing,scope,expectedFinish:plan.expectedFinish,capacity:plan.capacity,
        ...(hasForecast?{forecast:{...forecast,singleRequest:true}}:{}),
        context:hasForecast?{...context,usesTools:tools||!!context?.usesTools,
            outputAllowanceTokens:Math.max(context?.outputAllowanceTokens??0,params.max_output_tokens??0,forecast.outputTokens)}:context,
        ...routing,endpoint:routing.endpoint??'/v1/responses'});
    const estimate=assessWorkPlan(input);
    if(estimate.referenceWarnings?.length)missing.push(...estimate.referenceWarnings);
    if(!hasForecast)missing.push('token-forecast');
    else if(estimate.planValidation!=='valid')missing.push('route-or-forecast');
    if(estimate.context?.fitsEstimate===false)conflicts.push('context-overflow');
    else if(estimate.context?.fitsEstimate!==true)missing.push('context-window');
    if(estimate.modelLifecycle?.state==='date-reached')conflicts.push('retired-model');
    if(estimate.modelLifecycle?.overlapsShutdownDate)missing.push('shutdown-before-completion');
    if(estimate.planningWarnings.includes('eu-fast-retired'))conflicts.push('eu-fast-retired');
    if(hasForecast&&params.max_output_tokens!=null&&params.max_output_tokens<forecast.outputTokens)conflicts.push('output-limit-below-forecast');
    const checks=estimate.checks.filter(row=>['2h','8h'].includes(window)?row.kind==='sharedQueueInputTokens':
        row.kind!=='sharedQueueInputTokens');
    if(!hasForecast||checks.some(x=>x.fitsEstimate!==true))missing.push('capacity-or-queue');
    if(storage.policy==='unknown')missing.push('retention-policy');
    if(storage.storeOverride==='forced-false'&&params.store===true)missing.push('storage-override');
    if(params.background===true&&params.store!==true)missing.push('temporary-recovery-window');
    const tokenEstimateUsd=estimate.currency==='USD'?estimate.tokenBudget.amount:null;
    const tokenAtOutputLimitUsd=hasForecast&&tokenEstimateUsd!=null&&qty(params.max_output_tokens)&&params.max_output_tokens>=forecast.outputTokens?
        estimateWork({...input,forecast:{...input.forecast,outputTokens:params.max_output_tokens}}).tokenBudget.amount:null;
    const extra=extraCosts(nonTokens,plan.otherCosts??[],stamp,finish);
    if(extra.missing.length||tokenEstimateUsd===null||extra.knownOtherUsd===null)missing.push('incomplete-estimate');
    const coverage=fundingReview({...funding,...fundingEvidence(input,params.model),workload:'platform',scope,action,request:params,
        inputTokens:forecast?.inputTokens,expectedFinish:plan.expectedFinish,freeOnly},now);
    if(freeOnly)missing.push('no-guaranteed-free-reservation');
    const total=tokenEstimateUsd==null||extra.knownOtherUsd==null?null:decimalSum([tokenEstimateUsd,extra.knownOtherUsd]);
    return {...base,action:checked.action,state:conflicts.length||freeOnly?'blocked':missing.length?'review':'estimate-only',
        inputCounting:counting(checked.action,request,hasForecast),
        localRequest:'shape-checked',modelVisible:observation?'reported':'unconfirmed',executionAuthorized:false,
        effortMode:reason,effort:reason==='fixed-effort'?params.reasoning.effort:null,
        persistent:persistent?{hours:24,guaranteedRuntime:false,automaticDiscount:false}:undefined,
        partitioning:context?.partitioning??'undecided',context:estimate.context,conflicts:problems(conflicts),
        unresolved:problems(missing),warnings:estimate.planningWarnings,capacity:checks,
        costs:{tokenEstimateUsd,tokenAtOutputLimitUsd,...extra,subtotalUsd:usd(total)?total:null,scope:'declared-items-only',
            pricingAsOf:estimate.pricingEvidence?.checkedAt??null,pricingValidUntil:estimate.pricingEvidence?.validUntil??null,
            dailyCoverage:hasForecast?coverage.dailyCoverage.state:'unknown',organizationBalance:coverage.organizationBalance.state,freeGuarantee:false,
            reservation:reserved(plan,params,tier,stamp,finish,tokenEstimateUsd)},
        retention:storage,recovery:{...base.recovery,localSaveRequired:params.store!==true||storage.storeOverride==='forced-false',
            afterSend:'verify-acceptance-and-observed-settings-once',checkpoint:'record-accepted-id-and-project',
            afterDisconnect:'retrieve-same-project-and-id-first'},
        alternatives:alternatives(action,params,plan,input,duration),
        alternativeConditions:{automaticSplit:false,batch:'independent-parts-only',persistent:'beta-24h-clock-tool-without-fixed-effort',
            priceScope:'token-comparison-only',persistentRequiresNewEstimate:true}};
}
