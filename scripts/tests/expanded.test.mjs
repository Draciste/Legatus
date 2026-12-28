import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {run} from './invoke-fixture.mjs';
import {extendedRoutes} from '../openai-expanded.mjs';
import {retentionPlan} from '../openai-retention.mjs';

const project='proj_test';
const store={id:'hs_test',created_at:1,name:null,metadata:null};
const note={id:'note_1',created_at:1,updated_at:3,path:'něco/🪺',revision:3};
const spend={id:'al_1',object:'project.spend_alert',threshold_amount:30,interval:'month',currency:'USD',
    notification_channel:{type:'email',recipients:['user@example.org']}};
const hook={object:'webhook_endpoint',id:'hook_a',name:'test',created_at:1,updated_at:2,
    url:'https://example.org/hook',event_types:['response.completed'],signing_secret_hint:null};
const provider={id:'wid_a',object:'organization.workload_identity_provider',issuer:'https://example.org',
    type:'oidc',name:'example',verification:{type:'discovery',discovery_url:null},enabled:true,
    audience:'chan',attribute_transformations:[],created_at:1,updated_at:2,description:null};
const rule={object:'organization.workload_identity_federation_rule',workload_identity_provider_id:provider.id,
    id:'fed_a',project_id:project,service_account_id:'svc_a',permissions:{type:'restricted',scopes:['read']},
    enabled:true,attribute_matchers:{},created_at:1,updated_at:1,name:null,description:null};
const batch={id:'b_1',object:'vector_store.file_batch',vector_store_id:'vs_1',created_at:1,status:'in_progress',
    file_counts:{total:1,in_progress:1,completed:0,cancelled:0,failed:0}};
