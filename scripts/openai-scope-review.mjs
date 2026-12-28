// Compare independent, timestamped observations. Do not fetch a caller URL,
// import identity tokens, change a policy or test a recipient.
import {isDeepStrictEqual as equal} from 'node:util';
import {exactZonedTime,parseApiJson} from './openai-json.mjs';
import {verifyExpanded} from './openai-expanded.mjs';

const check=(v,why)=>{if(!v)throw Error(why);};
const id=x=>typeof x==='string'&&/^[\w.-]{1,190}$/.test(x);
const text=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=4096&&!/[\p{Cc}]/u.test(x)&&x.isWellFormed();
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const org=x=>id(x)&&/^org[-_].+/.test(x);
const proj=x=>id(x)&&/^proj_.+/.test(x);
const unix=x=>Number.isSafeInteger(x)&&x>=0;
const ns=now=>BigInt(now)*1000000n;

export function pin({receipt:r,data:d,kind,exit},action,organization,project,ident,now) {
    const at=exactZonedTime(r?.headerObservedAt);
    check(org(organization)&&(!project||proj(project))&&(!kind&&(!exit||exit===0))&&r?.action===action&&
        r.httpStatus===200&&!r.outcomeUnconfirmed&&at!=null&&at<=ns(now)&&ns(now)-at<300000000000n&&
        r.headers?.['openai-organization']===organization&&(r.organizationId===undefined||r.organizationId===organization)&&
        (!project||r.projectId===project)&&(!ident||(r.requestedId===ident&&(!('resourceId' in r)||r.resourceId===undefined||r.resourceId===ident)&&d?.id===ident))&&
        obj(d)&&!d.error,'Need a current, successful, scoped API observation for '+action+'.');
    return d;
}

export function endpointReview({target:t,project:p,delivery},event,now=Date.now()){
    const signed=parseApiJson(delivery.payload);
    check(obj(t)&&['organization','project'].includes(t.scope)&&org(t.organization)&&proj(p)&&
        id(t.id)&&t.id===process.env.LEGATUS_WEBHOOK_ENDPOINT_ID&&event.eventShape.state==='recognized'&&
        t.type===event.type&&t.eventId===event.eventId&&signed.data?.id===event.expectedId&&
        (signed.project_id===undefined||signed.project_id===p)&&(signed.data?.project_id===undefined||signed.data.project_id===p)&&
        (signed.organization_id===undefined||signed.organization_id===t.organization)&&
        (signed.endpoint_id===undefined||signed.endpoint_id===t.id),
        'Pin the signed event, secret endpoint identity, organization and project.');
    const project=t.scope==='project'?p:null;
    const action=project?'webhooks.retrieve':'admin.organization.webhooks.retrieve';
    const data=pin(t.configuration,action,t.organization,project,t.id,now);
    verifyExpanded(action,t.id,{},data,{projectId:project});
    check(text(t.url)&&data.url===t.url&&t.observedUrl===t.url&&data.event_types.includes(event.type)&&
        (data.organization_id===undefined||data.organization_id===t.organization)&&
        (data.enabled===undefined||data.enabled===true)&&data.created_at<=signed.created_at&&
        (data.updated_at==null||data.updated_at<=signed.created_at)&&
        signed.created_at<=Number(delivery.headers['webhook-timestamp'])&&signed.created_at<=Math.floor(now/1000),
        'Endpoint identity, URL, event subscription or version does not match the delivery.');
    const resource=event.type.slice(0,event.type.lastIndexOf('.'));
    const expected=event.type.split('.').at(-1);
    let prior;
    if(t.before!==undefined){
        const action=({'response':'responses.retrieve','batch':'batches.retrieve','agent.session':'sessions.retrieve'})[resource];
        const before=pin(t.before,action,t.organization,p,event.expectedId,now);
        check(before.object===resource&&exactZonedTime(t.before.receipt.headerObservedAt)<BigInt(signed.created_at)*1000000000n&&
            ({'response':['queued','in_progress'],'batch':['validating','in_progress','finalizing','cancelling'],
                'agent.session':['idle','in_progress','requires_action','budget_reached']})[resource].includes(before.status),
            'Need a prior state of the same resource observed before this event.');
        prior=before.status;
    }
    return {organization:t.organization,scope:t.scope,id:t.id,expected,prior};
}

export function endpointResult({scope,id,expected,prior},status) {
    const actual=expected==='action_required'?'requires_action':expected;
    return {scope,endpointId:id,signature:'verified',subscription:'matched',target:'matched',status,
        current:status===actual?'agrees':'differs',transition:status===actual&&prior&&prior!==actual?'observed':'unverified',
        prior,recipientProcessing:'unverified'};
}

import {claimPins,checkClaims} from './openai-wif.mjs';

