import test from 'node:test';
import assert from 'node:assert/strict';
import {planContinuation,callEvidence} from '../openai-response-dialogue.mjs';
import {responseOutputIssue,trackResponseContent,matchesResponseText} from '../openai-stream-integrity.mjs';
import {run} from './invoke-fixture.mjs';

const model='gpt-6.3-astra', id='resp_case',agent={agent_name:'/root'},other={agent_name:'/root/research'};
const message={id:'msg_s',type:'message',role:'assistant',phase:'final_answer',status:'completed',content:[{type:'output_text',text:'Hi'}]};
const response=(...output)=>({object:'response',model,id,status:'completed',output});
const call={type:'multi_agent_call',id:'mac_1',agent,call_id:'call_a',action:'spawn_agent',arguments:'{"task_name":"research"}'};
const result={type:'multi_agent_call_output',id:'maco_1',agent,call_id:'call_a',action:'spawn_agent',output:[
    {type:'output_text',text:'ok',annotations:[],logprobs:[]}]};
const letter={type:'agent_message',id:'amsg_1',author:'/root/research',recipient:'/root',agent,
    content:[{type:'encrypted_content',encrypted_content:'private note'}]};
const root={...message,agent},child={...message,id:'msg_child',agent:other};
const usage={input_tokens:10,output_tokens:3,total_tokens:13,input_tokens_details:{cached_tokens:3},output_tokens_details:{reasoning_tokens:1}};
const summary={type:'compaction',id:'cmp_a',encrypted_content:'opaque'};
const effort={type:'configuration_update',reasoning:{effort:'high'}},format={type:'configuration_update',text:{format:{type:'text'}}};
const config={...effort,...format,id:'cnfu_1'};
const fn={type:'function',name:'price',strict:true,parameters:{type:'object',properties:{},additionalProperties:false,required:[]}};
const addition={type:'additional_tools',role:'developer',tools:[fn]};

test('beta output binds actor, recipient and hosted call without publishing internal answers',async()=>{
    for(const [items,state] of [[[call,result,letter,child,root],'root-final'],[[child],'no-root-final'],
        [[call,result,letter],'no-root-final'],[[{...root,phase:'commentary'}],'no-root-final'],
        [[{...root,content:[{type:'refusal',refusal:'no'}]}],'refused']]){
        const r=await run('responses.multiagent.retrieve',{},{id},response(...items));
        assert.equal(r.exit,0);
        assert.equal(r.receipt.agentOutcome.state,state);
        assert.equal(r.receipt.nextStep,state==='root-final'?'inspect-output':'review');
        assert.equal(JSON.stringify(r.receipt).includes('private note'),false);
        assert.equal(matchesResponseText(items,'Hi'),state==='root-final');
        assert.deepEqual(r.data.output,items);
    }
    for(const items of [[call],[result],[call,{...result,agent:other}],[call,{...result,action:'other'}],
        [{...letter,agent:other}],[{...letter,content:[]}],[{...call,arguments:'not JSON'},result],
        [{type:'multi_agent_call',id:'mac_example',status:'completed'}]]){
        const r=await run('responses.multiagent.create',{model,input:'Hi'}, {},response(...items,root));
        assert.equal(r.exit,1);
        assert.equal(r.calls.length,1);
        assert.equal(r.receipt.responseOutputVerification.state,'unverified');
    }
    assert.ok(responseOutputIssue(response(call,result,root)));
    assert.equal(responseOutputIssue(response(message)),undefined);
});

test('same message identity, sequence and text cannot substitute another streaming actor',()=>{
    for(const [inside,outside,terminal,ok] of [[agent,agent,agent,true],[agent,other,agent,false],[agent,agent,other,false],
        [other,other,agent,false],[agent,agent,undefined,false]]){
        const s=trackResponseContent();
        s.observe({type:'response.output_item.added',sequence_number:0,output_index:0,item:{...message,agent:inside},agent:outside});
        s.observe({type:'response.output_text.done',sequence_number:1,output_index:0,content_index:0,
            item_id:message.id,text:'Hi',agent:outside});
        const proof=s.verify(response({...message,agent:terminal}));
        assert.equal(proof.state==='mismatch',!ok);
        if(!ok)assert.equal(proof.reason,'stream-agent-identity');
    }
});

