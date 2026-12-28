// Typed SDK reads added after comparing the official path/authority pairs.
// The one missing SDK route is bound to a fixed organization URL by the caller.
import {isDeepStrictEqual} from 'node:util';
import {batchType} from './openai-resource-reviews.mjs';
import {retentionTypes} from './openai-retention.mjs';

const id=x=>typeof x==='string'&&/^[\w-]{1,256}$/.test(x);
const text=x=>typeof x==='string'&&x.trim().length>0&&x.isWellFormed();
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const count=x=>Number.isSafeInteger(x)&&x>=0;
const time=x=>count(x)&&x<=Math.floor(Date.now()/1000)+300;
const token=x=>text(x)&&x.length<=4096&&!/[\s\p{Cc}]/u.test(x);
const all=(xs,ok)=>Array.isArray(xs)&&xs.every(ok);
const check=(v,reason='Unexpected resource or scope.')=>{if(!v)throw Error(reason);};
const distinct=(xs,ok=id)=>all(xs,ok)&&new Set(xs).size===xs.length;
const same=(v,expected)=>expected==null||v===expected;
const https=x=>{try{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password&&!u.hash;}catch{return false;}};
const oidc='admin.organization.workloadIdentityProviders';
const multiple='limit after order';
export const extendedRoutes=new Map();
function add(action,sdk,kind,identity,fields='',mandatory='',method=action.split('.').at(-1)){
    const required=mandatory.split(' ').filter(Boolean);
    const options=fields.split(' ').filter(Boolean);
    extendedRoutes.set(action,{sdkPath:sdk,method,kind,id:identity,params:!!(fields||mandatory),required,
        extended:true,keys:[...options,...required],options,admin:action.startsWith('admin.')});
}
for(const type of ['history','memory']){
    const base=type+'stores',sdk='beta.agents.'+type+'Stores';
    add(base+'.list',sdk,'read',false,'limit page');
    add(base+'.retrieve',sdk,'read',true);
}
add('historystores.sessions.list','beta.agents.historyStores.sessions','read',true,'limit page');
add('memorystores.notes.list','beta.agents.memoryStores.notes','read',true,'limit after');
add('memorystores.notes.retrieve','beta.agents.memoryStores.notes','read',true,'','store_id');
add('admin.projects.retrieve','admin.organization.projects','read',true);
for(const [name,sdk] of Object.entries({keyexpiry:'expiryPolicy',keys:'apiKeySettings',retention:'dataRetention',tier:'serviceTierSettings'})){
    add('admin.organization.'+name+'.retrieve','admin.organization.'+sdk,'read',false);
}
add('admin.audit.list','admin.organization.auditLogs','read',false,
    'limit after before tenant_only project_ids event_types actor_ids actor_emails resource_ids effective_at');
for(const project of [false,true]){
    const prefix=project?'admin.projects.':'admin.organization.';
    const scope=project?'':'admin.organization.';
    add(prefix+'spendalerts.list',(project?'admin.organization.projects.':scope)+'spendAlerts','read',project,multiple+' before');
    add(prefix+'spendalerts.retrieve',(project?'admin.organization.projects.':scope)+'spendAlerts','read',true,'',project?'project_id':'');
    const hooks=scope+'webhooks';
    add(hooks+'.list',hooks,'read',false,project?'limit after':multiple);
    add(hooks+'.retrieve',hooks,'read',true);
    add(hooks+'.events.list',hooks+'.eventTypes','read',false);
}
add('admin.identity.providers.list',oidc,'read',false,multiple);
add('admin.identity.providers.retrieve',oidc,'read',true);
add('admin.identity.rules.list',oidc+'.federationRules','read',true,multiple+' service_account_id');
add('admin.identity.rules.retrieve',oidc+'.federationRules','read',true,'','workload_identity_provider_id');
for(const noun of ['alerts','cases'])add('safety.'+noun+'.retrieve','safety.'+noun,'read',true);
add('skills.content.retrieve','skills.content','download',true,'expected_sha256');
add('vectorstores.batches.create','vectorStores.fileBatches','write',true,'file_ids files attributes chunking_strategy');
add('vectorstores.batches.cancel','vectorStores.fileBatches','write',true,'','vector_store_id');
add('vectorstores.files.update','vectorStores.files','write',true,'attributes','vector_store_id');
add('vectorstores.files.content','vectorStores.files','read',true,'','vector_store_id');