const list=v=>({object:'list',data:[v],first_id:v.id,last_id:v.id,has_more:false});
const page=v=>({object:'page',data:[v],next:null,has_more:false});
const session={id:'ses_1',object:'agent.session',created_at:1,last_active_at:2,status:'idle',agent:{tools:[{type:'history',store_id:store.id}]}};
const cases=[
    ['historystores.sessions.list',store.id,{},page(session),{...page(session),data:[{...session,agent:{tools:[{type:'history',store_id:'hs_B'}]}}]}],
    ['memorystores.notes.list','mem_1',{},list(note),list({...note,revision:0.5})],
    ['memorystores.notes.retrieve',note.id,{store_id:'mem_1'},{...note,content:'čaj'},{...note,content:'čaj',store_id:'mem_2'}],
    ['admin.organization.keyexpiry.retrieve',null,{},{object:'organization.api_key_expiry_policy',max_expiry_seconds:null},{max_expiry_seconds:-1}],
    ['admin.organization.keys.retrieve',null,{},{object:'organization.api_key_settings',creation:null},{creation:{}}],
    ['admin.organization.retention.retrieve',null,{},{object:'organization.data_retention',type:'zero_data_retention'},{type:'organization_default'}],
    ['admin.organization.tier.retrieve',null,{},{object:'organization.service_tier_settings',enabled_tiers:['flex','fast']},{enabled_tiers:['promotional']}],
    ['admin.audit.list',null,{effective_at:{gte:20,lt:30}},list({id:'ev_1',type:'mode',effective_at:29}),list({id:'ev_1',type:'mode',effective_at:30})],
    ['admin.projects.retrieve',project,{},{object:'organization.project',id:project,access_programs:{cyber:'organization_managed'},created_at:1},{access_programs:{cyber:'on'}}],
    ['safety.alerts.retrieve','safe_1',{},{object:'safety.alert',id:'safe_1',created_at:1,model:'fixture',request_id:'req_a',response_id:'resp_a',
        error_type:'other',reason:null,request_paused:true},{request_paused:1}],
    ['safety.cases.retrieve','case_1',{},{object:'safety.case',id:'case_1',created_at:1,entity_identifier:'user',notice:{type:'warning'},reason:null},{notice:null}],
    ['vectorstores.batches.create','vs_1',{file_ids:['file_a']},batch,{vector_store_id:'vs_2'}],
    ['vectorstores.batches.cancel','b_1',{vector_store_id:'vs_1'},{...batch,status:'cancelled',file_counts:{...batch.file_counts,in_progress:0,cancelled:1}},batch],
    ['vectorstores.files.update','file_a',{vector_store_id:'vs_1',attributes:{a:1}},
        {id:'file_a',object:'vector_store.file',created_at:1,usage_bytes:0,status:'completed',last_error:null,vector_store_id:'vs_1',attributes:{a:1}},
        {attributes:{a:'1'}}],
    ['vectorstores.files.content','file_a',{vector_store_id:'vs_1'},{object:'vector_store.file_content.page',data:[{type:'text',text:'Hi'}],has_more:false,next_page:null},{has_more:true}]
];
for(const type of ['history','memory']){
    cases.push([type+'stores.list',null,{},page(store),{has_more:true}],[type+'stores.retrieve',store.id,{},store,{id:'hs_2'}]);
}
for(const [prefix,x,parent,request,bad] of [
    ['admin.projects.spendalerts',spend,project,{project_id:project},{project_id:'proj_2'}],
    ['admin.organization.spendalerts',{...spend,object:'organization.spend_alert'},null,{},{currency:'EUR'}],
    ['admin.organization.webhooks',hook,null,{},{project_id:project}],
    ['webhooks',hook,null,{},{signing_secret:'no'}],
    ['admin.identity.providers',provider,null,{},{verification:{}}],
    ['admin.identity.rules',rule,provider.id,{workload_identity_provider_id:provider.id},{workload_identity_provider_id:'other'}]
]){
    cases.push([prefix+'.list',parent,{},list(x),list({...x,...bad})],[prefix+'.retrieve',x.id,request,x,bad]);
    if(prefix.endsWith('webhooks'))cases.push([prefix+'.events.list',null,{},{object:'list',data:['event']},{data:['evt','evt']}]);
}
const respond=(x,org='org-1')=>Response.json(x,{headers:{'openai-organization':org,'openai-project':project}});
test('Project, account and memory operations reject conflicting scope or state at the SDK boundary',async()=>{
    assert.deepEqual(cases.map(([name])=>name).sort(),[...extendedRoutes.keys()].filter(k=>k!=='skills.content.retrieve').sort());
    for(const [name,id,request,good,bad] of cases){
        const pass=await run(name,request,id?{id}:{},respond(good));
        assert.equal(pass.exit,0,name+' '+JSON.stringify(pass.records));
        assert.equal(pass.calls.length,1,name);
        assert.equal(pass.receipt.credentialRoute,name.startsWith('admin.')?'openai-admin-api-key':'openai-project-api-key');
        if(name==='admin.projects.retrieve')assert.equal(pass.receipt.projectAccess.generation,'unverified');
        const fail=await run(name,request,id?{id}:{},respond({...good,...bad}));
        assert.equal(fail.calls.length,1,name);
        assert.equal(fail.exit,1,name);
    }
});
test('Store continuations, vector indexing inputs and inherited policy have separate evidence',async()=>{
    const args={id:project};
    const settings=await run('admin.projects.retention.retrieve',{},args,respond({object:'project.data_retention',type:'organization_default'}));
    for(const org of ['org-1','org-B','???']){
        const inherited=await run('admin.organization.retention.retrieve',{},{},respond({object:'organization.data_retention',type:'zero_data_retention'},org));
        const plan=retentionPlan({projectId:project,projectSettings:settings,organizationSettings:inherited,organizationId:'org-1'});
        assert.equal(plan.policy,org==='org-1'?'zero_data_retention':'unknown');
    }
    const partial={...page(store),has_more:true,next:'abc+'};
    const pass=await run('historystores.list',{page:'one'},{},partial);
    assert.equal(pass.receipt.pagination.nextPage,'abc+');
    assert.equal((await run('historystores.list',{page:'abc+'},{},partial)).exit,1);
    const files=[{file_id:'file_a',attributes:{version:2},chunking_strategy:{type:'static',static:{max_chunk_size_tokens:120,chunk_overlap_tokens:60}}}];
    const invoke=req=>run('vectorstores.batches.create',req,{id:'vs_1'},batch);
    assert.equal((await invoke({files})).receipt.indexing.usable,'unverified');
    for(const req of [{file_ids:[]},{files,file_ids:['file_a']},{file_ids:['a','a']},{files,attributes:{}},{files:[...files,...files]}])
        assert.equal((await invoke(req)).calls.length,0);
    files[0].chunking_strategy.static.chunk_overlap_tokens++;
    assert.equal((await invoke({files})).calls.length,0);
});
test('Safety notices and note content never appear in the operational checkpoint',async t=>{
    const folder=await mkdtemp(join(tmpdir(),'legatus-private-'));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    for(const [name,id,req,good] of cases.filter(([name])=>['safety.cases.retrieve','memorystores.notes.retrieve'].includes(name))){
        const checkpointPath=join(folder,name+'.jsonl');
        const result=await run(name,req,{id,checkpointPath},{...good,[name.startsWith('safety.')?'reason':'content']:'confidential detail'});
        assert.equal(result.exit,0);
        const log=await readFile(checkpointPath,'utf8');
        assert.ok(log.includes(name));assert.ok(!log.includes('confidential detail'));
    }
});

