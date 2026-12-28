import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fundingReview, balanceCapabilities } from '../openai-funding.mjs';
import { estimateWork, discover, compactCatalog } from '../openai-workbench.mjs';
import { trackResponseContent, responseOutputIssue, responseOutputKinds } from '../openai-stream-integrity.mjs';
import { responseUsageIssue } from '../openai-response-usage.mjs';
import { compareJsonArguments } from '../openai-json.mjs';
import { implemented } from '../test-qualification.mjs';
import { transcriptMatches } from '../openai-agents.mjs';
import { needsRefresh, offerFreshness } from '../update/cli.mjs';
import { schedule } from '../update/schedule.mjs';

// Observe decisive values outside their test callbacks. A passing name or
// a callback returning early cannot replace the observations in a full run.
const observations = [];
if (process.env.QUALIFICATION_DIGEST) test.after(() => {
    assert.deepEqual(observations,['funding:unknown:null','citation:false','citation:true','citation:true']);
});

const at = '2026-03-29T03:00:00+02:00', now = Date.parse(at);
const scope = { organization:'org-demo', project:'demo' };
const field = { label:'Remaining credit', value:'$12.50', currency:'USD' };
const panel = { loaded:true, organization:scope.organization, organizationAfter:scope.organization,
    checkedAt:at, fields:[{...field,label:'Spend',value:'$100'},field] };
const review = extra => fundingReview({scope,workload:'platform',estimatedAmount:5,unit:'USD',...extra}, now);

test('panel selection preserves sign and rejects mixed accounts, stale data and ambiguous labels', () => {
    for (const [label,value,amount] of [['Remaining credit','$12.50',12.5],['Zbývající kredit','12,50\u00a0US$',12.5],
        ['Zbývající kredit','0,00 USD',0],['Remaining credit','−$1.23',-1.23],['Remaining credit','$1,234.50',1234.5]]) {
        const {organizationBalance:b} = review({panel:{...panel,fields:[panel.fields[0],{...field,label,value}]}});
        assert.deepEqual([b.state,b.remaining,b.freePortion],['observed',amount,null]);
    }
    for (const bad of [{organizationAfter:'different'}, {loaded:false}, {checkedAt:'2026-03-29T00:55:00Z'},
        {dataAsOf:'2025-02-29T01:00:00Z'}, {fields:[]}, {fields:[field,field]}, {fields:[panel.fields[0]]},
        {fields:[{...field,value:'$12,50'}]}, {fields:[{...field,currency:'EUR'}]}, {fields:[{...field,value:'$5 plus $6'}]}]) {
        const b = review({panel:{...panel,...bad}}).organizationBalance;
        assert.deepEqual([b.state,b.remaining],['unknown',null]);
        assert.ok(b.panelIssue);
    }
});

test('credit failure evidence stays scoped and independent estimates never certify a grant', () => {
    const row = {kind:'platform-balance',scopeId:scope.organization,source:'billing',evidence:'observed',
        remaining:12,unit:'USD',available:true,checkedAt:at,validUntil:'2026-03-29T01:01:00Z'};
    const conflict = review({observations:[row,{...row,remaining:null,outcome:'credit_balance_exhausted'}]});
    observations.push('funding:'+conflict.organizationBalance.state+':'+conflict.observations[0].estimateFits);
    assert.equal(conflict.organizationBalance.state,'unknown');
    assert.equal(conflict.observations[0].estimateFits,null);
    assert.equal(review({observations:[row],panel}).organizationBalance.state,'unknown');
    for (const override of [{scopeId:'other'}, {checkedAt:'2026-03-29T00:59:59Z'}]) {
        const b = review({observations:[row,{...row,...override,remaining:0,available:false,outcome:'credit_balance_exhausted'}]});
        assert.equal(b.organizationBalance.remaining,12);
    }
    const estimate = review({observations:[{...row,evidence:'estimated'}]});
    assert.equal(estimate.organizationBalance.state,'estimated');
    assert.equal(estimate.observations[0].estimateFits,null);
    assert.equal(review({observations:[{...row,outcome:'rate_limit_exceeded'}]}).organizationBalance.remaining,12);
    assert.equal(review({}).organizationBalance.remaining,null);
    assert.throws(() => review({observations:[{...row,outcome:'insufficient_workspace_credits'}]}));
});