export function expandedCatalog(name,entry){
    const op=extendedRoutes.get(name);
    if(!op)return;
    entry.optional=op.options;
    if(name==='vectorstores.batches.create'){
        entry.oneOfRequired=['file_ids','files'];
        entry.exampleRequest={file_ids:['file_example']};
        entry.startsJob=true;
    }
    if(name==='vectorstores.files.update'){
        entry.required.push('attributes');
        entry.exampleRequest={vector_store_id:'vs_example',attributes:{release:1}};
    }
    if(name==='admin.audit.list'){
        entry.required.push('effective_at');
        entry.exampleRequest={effective_at:{gte:1750000000,lt:1750003600},limit:10};
    }
    if(name.includes('notes')||name.includes('webhooks')||name.startsWith('safety.')||
        name==='admin.audit.list'||name.includes('identity.'))entry.confidentialOutput=true;
    if(name.endsWith('.list')&&!name.endsWith('.events.list'))entry.page='receipt.pagination';
    if(name==='skills.content.retrieve'){
        entry.versionSelection='provider default at read time, not pinned';
        entry.localOptions=['request.expected_sha256'];
    }
}
function attributes(v){
    return v===null||obj(v)&&Object.keys(v).length<=16&&Object.entries(v).every(([k,x])=>
        text(k)&&[...k].length<=64&&(typeof x==='string'&&x.isWellFormed()&&[...x].length<=512||
            Number.isFinite(x)||typeof x==='boolean'));
}
function chunking(v){
    if(!obj(v))return false;
    if(v.type==='auto')return Object.keys(v).length===1;
    const size=v.static?.max_chunk_size_tokens,overlap=v.static?.chunk_overlap_tokens;
    return v.type==='static'&&count(size)&&size>=100&&size<=4096&&count(overlap)&&overlap<=size/2;
}
export function checkExtended(name,p){
    const op=extendedRoutes.get(name);
    if(!op)return;
    check(Object.keys(p).every(k=>op.keys.includes(k)),'Unsupported '+name+' field.');
    if(name==='skills.content.retrieve'&&p.expected_sha256!==undefined)
        check(typeof p.expected_sha256==='string'&&/^[a-f0-9]{64}$/.test(p.expected_sha256),'Use a SHA-256 digest.');
    if(p.limit!==undefined)check(count(p.limit)&&p.limit>=1&&p.limit<=100,'Use limit 1–100.');
    for(const k of ['page','after','before'])if(p[k]!==undefined)check(token(p[k]),'Invalid cursor.');
    check(!(p.after&&p.before),'Use after or before separately.');
    if(p.order!==undefined)check(['asc','desc'].includes(p.order),'Use asc or desc.');
    if(p.service_account_id!==undefined)check(id(p.service_account_id));
    if(name==='admin.audit.list'){
        const t=p.effective_at;
        check(obj(t)&&Object.keys(t).length===2&&time(t.gte)&&count(t.lt)&&t.lt>t.gte&&t.lt-t.gte<=31*86400,
            'Use an explicit effective_at {gte,lt} interval of at most 31 days per local audit read.');
        for(const k of ['project_ids','event_types','actor_ids','actor_emails','resource_ids'])if(p[k]!==undefined)
            check(distinct(p[k],token)&&p[k].length>0,'Expected distinct audit filters.');
        if(p.tenant_only!==undefined)check(typeof p.tenant_only==='boolean');
    }
    if(name==='vectorstores.batches.create'){
        const direct=p.file_ids!==undefined;
        check(direct!==(p.files!==undefined),'Use either file_ids or files.');
        const ids=direct?p.file_ids:p.files?.map?.(r=>r?.file_id);
        check(distinct(ids)&&ids.length>0&&ids.length<=2000,'Use 1–2000 distinct file IDs.');
        if(!direct)check(p.attributes===undefined&&p.chunking_strategy===undefined&&p.files.every(r=>obj(r)&&
            Object.keys(r).every(k=>['file_id','chunking_strategy','attributes'].includes(k))&&
            (r.attributes===undefined||attributes(r.attributes))&&(r.chunking_strategy===undefined||chunking(r.chunking_strategy))));
        if(p.attributes!==undefined)check(attributes(p.attributes));
        if(p.chunking_strategy!==undefined)check(chunking(p.chunking_strategy));
    }
    if(name==='vectorstores.files.update')check(attributes(p.attributes),'Use attributes with up to 16 keys or null.');
}