export function workloadReview(plan,now=Date.now()){
    const {organization,project,providerId,ruleId,serviceAccountId,issuer,audience,subject,expectedPermissions,
        expectedMatchers,provider,rule,claims}=plan;
    check(proj(project)&&org(organization)&&[providerId,ruleId,serviceAccountId].every(id)&&obj(expectedPermissions)&&
        obj(expectedMatchers)&&text(issuer)&&text(audience),'Pin expected provider, issuer, audience, organization, rule, project, account, permissions and matchers.');
    const pins=claimPins({LEGATUS_WIF_ISSUER:issuer,LEGATUS_WIF_AUDIENCE:audience,LEGATUS_WIF_SUBJECT:subject});
    const p='admin.identity.providers.retrieve',r='admin.identity.rules.retrieve';
    const a=pin(provider,p,organization,null,providerId,now),b=pin(rule,r,organization,null,ruleId,now);
    verifyExpanded(p,providerId,{},a,{});
    verifyExpanded(r,ruleId,{workload_identity_provider_id:providerId},b,{});
    const checks={provider:a.enabled,rule:b.enabled,issuer:a.issuer===issuer,audience:a.audience===audience,
        account:b.service_account_id===serviceAccountId,project:b.project_id===project,
        matchers:equal(b.attribute_matchers,expectedMatchers),permissions:equal(b.permissions,expectedPermissions)};
    if(claims!==undefined){
        check(obj(claims)&&Object.keys(claims).every(k=>['iss','aud','exp','iat','nbf','sub'].includes(k)),
            'Supply only redacted claim metadata, never a token.');
        try {checkClaims(claims,pins,now/1000);checks.claims=true;}catch{checks.claims=false;}
    }
    const conflicts=Object.keys(checks).filter(k=>!checks[k]);
    return {state:conflicts.length?'conflict':'configuration-matched',conflicts,checks,
        transformationCount:a.attribute_transformations.length,claimMapping:'provider-evaluated',
        exchange:'unverified',refresh:'unverified',keyFallback:false,dispatch:false};
}

const controls=new Map(Object.entries({
    'projects':'status access_programs.cyber archived_at',
    'projects.retention':'type','organization.retention':'type',
    'projects.tier':'default','organization.tier':'enabled_tiers',
    'projects.modelpermissions':'model_ids mode',
    'projects.hostedtoolpermissions':'code_interpreter.enabled file_search.enabled image_generation.enabled web_search.enabled mcp.enabled',
    'projects.keyexpiry':'max_expiry_seconds','organization.keyexpiry':'max_expiry_seconds',
    'projects.spend':'threshold_amount enforcement.status currency interval','spend':'threshold_amount enforcement.status currency interval',
    'projects.watermark':'enabled_model_ids source','watermark':'enabled_model_ids',
    'organization.keys':'creation.user_owned_project_keys.allowed creation.service_account_keys.allowed'
}).map(([name,fields])=>['admin.'+name+'.retrieve',fields.split(' ')]));
function field(root,path){
    for(const k of path.split('.')){
        if(!obj(root)||!Object.hasOwn(root,k))return undefined;
        root=root[k];
    }
    return root;
}
const normalize=value=>Array.isArray(value)?value.toSorted():value;
const simple=value=>value===null||typeof value==='boolean'||text(value)||unix(value)||Array.isArray(value)&&
    value.every(text)&&value.length===new Set(value).size;

export async function compareControls({organization,project,expected,observed},now=Date.now()){
    check(org(organization)&&obj(observed)&&obj(expected)&&Object.keys(expected).length>0,'Need an organization and nonempty settings comparison.');
    const {checkAdminRead}=await import('./openai-agents.mjs');
    const findings=[];
    for(const [action,values] of Object.entries(expected)){
        const fields=controls.get(action);
        const projectScoped=action.startsWith('admin.projects.');
        check(fields&&obj(values)&&Object.keys(values).length>0&&(!projectScoped||proj(project)),'Select supported settings and scope.');
        let data;
        try{
            const selected=observed[action];
            const observedId=action==='admin.projects.retrieve'?project:null;
            const d=pin(selected,action,organization,null,observedId,now);
            if(projectScoped)check(selected.receipt.requestedId===project&&(d.project_id==null||d.project_id===project),'Wrong project.');
            checkAdminRead(action,projectScoped?project:undefined,d);
            data=d;
        }catch{/* Leave absent, malformed, stale and differently scoped observations unknown. */}
        for(const [name,value] of Object.entries(values)){
            check(fields.includes(name)&&simple(value),'Use a supported field and a scalar or distinct string set.');
            const actual=field(data,name);
            findings.push({action,field:name,state:!simple(actual)?'unknown':
                equal(normalize(value),normalize(actual))?'matched':'drift'});
        }
    }
    return {state:findings.some(x=>x.state==='drift')?'drift':findings.some(x=>x.state==='unknown')?'unknown':'matched',
        findings,scope:'declared-fields-only',effectiveAccess:'unverified',applied:false};
}