import {daybreakAccess} from '../openai-paired.mjs';

test('Project cyber configuration, program approval, model detail and attributed generation stay distinct',async()=>{
    const organization='org-1',model='gpt-6.3-astra',program='daybreak_blue',responseId='resp_case';
    const base={organization,model,project,program,defaultProject:false,responseId};
    const observations=['organization','project'].map(kind=>({...base,kind,approval:'red',source:'organization-admin',
        allowed:true,checkedAt:new Date().toISOString()}));
    const read=async(cyber,status='active')=>run('admin.projects.retrieve',{},{id:project},
        respond({object:'organization.project',id:project,created_at:1,status,access_programs:{cyber}}));
    const modelDetail=await run('models.retrieve',{},{id:model},respond({object:'model',id:model,created:1,owned_by:'openai'}));
    const generation=await run('responses.retrieve',{},{id:responseId},respond({object:'response',id:responseId,model,
        status:'completed',access_programs:{cyber:program},output:[{type:'message',role:'assistant',id:'msg_a',
            status:'completed',content:[{type:'output_text',text:'Hi',annotations:[]}]}]}));
    for(const result of [generation,modelDetail])assert.equal(result.exit,0,JSON.stringify(result));
    const plan={...base,observations,projectSettings:await read('organization_managed'),modelDetail,generation};
    const state=change=>daybreakAccess({...plan,...change}).state;
    const pass=daybreakAccess(plan);
    assert.equal(pass.state,'reported-eligible',JSON.stringify(pass));
    assert.equal(pass.defenseFactoryRun,'unverified');
    assert.equal(pass.generation,'matching-completion',JSON.stringify(generation.receipt));
    assert.equal(pass.dispatch,false);
    assert.equal(state({projectSettings:await read('daybreak_blue')}),'blocked');
    assert.equal(state({projectSettings:await read('daybreak_red','archived')}),'blocked');
    assert.equal(state({projectSettings:await read('daybreak_red',null)}),'unknown');
    assert.equal(state({observations:observations.slice(1)}),'unknown');
    assert.equal(state({observations:[...observations,...[true,false].map(allowed=>({...observations[0],source:'models.retrieve',kind:'visibility',allowed}))]}),'unknown');
    for(const mutate of [x=>x.receipt.projectId='proj_foreign',x=>x.data.output=[],x=>x.data.access_programs.cyber='standard',
        x=>x.data.id='resp_other',x=>x.receipt.headerObservedAt='2020-01-01T00:00:00Z']){
        const copy=structuredClone(generation);mutate(copy);
        assert.equal(daybreakAccess({...plan,generation:copy}).generation,'unverified');
    }
});

import {createHmac} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {buildClient} from '../openai-agents.mjs';
import {reconcile,projectClient} from '../openai-recovery.mjs';