const access=new Set(['standard','daybreak_blue','daybreak_red','organization_managed']);
const spend=(x,scope)=>x.object===scope+'.spend_alert'&&count(x.threshold_amount)&&x.currency==='USD'&&
    x.interval==='month'&&x.notification_channel?.type==='email'&&all(x.notification_channel.recipients,text);
const store=x=>time(x.created_at)&&(x.name===null||typeof x.name==='string')&&(x.metadata===null||obj(x.metadata));
const note=x=>text(x.path)&&count(x.revision)&&time(x.created_at)&&time(x.updated_at)&&x.created_at<=x.updated_at;
const webhook=x=>x.object==='webhook_endpoint'&&time(x.created_at)&&text(x.name)&&https(x.url)&&
    distinct(x.event_types,text)&&(x.signing_secret_hint===null||typeof x.signing_secret_hint==='string')&&
    (x.updated_at==null||time(x.updated_at)&&x.updated_at>=x.created_at)&&!Object.hasOwn(x,'signing_secret');
const provider=x=>x.object==='organization.workload_identity_provider'&&x.type==='oidc'&&text(x.name)&&https(x.issuer)&&
    text(x.audience)&&typeof x.enabled==='boolean'&&time(x.created_at)&&time(x.updated_at)&&x.updated_at>=x.created_at&&
    (x.verification?.type==='discovery'&&(x.verification.discovery_url===null||https(x.verification.discovery_url))||
    x.verification?.type==='uploaded_jwks'&&obj(x.verification.jwks))&&
    all(x.attribute_transformations,t=>text(t?.attribute)&&text(t.expression))&&(x.description===null||typeof x.description==='string');
const rule=(x,owner,p)=>x.object==='organization.workload_identity_federation_rule'&&x.workload_identity_provider_id===owner&&
    id(x.project_id)&&id(x.service_account_id)&&same(x.service_account_id,p.service_account_id)&&typeof x.enabled==='boolean'&&
    (x.permissions?.type==='service_account_default'||x.permissions?.type==='restricted'&&distinct(x.permissions.scopes,text))&&
    obj(x.attribute_matchers)&&Object.entries(x.attribute_matchers).every(([k,v])=>text(k)&&
        (typeof v==='string'||typeof v==='boolean'||Number.isFinite(v)))&&[x.name,x.description].every(v=>v===null||typeof v==='string')&&time(x.created_at)&&time(x.updated_at)&&x.updated_at>=x.created_at;