test('capability discovery handles upgrades and downgrades without granting permission or executing', () => {
    const props = {organization:{type:'string'},currency:{type:'string'},remaining:{type:'number'},asOf:{type:'string',format:'date-time'}};
    const reader = {surface:'plugin',version:'2.0',name:'read_organization_api_credit_balance',
        annotations:{readOnlyHint:true},outputSchema:{type:'object',properties:props,required:Object.keys(props)}};
    assert.deepEqual(balanceCapabilities([{...reader,outputSchema:{type:'object',properties:props}}]).candidates,[]);
    const others = ['costs','benefits','remaining_tokens','workspace_credits'].map(name=>({...reader,name}));
    for (const entries of [others,[{...reader,method:'POST'}],[{...reader,annotations:{}}],
        [{...reader,outputSchema:{type:'object',properties:{...props,asOf:undefined}}}],[]])
        assert.deepEqual(balanceCapabilities(entries).candidates,[]);
    const check = review({capabilities:[reader,...others]});
    assert.equal(check.capabilities.candidates.length,1);
    assert.equal(check.capabilities.automaticInvocation,false);
    assert.equal(check.organizationBalance.state,'unknown');
    assert.equal(review({capabilities:others}).capabilities.candidates.length,0);
});

test('terminal output distinguishes actionable, pending, verified and invisible responses', () => {
    const kinds = item => responseOutputKinds({status:'completed',output:[item]});
    const tool = {type:'mcp_list_tools',id:'mcp_test',server_label:'test',tools:[]};
    assert.deepEqual(kinds(tool),['structured']);
    assert.deepEqual(kinds({...tool,status:'completed',tools:[{}]}),['tool-unverified']);
    assert.deepEqual(kinds({...tool,error:'fail'}),['tool-failed']);
    assert.deepEqual(kinds({type:'computer_call',status:'completed'}),['tool-call']);
    assert.deepEqual(kinds({type:'mcp_call',status:'in_progress'}),['tool-pending']);
    assert.deepEqual(kinds({type:'image_generation_call',status:'completed',id:'ig',result:'bm90YW5pbWFnZQ=='}),['tool-unverified']);
    for (const [text,kind] of [['\u200B\u2060','empty'],['日本 👩‍💻','text']])
        assert.deepEqual(kinds({type:'message',content:[{type:'output_text',text}]}),[kind]);
});

test('announced citations must belong to the same part and remain present at completion', () => {
    const a = {type:'url_citation',title:'source',start_index:0,end_index:2,url:'https://example.test/a'};
    const item = annotations => ({id:'msg_x',role:'assistant',type:'message',status:'completed',
        content:[{type:'output_text',text:'Hi',annotations}]});
    for (const annotations of [[a],[],[{...a,url:'https://example.test/b'}]]) {
        const trace = trackResponseContent();
        trace.observe({type:'response.output_text.annotation.added',output_index:0,content_index:0,annotation_index:0,item_id:'msg_x',annotation:a});
        trace.observe({type:'response.output_item.done',output_index:0,item:item(annotations)});
        const result = trace.verify({status:'completed',output:[item(annotations)]});
        observations.push('citation:'+(result.state === 'mismatch'));
        assert.equal(result.state === 'mismatch',annotations[0] !== a);
    }
    assert.equal(responseOutputIssue({status:'completed',output:[item([a])]}), undefined);
    for (const bad of [{title:''},{end_index:3},{url:'not-a-url'},{start_index:2},{type:'unknown'}])
        assert.ok(responseOutputIssue({status:'completed',output:[item([{...a,...bad}])]}));
});

test('rate evidence follows pinned HTTP operations and rejects impossible cache forecasts', () => {
    const plan = (forecast,capacity) => estimateWork({model:'fixture',mode:'standard',scope,
        forecast:{inputTokens:10,outputTokens:20,...forecast},capacity});
    for (const bad of [-1,11,0.5,'1',null]) assert.notEqual(plan({cachedInputTokens:bad}).planValidation,'valid');
    assert.equal(plan({cachedInputTokens:0}).planValidation,'valid');
    const routes = JSON.parse(readFileSync(new URL('./http-routes.json',import.meta.url),'utf8'));
    for (const [sourceAction,line] of Object.entries(routes)) {
        const method = line.split(' ')[0];
        const from = sourceMethod => plan({},{sourceAction,sourceMethod,scopeConfirmed:true}).capacityEvidence;
        assert.ok(!from(method).methodConflict,sourceAction);
        assert.equal(from(method === 'POST' ? 'GET' : 'POST').methodConflict,true,sourceAction);
    }
    assert.ok(responseUsageIssue({input_tokens:2,output_tokens:1,total_tokens:3,output_tokens_details:{audio_tokens:2}}));
});

