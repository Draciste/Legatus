// Provider policies and the caller's intent are different observations.
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const project=x=>typeof x==='string'&&/^proj_[\w-]{1,190}$/.test(x);
export const retentionTypes=new Set(['organization_default','none','zero_data_retention','modified_abuse_monitoring',
    'enhanced_zero_data_retention','enhanced_modified_abuse_monitoring']);
export const pilotStorage=Object.freeze({condition:'request.recoveryProject',ifPresent:true,otherwise:false,
    projectHint:'local-only',confirmation:'receipt.storageVerification',recovery:'receipt.retrieval'});
// Estimate the exposure of the entire request, not just its last tool set.
// A later removal cannot prove that the earlier definition was never used.
export function requestTools(request){
    const active=Array.isArray(request.tools)?[...request.tools]:[];
    for(const item of Array.isArray(request.input)?request.input:[]){
        if(item?.type==='additional_tools'&&Array.isArray(item.tools))for(const tool of item.tools)active.push(tool);
        if(item?.type==='configuration_update')for(const k of ['replace','add']){
            const changes=item.tools?.[k];
            if(Array.isArray(changes))for(const entry of changes)active.push(entry?.definition??entry?.reference);
        }
    }
    return active;
}

export function storageIntent(action,request){
    const pilot=action==='responses.pilot';
    const store=pilot?!!request.recoveryProject:request.store??(action==='responses.steer'?false:null);
    if(pilot&&request.recoveryProject!==undefined&&!project(request.recoveryProject))throw Error('Use an explicit project ID for recovery.');
    if(store!==null&&typeof store!=='boolean')throw Error('Invalid storage request.');
    const background=request.background===true;
    const window=background?request.background_options?.completion_window??'soonest':null;
    if(window!==null&&!['2h','8h','soonest'].includes(window))throw Error('Unrecognized completion window.');
    return {store,mode:store===null?'provider-default':store?'request-storage':'no-durable-storage-requested',
        background,window,temporaryState:background?'expected':'possible',remoteMcp:requestTools(request).some(t=>t?.type==='mcp')?'separate-provider':'not-assessed',
        files:'separate-lifetime',localCopy:'independent',restartRecovery:'unverified'};
}
export function retentionPlan({action='responses.create',request={},projectId,projectSettings,organizationSettings,organizationId}){
    if(!['responses.create','responses.multiagent.create','responses.pilot','responses.steer'].includes(action)||
        !record(request)||!project(projectId))throw Error('Provide a Responses action, its request and an explicit projectId.');
    if(action==='responses.pilot'&&request.recoveryProject!==undefined&&request.recoveryProject!==projectId)
        throw Error('Pilot and policy project do not agree.');
    const input=action==='responses.steer'?request.response:request;
    if(!record(input))throw Error('Specify the response request.');
    const intent=storageIntent(action,input);
    const settings=projectSettings?.data,observed=projectSettings?.receipt;
    const known=observed?.action==='admin.projects.retention.retrieve'&&observed?.httpStatus===200&&
        observed.projectSettings?.projectId===projectId&&settings?.object==='project.data_retention'&&
        (settings.project_id==null||settings.project_id===projectId)&&retentionTypes.has(settings.type);
    let policy=known?settings.type:'unknown';
    if(policy==='organization_default'){
        const inherited=organizationSettings?.data;
        policy=organizationSettings?.receipt?.action==='admin.organization.retention.retrieve'&&
            organizationSettings.receipt.httpStatus===200&&inherited?.object==='organization.data_retention'&&
            typeof organizationId==='string'&&/^org[-_][\w-]+$/.test(organizationId)&&
            organizationSettings.receipt.organizationId===organizationId&&observed.organizationId===organizationId&&
            retentionTypes.has(inherited.type)&&!['none','organization_default'].includes(inherited.type)?inherited.type:'unknown';
    }
    const zero=policy.endsWith('zero_data_retention');
    const risk=zero&&intent.background&&intent.window==='soonest';
    const recommendation=!known||policy==='unknown'?'read-effective-policy':risk?'review-default-background':
        zero&&intent.store?'choose-temporary-or-local-recovery':
        intent.background&&(zero||intent.store!==true)?'collect-during-temporary-window':
        intent.store?'confirm-store-and-test-retrieval':'capture-result-locally';
    return {scope:'supplied-settings-snapshot',projectId,action,intent,policy,recommendation,
        projectBinding:known?settings.project_id===projectId?'matched':'request-only':'unverified',
        observedAt:known?observed.headerObservedAt??null:null,storeOverride:zero?'forced-false':'unverified',
        remotePersistence:'unverified',retrieval:'not-tested',authorized:false,
        otherData:'Input files, MCP destinations and local copies have independent retention. PSP is not API authentication.'};
}