const scopeIds=(x,field,expected)=>x[field]===undefined||x[field]===expected;
function resource(name,x,owner,p){
    if(!obj(x)||!id(x.id))return false;
    switch(name){
        case 'historystores':case 'memorystores':return store(x);
        case 'historystores.sessions':return x.object==='agent.session'&&time(x.created_at)&&time(x.last_active_at)&&
            x.last_active_at>=x.created_at&&['idle','in_progress','requires_action','failed','budget_reached'].includes(x.status)&&
            scopeIds(x,'history_store_id',owner)&&Array.isArray(x.agent?.tools)&&x.agent.tools.some(t=>t?.type==='history'&&t.store_id===owner);
        case 'memorystores.notes':return note(x)&&scopeIds(x,'store_id',owner);
        case 'admin.projects.spendalerts':return spend(x,'project')&&scopeIds(x,'project_id',owner);
        case 'admin.organization.spendalerts':return spend(x,'organization')&&x.project_id==null;
        case 'admin.organization.webhooks':return webhook(x)&&Object.hasOwn(x,'updated_at')&&x.project_id==null;
        case 'webhooks':return webhook(x);
        case 'admin.identity.providers':return provider(x);
        case 'admin.identity.rules':return rule(x,owner,p);
        case 'admin.audit':return text(x.type)&&time(x.effective_at)&&x.effective_at>=p.effective_at.gte&&x.effective_at<p.effective_at.lt&&
            (!p.project_ids||p.project_ids.includes(x.project?.id))&&(!p.event_types||p.event_types.includes(x.type));
        default:return false;
    }
}
export function verifyExpanded(action,ident,p,x,receipt){
    check(obj(x));
    const name=action.split('.').slice(0,-1).join('.');
    if(action.endsWith('.list')){
        const paged=['historystores','memorystores','historystores.sessions'].includes(name);
        check(x.object===(paged?'page':'list')&&Array.isArray(x.data));
        if(action.endsWith('.events.list')){
            check(distinct(x.data,text));
            return {state:'complete',hasMore:false};
        }
        check(typeof x.has_more==='boolean'&&x.data.length<=(p.limit??100)&&(!x.has_more||x.data.length>0));
        check(x.data.every(row=>resource(name,row,ident,p)&&
            (name!=='webhooks'||scopeIds(row,'project_id',receipt.projectId)))&&distinct(x.data.map(r=>r.id)));
        if(p.order&&x.data.some((r,i)=>i>0&&(p.order==='asc'?r.created_at<x.data[i-1].created_at:r.created_at>x.data[i-1].created_at)))
            throw Error('List order conflict.');
        if(paged){
            check(x.has_more?token(x.next)&&x.next!==p.page:x.next===null);
            return {state:x.has_more?'more':'complete',hasMore:x.has_more,...(x.has_more?{nextPage:x.next,requestKey:'page'}:{})};
        }
        for(const [field,n] of [['first_id',0],['last_id',-1]]){
            if(name==='admin.audit'&&x[field]===undefined)continue;
            check(x[field]===(x.data.at(n)?.id??null));
        }
        check(!x.data.some(row=>row.id===p.after||row.id===p.before));
        return {state:x.has_more?'more':'complete',hasMore:x.has_more,...(x.has_more?
            {nextPage:x.data.at(p.before?0:-1).id,requestKey:p.before?'before':'after'}:{})};
    }
    if(action.endsWith('.retrieve')&&ident)check(x.id===ident,'Detail ID does not match.');
    switch(action){
        case 'admin.organization.keyexpiry.retrieve':
            check(x.object==='organization.api_key_expiry_policy'&&(x.max_expiry_seconds===null||count(x.max_expiry_seconds)));break;
        case 'admin.organization.keys.retrieve':
            check(x.object==='organization.api_key_settings'&&(x.creation===null||['user_owned_project_keys','service_account_keys']
                .every(k=>typeof x.creation?.[k]?.allowed==='boolean')));break;
        case 'admin.organization.retention.retrieve':
            check(x.object==='organization.data_retention'&&retentionTypes.has(x.type)&&!['none','organization_default'].includes(x.type));break;
        case 'admin.organization.tier.retrieve':
            check(x.object==='organization.service_tier_settings'&&(x.enabled_tiers==='all'||distinct(x.enabled_tiers,
                v=>['flex','fast','ultrafast'].includes(v))));break;
        case 'admin.projects.retrieve':
            check(x.object==='organization.project'&&time(x.created_at)&&(x.archived_at==null||time(x.archived_at))&&
                (x.access_programs===undefined||access.has(x.access_programs?.cyber)));
            receipt.projectAccess={projectId:ident,configuration:x.access_programs?.cyber??'unverified',
                organizationManaged:x.access_programs?.cyber==='organization_managed',permission:'unverified',
                modelVisibility:'unverified',generation:'unverified',active:x.archived_at!=null||x.status==='archived'?false:x.status==='active'?true:null};
            break;
        case 'safety.alerts.retrieve':
            check(x.object==='safety.alert'&&time(x.created_at)&&id(x.request_id)&&id(x.response_id)&&text(x.model)&&
                typeof x.request_paused==='boolean'&&['potentially_unintended_data_transfer','potentially_unintended_data_access',
                    'potentially_unintended_destructive_activity','other'].includes(x.error_type)&&(x.reason===null||typeof x.reason==='string'));break;
        case 'safety.cases.retrieve':
            check(x.object==='safety.case'&&time(x.created_at)&&text(x.entity_identifier)&&(x.reason===null||typeof x.reason==='string')&&
                ['warning','deactivation'].includes(x.notice?.type));break;
        case 'memorystores.notes.retrieve':
            check(resource(name,x,p.store_id,p)&&typeof x.content==='string');
            receipt.note={storeId:p.store_id,noteId:ident,revision:x.revision,readByModel:'unverified'};break;
        case 'vectorstores.batches.create':case 'vectorstores.batches.cancel':{
            const create=action.endsWith('.create'),fc=x.file_counts;
            receipt.batchType=batchType(x.object);
            check(id(x.id)&&receipt.batchType&&time(x.created_at)&&
                (create?x.vector_store_id===ident:x.id===ident&&x.vector_store_id===p.vector_store_id)&&
                ['in_progress','completed','cancelled','failed'].includes(x.status)&&obj(fc)&&
                ['in_progress','completed','cancelled','failed','total'].every(k=>count(fc[k]))&&
                fc.in_progress+fc.completed+fc.cancelled+fc.failed===fc.total&&
                (!create||fc.total===(p.file_ids??p.files).length)&&
                (x.status==='in_progress'||!fc.in_progress));
            receipt.resourceId=x.id;
            receipt.resourceStatus=x.status;
            receipt.indexing={storeId:x.vector_store_id,files:fc.total,usable:'unverified',counts:fc};
            if(!create)receipt.indexing.cancellation=x.status==='cancelled'?'confirmed':'unconfirmed';
            if((create&&(fc.failed||fc.cancelled||x.status==='failed'||x.status==='cancelled'))||!create&&x.status!=='cancelled')
                process.exitCode=1;
            break;
        }
        case 'vectorstores.files.update':
            check(x.object==='vector_store.file'&&x.vector_store_id===p.vector_store_id&&x.id===ident&&
                time(x.created_at)&&count(x.usage_bytes)&&['in_progress','completed','cancelled','failed'].includes(x.status)&&
                isDeepStrictEqual(p.attributes,x.attributes)&&(x.last_error===null||obj(x.last_error)));
            receipt.attributeUpdate='matched';break;
        case 'vectorstores.files.content':
            check(x.object==='vector_store.file_content.page'&&all(x.data,r=>obj(r)&&text(r.type)&&
                (r.type!=='text'||typeof r.text==='string'))&&typeof x.has_more==='boolean'&&
                (x.has_more?token(x.next_page):x.next_page===null));
            receipt.indexedContent={storeId:p.vector_store_id,fileId:ident,scope:'request-only',usable:'unverified'};
            return {state:x.has_more?'cursor-unavailable':'complete',hasMore:x.has_more,
                ...(x.has_more?{reason:'SDK has no page parameter for this endpoint'}:{})};
        default:check(resource(name,x,p.project_id??p.workload_identity_provider_id,p)&&
            (name!=='webhooks'||scopeIds(x,'project_id',receipt.projectId)));
    }
}