test('localized discovery separates local inspection, remote work and prohibitions', () => {
    const catalog = compactCatalog();
    assert.equal(catalog.find(m => m.action === 'funding').mcp,'review_funding');
    assert.equal(catalog.find(m => m.action === 'files.delete').mutatesRemoteState,true);
    for (const [query,action] of [['spočítej tokeny','responses.inputtokens'],['seznam úloh','jobs'],
        ['Načti informace o existujícím souboru','files.retrieve'],['resume automation','automations.resume'],
        ['check for updates','update.check'],['review_funding','funding'],['stav instalace','update.status'],
        ['ověřit stav úlohy','jobs'],['suspend automation','automations.pause']])
        assert.equal(discover(query.normalize('NFD')).matches[0]?.action,action,query);
    assert.deepEqual(discover('nech soubor být').matches,[]);
    for (const query of ['Do not cancel my batch','Nemaž soubor','nezkoušej smazat soubor','please refrain from this: delete files',
        'it is forbidden to delete files','explain how to delete files','„delete files“','don’t delete this session'])
        assert.ok(!discover(query).matches.some(m => m.mutatesRemoteState || m.startsRemoteWork),query);
});

test('cache timing, plist characters and extreme exponents preserve meaningful boundaries', () => {
    const ok = {at:now,checked:now};
    const due = extra => needsRefresh({release:{...ok,...extra},dependencies:ok,platform:{...ok,funding:ok}},now);
    assert.equal(due({retryAt:now+60000}),false);
    for (const retryAt of ['1',now+8*86400000,now-1,Infinity]) assert.equal(due({retryAt}),true);
    for (const suffix of ['\u0001','\ud800','\ufffe']) assert.throws(()=>schedule({root:'a'+suffix},'darwin'));
    assert.equal(compareJsonArguments('1e9007199254740993','1e9007199254740992'),'mismatch');
    assert.equal(compareJsonArguments('10e9007199254740992','1e9007199254740993'),'verified');
});

test('credit decisions use the time of the balance and not the time the panel was opened', () => {
    const row = {kind:'platform-balance',scopeId:scope.organization,source:'billing',evidence:'observed',
        remaining:2,unit:'USD',available:true,checkedAt:'2026-03-29T00:59:30Z',validUntil:'2026-03-29T01:01:00Z'};
    const fresh = time => review({observations:[row],panel:{...panel,dataAsOf:time}}).organizationBalance;
    assert.equal(fresh('2026-03-29T00:59:29Z').remaining,2);
    assert.equal(fresh('2026-03-29T00:59:30Z').state,'unknown');
    assert.equal(fresh('2026-03-29T00:59:31Z').remaining,12.5);
    for (const evidence of ['observed','estimated']) {
        const a = {...row,evidence}, b = {...a,grantId:'stray',remaining:12};
        for (const observations of [[a,b],[b,a]]) {
            const result = review({observations});
            assert.equal(result.organizationBalance.remaining,null);
            assert.ok(result.observations.every(r=>r.estimateFits !== true));
        }
    }
});

test('confirmed text cannot clear malformed tool output or an unresolved call', () => {
    const corpus = JSON.parse(readFileSync(new URL('./output-contracts.json',import.meta.url),'utf8'));
    assert.equal(corpus.length,62);
    for (const [item,expected] of corpus) {
        const response = {status:'completed',output:[item]};
        assert.equal(responseOutputIssue(response),undefined,item.type);
        assert.deepEqual(responseOutputKinds(response),[expected],item.type);
    }
    const msg = {type:'message',role:'assistant',id:'msg',status:'completed',content:[{type:'output_text',text:'Hi'}]};
    const base = {id:'item',call_id:'call',status:'completed'};
    const run = item => responseOutputKinds({status:'completed',output:[msg,item]});
    const tool = {...base,type:'mcp_call',name:'read',arguments:'{}',server_label:'test',output:'ok'};
    assert.deepEqual(run(tool),['text','structured']);
    for (const field of ['name','server_label','id','output','arguments','status']) {
        const missing = {...tool}; delete missing[field];
        assert.deepEqual(run(missing),['text','tool-unverified']);
    }
    const shell = n => run({...base,type:'shell_call_output',output:[{stdout:'',stderr:'',outcome:{type:'exit',exit_code:n}}]});
    assert.deepEqual(shell(0),['text','structured']);
    assert.deepEqual(shell(1),['text','tool-failed']);
    assert.deepEqual(shell('no'),['text','tool-unverified']);
    for (const item of [
        {type:'computer_call_output',output:2},{type:'function_call_output',output:7},
        {type:'function_call_output',output:'valid',id:undefined},{type:'function_call_output',output:'valid',call_id:undefined},
        {type:'file_search_call',queries:['a'],results:[{text:false}]},
        {type:'file_search_call',queries:['a'],results:[{text:'yes',score:'1'}]},
        {type:'mcp_approval_response',approval_request_id:'r',approve:1}
    ]) assert.deepEqual(run({...base,...item}),['text','tool-unverified']);
    for (const change of [{error:{}},{status:undefined}]) assert.ok(responseOutputIssue({status:'completed',output:[{...msg,...change}]}));
    for (const [text,kind] of [['\u2800','empty'],['\u200B','empty'],['\u0301','empty'],['👩‍💻','text'],['e\u0301','text'],['⠁','text']])
        assert.deepEqual(responseOutputKinds({output:[{...msg,content:[{type:'output_text',text}]}]}),[kind]);
    const cite = end_index => responseOutputIssue({status:'completed',output:[{...msg,content:[{type:'output_text',text:'a🚀',
        annotations:[{type:'url_citation',url:'https://example.test/',start_index:0,end_index,title:'title'}]}]}]});
    assert.equal(cite(2),undefined);
    assert.equal(cite(3),'output-message-content');
});