test('Signed deliveries bind project or organization endpoint, prior state, replay, and current API result',async t=>{
    const temp=await mkdtemp(join(tmpdir(),'leg-hook-'));
    const secret=Buffer.from('local-fixture');
    for(const [k,v] of Object.entries({LEGATUS_WEBHOOK_ENDPOINT_ID:hook.id,OPENAI_WEBHOOK_SECRET:'whsec_'+secret.toString('base64')})){
        const old=process.env[k];process.env[k]=v;
        t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
    }
    t.after(()=>rm(temp,{recursive:true,force:true}));
    const stamp=String(Math.floor(Date.now()/1000)),id='resp_case',state={object:'response',id,status:'in_progress'};
    const before=await run('responses.retrieve',{},{id},respond(state));
    before.receipt.headerObservedAt=new Date((Number(stamp)-5)*1000).toISOString();
    const current={...state,status:'completed',output:[{type:'message',role:'assistant',id:'msg_x',status:'completed',
        content:[{type:'output_text',text:'Hi',annotations:[]}]}]};
    let body=state,org='org-1',reads=0;
    const client=await buildClient('test',new URL('../agents-sdk/',import.meta.url),async()=>{reads++;return respond(body,org);});
    for(const scope of ['organization','project']){
        const dir=join(temp,scope);
        const config=await run(scope==='project'?'webhooks.retrieve':'admin.organization.webhooks.retrieve',{},{id:hook.id},respond(hook));
        assert.equal(config.exit,0);
        const payload=JSON.stringify({id:'evt_1',created_at:Number(stamp),object:'event',type:'response.completed',data:{id}});
        const signed=source=>({expectedId:id,payload:source,headers:{'webhook-id':'wh_1','webhook-timestamp':stamp,
            'webhook-signature':'v1,'+createHmac('sha256',secret).update(['wh_1',stamp,source].join('.')).digest('base64')}});
        const target={scope,organization:'org-1',type:'response.completed',eventId:'evt_1',configuration:config,id:hook.id,
            url:hook.url,observedUrl:hook.url,before};
        const start=(patch={},delivery=signed(payload))=>reconcile({project,delivery,target:{...target,...patch}},client,dir);
        const original=reads;
        for(const patch of [{id:'hook_B'},{organization:'org-2'},{observedUrl:hook.url+'/'},{url:hook.url+'?'},{type:'response.failed'},
            {eventId:'evt_2'},{scope:scope==='project'?'organization':'project'},{configuration:{...config,data:{...hook,event_types:['response.failed']}}},
            {configuration:{...config,data:{...hook,updated_at:Number(stamp)+1}}},{before:{...before,data:{...state,id:'resp_other'}}}])
            await assert.rejects(start(patch));
        await assert.rejects(start({},signed(payload.replace('"evt_1"','"evt_2"'))));
        assert.equal(reads,original);
        body=state;
        const pending=await start();
        assert.equal(pending.endpoint.current,'differs');
        assert.equal(pending.endpoint.transition,'unverified');
        body=current;org='org-2';await assert.rejects(start(),/read scope/);
        org='org-1';
        const done=await start(),again=await start({before:undefined});
        assert.equal(done.endpoint.transition,'observed');
        assert.equal(done.resultDelivery,'first-handoff');assert.equal(again.resultDelivery,'existing-handoff');
        assert.equal(again.endpoint.transition,'unverified');
        assert.equal(done.endpoint.recipientProcessing,'unverified');
        await assert.rejects(start({},signed(payload+' ')),e=>e.code==='HANDOFF_CONFLICT');
    }
});

import {workloadReview,compareControls} from '../openai-scope-review.mjs';