test('all beta continuation operations use the SDK beta path and preserve input-only count scope',async()=>{
    for(const [verb,request,options,method,endpoint,reply] of [
        ['cancel',{},{id},'POST','/'+id+'/cancel',{...response(),status:'cancelled'}],
        ['delete',{},{id},'DELETE','/'+id,{object:'response.deleted',id,deleted:true}],
        ['compact',{model,input:'long'}, {},'POST','/compact',{id:'cmp_a',object:'response.compaction',usage,output:[summary]}],
        ['inputitems.list',{limit:1},{id},'GET','/'+id+'/input_items',{object:'list',data:[],has_more:false,first_id:null,last_id:null}],
        ['inputtokens',{model,input:'Hi'}, {},'POST','/input_tokens',{object:'response.input_tokens',input_tokens:4}],
        ['convert',{model,input:'Hi',multi_agent:{enabled:true}},{countFromResponse:true},'POST','/input_tokens',{object:'response.input_tokens',input_tokens:4}]
    ]){
        let sent;
        const r=await run(verb==='convert'?'responses.inputtokens':'responses.multiagent.'+verb,request,options,
            (_,url,init)=>{sent={url:new URL(url),method:init.method,headers:new Headers(init.headers),body:init.body&&JSON.parse(init.body)};return reply;});
        assert.equal(r.exit,0,verb+' '+JSON.stringify(r.error??r.receipt));
        assert.equal(sent.url.pathname,'/v1/responses'+endpoint);
        assert.equal(sent.url.searchParams.get('beta'),'true');
        assert.equal(sent.method,method);
        assert.equal(sent.headers.get('OpenAI-Beta'),'responses_multi_agent=v1');
        assert.equal(sent.body?.multi_agent,undefined);
        if(verb==='convert'){
            assert.equal(r.receipt.inputCountRequest.scope,'beta-input-only');
            assert.deepEqual(r.receipt.inputCountRequest.omittedFields,['multi_agent']);
        }
    }
});

test('three compaction paths preserve combined settings and replay the right window across restart',async()=>{
    const history=[{type:'message',role:'user',content:[{type:'input_text',text:'question'}]},effort,format,addition];
    const plan={history,completeHistory:true,model,next:'next question'};
    for(const mode of ['standalone','explicit','automatic']){
        const args={...plan,mode,tools:[fn]};
        const make=planContinuation(args);
        assert.equal(make.dispatch,'not-attempted');
        const via=mode==='standalone'?'responses.compact':'responses.create';
        assert.equal(make.action,via);
        const output=mode==='standalone'?[history[0],summary]:mode==='automatic'?[summary,config,message]:[summary];
        const reply=mode==='standalone'?{id:'cmp_b',object:'response.compaction',usage,output}:response(...output);
        const sent=[];
        const a=await run(via,make.request,{},(_,u,v)=>{sent.push(JSON.parse(v.body));return reply;});
        assert.equal(a.exit,0,JSON.stringify(a.error??a.receipt));
        assert.equal(sent[0].input.some(x=>x.type==='configuration_update'),mode!=='standalone');
        assert.equal(sent[0].input.at(-1).type==='compaction_trigger',mode==='explicit');
        const b=planContinuation(JSON.parse(JSON.stringify({...args,output:a.data.output})));
        const resumed=await run(b.action,b.request,{},(_,u,v)=>{sent.push(JSON.parse(v.body));return response(message);});
        assert.equal(resumed.exit,0);
        assert.deepEqual(sent[1].input.slice(0,output.length),output);
        const restored=sent[1].input.filter(x=>x.type==='configuration_update');
        assert.equal(restored.length,1);
        assert.deepEqual(restored[0].text,format.text);
        assert.deepEqual(restored[0].reasoning,effort.reasoning);
        assert.deepEqual(sent[1].tools,[fn]);
        assert.equal(sent[1].input.at(-1).content,plan.next);
    }
    assert.equal(planContinuation({...plan,mode:'standalone'}).state,'review');
    assert.equal(planContinuation({...plan,mode:'automatic',completeHistory:false}).state,'review');
    for(const output of [[summary],[config,summary],[summary,{...config,reasoning:{effort:'low'}}],[summary,config,config]]){
        assert.throws(()=>planContinuation({...plan,mode:'automatic',output}));
    }
    for(const [verb,input] of [['compact',history],['create',[{type:'compaction_trigger'},history[0]]],
        ['create',[{...addition,role:'user'}]],['create',[{...addition,tools:[]}]]]){
        const r=await run('responses.'+verb,{model,input},{},response(message));
        assert.equal(r.exit,1); assert.equal(r.calls.length,0);
    }
});