test('closed stream evidence is immutable and a prefix cannot be replaced', () => {
    const start = {id:'id',type:'mcp_approval_response',approval_request_id:'a',approve:true};
    for (const approve of [false,true]) {
        const t = trackResponseContent({resumed:true});
        t.observe({type:'response.output_item.done',output_index:0,item:start});
        assert.equal(t.verify({status:'completed',output:[{...start,approve}]}).state,approve?'partial':'mismatch');
    }
    const part = {type:'output_text',text:'ab',annotations:[]};
    const message = {type:'message',id:'i',role:'assistant',content:[part]};
    for (const [op,change] of [['added',{text:'x'}],['done',{annotations:[{}]}]]) {
        const t = trackResponseContent();
        t.observe({type:'response.content_part.'+op,item_id:'i',output_index:0,content_index:0,part});
        assert.equal(t.verify({status:'completed',output:[{...message,content:[{...part,...change}]}]}).state,'mismatch');
    }
    for (const delta of [{store:true},{model:'model-B'}]) {
        const t=trackResponseContent();
        t.observe({type:'response.created',response:{model:'model-A',store:false}});
        assert.equal(t.verify({status:'completed',output:[],...delta}).state,'mismatch');
    }
});

test('intent syntax, segmented speech and measurement thresholds retain meaning', () => {
    for (const q of ['vyhni se pokynu zruš dávku','nemáš povoleno smazat soubor','skip the operation delete file','stop before deleting the file'])
        assert.ok(!discover(q).matches.some(m => m.mutatesRemoteState || m.startsRemoteWork));
    for (const [q,target] of [['check token count','responses.inputtokens'],['převeď zvuk na text','audio.transcriptions.create'],
        ['what jobs are running','jobs'],['list the results','result.list'],['pause my automation','automations.pause']])
        for (const suffix of ['','?','.','!']) assert.equal(discover(q+suffix).matches[0]?.action,target);
    for (const [a,b] of [['.5','5'],['15 %','15'],['1,5','1.5'],['15‰','15%'],['C#','C'],['now here','nowhere'],['1 2','12']])
        assert.equal(transcriptMatches(a,b),false,a);
    assert.ok(transcriptMatches('Žluťoučký kůň!','žluťoučký kůň'.normalize('NFD')));
    assert.equal(responseUsageIssue({total_tokens:1,input_tokens_details:{audio_tokens:2}},{partial:true}),'token-total');
    const pricing={model:'fixture',mode:'standard',source:'fixture',currency:'USD',checkedAt:at,perMillion:{input:1,output:2}};
    assert.equal(estimateWork({model:'fixture',mode:'standard',pricing,forecast:{inputTokens:100000,outputTokens:100000}}).estimatedTokenCost,0.3);
    assert.equal(offerFreshness({at:now,checked:now},100,now),'fresh');
    assert.equal(offerFreshness({},100,now),'unverified');
    assert.equal(offerFreshness({at:now+300001,checked:now+300001},100,now),'future');
    assert.equal(offerFreshness({at:now,checked:now},100,now+100),'stale');
});

test('qualification permits callback comments but rejects empty and constant controls', () => {
    assert.ok(implemented("test('sample', /* why */ () => {assert.ok(measure())})",'sample'));
    for (const body of ['/*empty*/','return; assert.ok(measure())','assert.equal(1,1)','const x=1;return;'])
        assert.equal(implemented("test('sample', () => {"+body+"})",'sample'),false,body);
});