test('Workload pins are applied to the rotating SDK token and independently to dated provider reads',async t=>{
    const temp=await mkdtemp(join(tmpdir(),'leg-wif-'));
    t.after(()=>rm(temp,{recursive:true,force:true}));
    const file=join(temp,'claims.jwt'),now=Math.floor(Date.now()/1000);
    const claims={iss:provider.issuer,sub:'limited',exp:now+120,iat:now-1,aud:['other',provider.audience]};
    const env={LEGATUS_WIF_PROVIDER:provider.id,LEGATUS_WIF_ACCOUNT:rule.service_account_id,LEGATUS_WIF_PROJECT:project,
        LEGATUS_WIF_TOKEN_FILE:file,LEGATUS_WIF_ISSUER:provider.issuer,LEGATUS_WIF_AUDIENCE:provider.audience,
        LEGATUS_WIF_SUBJECT:claims.sub,OPENAI_API_KEY:'sk-unused-not-a-fallback'};
    const plan={organization:'org-1',project,issuer:provider.issuer,audience:provider.audience,subject:claims.sub,providerId:provider.id,
        serviceAccountId:rule.service_account_id,ruleId:rule.id,expectedPermissions:rule.permissions,expectedMatchers:rule.attribute_matchers,claims,
        provider:await run('admin.identity.providers.retrieve',{},{id:provider.id},respond(provider)),
        rule:await run('admin.identity.rules.retrieve',{workload_identity_provider_id:provider.id},{id:rule.id},respond(rule))};
    const result=workloadReview(plan);
    assert.equal(result.state,'configuration-matched');assert.equal(result.exchange,'unverified');
    for(const patch of [{enabled:false},{permissions:{type:'service_account_default'}},{attribute_matchers:{role:'test'}},
        {service_account_id:'svc_wrong'},{project_id:'proj_elsewhere'}])
        assert.equal(workloadReview({...plan,rule:{...plan.rule,data:{...rule,...patch}}}).state,'conflict');
    let tokens=0,api=0;
    const client=await projectClient(project,env,async(url,init)=>{
        if(new URL(url).hostname==='auth.openai.com'){
            tokens++;
            assert.equal(new Headers(init.headers).get('authorization'),null);
            return Response.json({access_token:'proof'+tokens,token_type:'Bearer',expires_in:1});
        }
        api++;
        assert.equal(new Headers(init.headers).get('authorization'),'Bearer proof'+api);
        assert.equal(new Headers(init.headers).get('openai-project'),project);
        return respond({object:'list',data:[]});
    });
    const set=async patch=>writeFile(file,'e30.'+Buffer.from(JSON.stringify({...claims,...patch})).toString('base64url')+'.fixture');
    await set({});await client.models.list();await new Promise(r=>setTimeout(r,1100));
    for(const change of [{iss:'https://other.invalid'},{aud:'other'},{aud:[provider.audience,0]},
        {sub:'admin'},{exp:now-1},{nbf:now+120},{iat:now+120}]){
        assert.equal(workloadReview({...plan,claims:{...claims,...change}}).state,'conflict');
        await set(change);
        await assert.rejects(client.models.list());
    }
    await set({aud:provider.audience});await client.models.list();
    assert.deepEqual([tokens,api],[2,2]);
    await assert.rejects(projectClient(project,{...env,LEGATUS_WIF_ISSUER:undefined}));
});

test('Configuration drift compares only pinned settings and distinguishes an absent read from a different value',async()=>{
    const expected={'admin.projects.retrieve':{'access_programs.cyber':'organization_managed'},
        'admin.projects.modelpermissions.retrieve':{mode:'allow_list',model_ids:['m1','m2']},
        'admin.organization.tier.retrieve':{enabled_tiers:['fast','flex']},'admin.projects.retention.retrieve':{type:'organization_default'}};
    const data=[{object:'organization.project',id:project,created_at:1,access_programs:{cyber:'organization_managed'}},
        {object:'project.model_permissions',mode:'allow_list',model_ids:['m2','m1']},
        {object:'organization.service_tier_settings',enabled_tiers:['flex','fast']},
        {object:'project.data_retention',type:'organization_default'}];
    const observed={};
    for(const [i,name] of Object.keys(expected).entries()){
        observed[name]=await run(name,{},i===2?{}:{id:project},respond(data[i]));
        assert.equal(observed[name].exit,0);
    }
    const plan={project,organization:'org-1',expected,observed};
    const inspect=async x=>(await compareControls({...plan,...x})).state;
    assert.equal(await inspect({}),'matched',JSON.stringify(await compareControls(plan)));
    assert.equal(await inspect({observed:{}}),'unknown');
    assert.equal(await inspect({project:'proj_b'}),'unknown');
    observed['admin.projects.modelpermissions.retrieve'].data.mode='deny_list';
    assert.equal(await inspect({}),'drift');
    observed['admin.projects.modelpermissions.retrieve'].data.model_ids='invalid';
    assert.equal(await inspect({}),'unknown');
    await assert.rejects(compareControls({...plan,expected:{'admin.projects.retrieve':{name:'not-in-scope'}}}));
});