test('async caller conflicts stop before dispatch and missing program history cannot close a call',async()=>{
    const deferred={...fn,async:true},req={model,input:'Hi',tools:[deferred]};
    for(const extra of [{tools:[{...deferred,allowed_callers:['programmatic']}]},{tools:[{...deferred,async:'no'}]},
        {model:'gpt-5.4'},{parallel_tool_calls:true}]){
        const r=await run('responses.multiagent.create',{...req,...extra},{},response(root));
        assert.equal(r.calls.length,0);
        assert.equal(r.exit,1);
    }
    const a=await run('responses.multiagent.create',req,{},(_,u,v)=>JSON.parse(v.body).parallel_tool_calls===false?response(root):{});
    assert.equal(a.exit,0);
    const pg={type:'program',id:'pg_1',call_id:'call_p',fingerprint:'secret',code:'return null'},
        end={type:'program_output',id:'po_a',call_id:'call_p',result:'null',status:'completed'},
        c={type:'function_call',name:'price',arguments:'{}',id:'fc_1',call_id:'call_a',async:true},
        result={type:'function_call_output',call_id:'call_a',output:'0'};
    const r=await run('responses.retrieve',{},{id},response(c,message));
    assert.equal(r.receipt.callEvidence.pending[0].wait,'deferred');
    assert.equal(r.receipt.nextStep,'review');
    const nested={...c,async:false,caller:{type:'program',caller_id:'call_p'}};
    const complete=callEvidence([end],id,[pg,nested,result]);
    assert.equal(complete.state,'paired');
    assert.equal(complete.executedLocally,false);
    assert.ok(!JSON.stringify(complete).includes('secret'));
    for(const input of [[],[pg,nested],[pg,nested,{...result,call_id:'other'}],[pg,{...nested,caller:{type:'program',caller_id:'other'}},result]]){
        assert.equal(callEvidence([end],id,input).state,'unverified');
    }
});

test('Strict function arguments bind to the requested tool and namespace independently of call completion and receipt labels',async()=>{
    const parameters={type:'object',properties:{city:{type:'string'}},required:['city'],additionalProperties:false};
    const tool={type:'function',name:'check',strict:true,parameters};
    const otherTool={...tool,parameters:{...parameters,properties:{city:{type:'integer'}}}};
    const ns={type:'namespace',name:'other',description:'second service',tools:[otherTool]};
    const c={type:'function_call',name:'check',id:'fc_same',call_id:'call_same',status:'completed',arguments:'{"city":"Praha"}'};
    const receipt=async(call,tools=[tool,ns],get=false,echo=tools)=>{
        const q=get?{}:{model,input:'City?',tools};
        const v=await run(get?'responses.retrieve':'responses.create',q,get?{id}:{},{...response(call),tools:echo});
        assert.equal(v.calls.length,1);
        assert.equal(v.receipt.nextStep,'review');
        assert.equal(v.receipt.callEvidence.executedLocally,false);
        const check=v.receipt.functionArguments;
        assert.ok(check);
        assert.equal(check.source,get?'provider-echo':'request');
        assert.equal(check.items[0].index,0);
        assert.equal(check.items[0].callId,c.call_id);
        assert.ok(!JSON.stringify(check).includes('Praha'));
        return check;
    };
    const ok=await receipt(c);
    assert.equal(ok.state,'matches-checked-subset');
    assert.equal(ok.approved,false);
    assert.equal((await receipt(c,[{...tool,description:'Retitled 🌍'}],false,[otherTool])).state,ok.state);
    assert.equal((await receipt({...c,namespace:'other'})).items[0].state,'mismatch');
    assert.equal((await receipt({...c,namespace:'other',arguments:'{"city":0}'})).state,ok.state);
    assert.equal((await receipt({...c,namespace:'unknown'})).state,'review');
    assert.equal((await receipt(c,[tool,otherTool])).items[0].state,'ambiguous');
    assert.equal((await receipt(c,[otherTool],false,[tool])).items[0].state,'mismatch');
    assert.equal((await receipt(c,[otherTool],true)).items[0].state,'mismatch');
    assert.equal((await receipt(c,[{...tool,parameters:{...parameters,anyOf:[{}]}}])).items[0].state,'unsupported');
    const denied=await receipt(c,[{...tool,allowed_callers:['programmatic']}]);
    assert.equal(denied.state,'review');
    assert.equal(denied.items[0].callerAllowed,false);
    for(const [delta,initial,state] of [
        [{type:'configuration_update',tools:{add:[{definition:otherTool}]}},[tool],'requires-effective-tools'],
        [{type:'additional_tools',role:'developer',tools:[otherTool]},[],'mismatch']
    ]){
        const q={model,tools:initial,input:[delta,{role:'user',content:'city'}]};
        const checked=await run('responses.create',q,{},response(c));
        assert.equal(checked.receipt.functionArguments.items[0].state,state);
        assert.equal(checked.receipt.nextStep,'review');
    }
    for(const args of ['{}','{"city":false}','{"city":"Praha","more":true}']){
        const failed=await receipt({...c,arguments:args});
        assert.equal(failed.state,'review');
        assert.equal(failed.items[0].state,'mismatch');
    }
});
