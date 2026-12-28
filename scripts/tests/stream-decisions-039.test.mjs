import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenAI } from '../agents-sdk/node_modules/openai/index.mjs';
import { runInvocation } from '../openai-agents.mjs';
import { observeResponse, outcomeTracker } from '../openai-observations.mjs';

const session_id='ses_test', model='gpt-6-sol', outcome_id='out_x', limit=100;
const goal={type:'agent.session.outcome.set',session_id,outcome_id};
const budget=(consumed,ceiling=limit,type='created')=>({type:'agent.session.'+type,
    session:{id:session_id,object:'agent.session',agent:{model},environment:{type:'none'},status:'in_progress',
        spend_control:{limit:ceiling,consumed}}});
const turn=(id,phase='created',extra={})=>({type:'agent.session.turn.'+phase,turn_id:id,session_id,
    turn:{id,agent_id:'agent_x',object:'agent.session.turn',session_id,subagent_id:null,
        status:phase==='created'?'in_progress':phase,error:null,...extra}});
const verdict=(turn_id='a',iteration=1,result='pass',id='eval_'+iteration)=>({
    type:'agent.session.outcome.evaluation.completed',turn_id,session_id,
    evaluation:{session_id,outcome_id,turn_id,iteration,id,status:'completed',verdict:result,error:null}});
const revise=verdict('a',1,'needs_revision'), last=verdict('b',2);
const first=[budget(5),goal,turn('a'),turn('a','completed')], next=[turn('b'),turn('b','completed')];

async function invoke(stream,assess=true) {
    const rows=[], prev=process.exitCode;
    try {
        process.exitCode=0;
        const client=new OpenAI({apiKey:'fixture',maxRetries:0,fetch:async()=>new Response(
            stream.map((e,i)=>'event: '+e.type+'\ndata: '+JSON.stringify({...e,event_id:'ev_'+i})+'\n\n').join(''),
            {headers:{'content-type':'text/event-stream'}})});
        const events=assess?[{type:'agent.session.input.set_outcome',outcome:{model,input:'Check',max_iterations:2}}]:[];
        await runInvocation(client,{action:'sessions.create',request:{agent:{model},environment:{type:'none'},
            stream:true,events,spend_control:{limit}}},v=>rows.push(structuredClone(v)));
        return {...rows.at(-1),exit:process.exitCode};
    } finally {process.exitCode=prev;}
}
test('A turn can support only one verdict, including delayed copies during a revision',async()=>{
    for(const tail of [[turn('b'),verdict('a',2),next[1],last],
        [turn('a'),turn('a','completed'),verdict('a',2)], [verdict('a',2)], [verdict('a',1,'pass')],
        [{...revise,evaluation:{...revise.evaluation,feedback:'změna'}}], [...next,verdict('b',2,'pass','eval_1')]]){
        const r=await invoke([...first,revise,...tail]);
        assert.equal(r.exit,1,JSON.stringify(tail));
        assert.notEqual(r.receipt?.nextStep,'inspect-artifacts');
        assert.equal(r.receipt?.evaluation?.turnId,'a');
    }
    for(const tail of [[...next,last],[...next,revise,last],[turn('b'),revise,next[1],last]]){
        const r=await invoke([...first,revise,...tail]);
        assert.equal(r.exit,0,JSON.stringify(r));
        assert.equal(r.receipt.evaluation.turnId,'b');
        assert.equal(r.receipt.evaluation.iteration,2);
        assert.equal(r.receipt.nextStep,'inspect-artifacts');
        assert.equal(r.receipt.evaluation.artifactVerified,false);
    }
});
test('An outcome change cannot authorize reuse of an old turn or a stale goal',()=>{
    const tracker=outcomeTracker({maxIterations:2}), receipt={};
    const send=(ev,done=false)=>tracker.observe(ev,session_id,done,receipt);
    send(goal);send(first[3],true);send(revise);send({...goal,outcome_id:'out_y'});
    assert.throws(()=>send(goal));
    assert.throws(()=>send(first[3],true));
    send(next[1],true);
    const v=verdict('b',1,'pass','eval_y');
    assert.equal(send({...v,evaluation:{...v.evaluation,outcome_id:'out_y'}}),'pass');
});
test('Provider evaluation and budget checks remain independent across later clean session events',async()=>{
    for(const [initial,more,state] of [[budget(-1),[],'invalid'],[budget(103),[],'over-limit'],
        [budget(2),[budget(12,110,'in_progress')],'mismatch'],
        [budget(103),[budget(3,100,'in_progress')],'over-limit']]){
        const r=await invoke([initial,...first.slice(1),...more,verdict()]);
        assert.equal(r.receipt.evaluation.state,'pass',JSON.stringify(r));
        assert.equal(r.receipt.nextStep,'review');
        assert.equal(r.exit,1);
        assert.ok([r.receipt.sessionBudgetReview.consumptionState,r.receipt.sessionBudgetReview.verification].includes(state));
    }
    for(const n of [0,99,100]){
        const r=await invoke([budget(n),...first.slice(1),verdict()]);
        assert.equal(r.exit,0);
        assert.equal(r.receipt.nextStep,'inspect-artifacts');
    }
    const plain=await invoke([budget(-1),...next],false);
    assert.equal(plain.receipt.nextStep,'review');
    assert.equal(plain.exit,1);
});
test('Contradictory nested turn objects never establish success even with a valid outer ID',async()=>{
    for(const phase of ['created','completed']) for(const conflict of [{id:undefined},{object:'thread'},{error:{code:'fault'}},
        {session_id:'other'},{status:'failed'}]){
        const rows=first.slice();
        rows[phase==='created'?2:3]=turn('a',phase,conflict);
        const r=await invoke([...rows,verdict()]);
        assert.equal(r.exit,1,phase+' '+JSON.stringify(conflict));
        assert.notEqual(r.receipt?.evaluation?.state,'pass');
    }
});
test('JSON equality respects zero, including nested values, without crediting imprecise integers',()=>{
    const check=(text,schema)=>{
        const receipt={};
        observeResponse(receipt,{status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]},
            {text:{format:{type:'json_schema',strict:true,schema}}});
        return receipt.schemaVerification.state;
    };
    for(const raw of ['0','-0','-0.00','-0e22']){
        const nested={type:'object',properties:{p:{type:'array',items:{type:'integer',enum:[0,1]}}},
            required:['p'],additionalProperties:false,const:{p:[0]}};
        assert.equal(check('{"p":['+raw+']}',nested),'matches-checked-subset');
        assert.equal(check(raw,{type:'number',const:0}),'matches-checked-subset');
    }
    assert.equal(check('1',{type:'integer',enum:[0]}),'mismatch');
    assert.equal(check('9007199254740992',{type:'integer'}),'unsupported');
    assert.notEqual(check('9007199254740993',{type:'integer',const:9007199254740992}),'matches-checked-subset');
});

test('Inline session contradictions stay visible across clean events and a passing verdict',async()=>{
    const clean=budget(2);
    for(const [field,patch] of [
        ['agent.model',{agent:{model:'gpt-4o'}}],
        ['environment.type',{environment:{type:'openai_hosted'}}],
        ['session.status',{status:'failed'}],
        ['session.error',{error:'Selected environment is unavailable'}]
    ]){
        const made={...clean,session:{...clean.session,...patch}};
        for(const initial of [[made],[made,clean],[clean,made]]){
            const r=await invoke([...initial,...first.slice(1),verdict()]);
            assert.equal(r.receipt.sessionId,session_id);
            assert.equal(r.receipt.reviewConfiguration,true,field);
            assert.equal(r.receipt.nextStep,'review',field);
            assert.ok(r.receipt.agentConfiguration.issues.includes(field));
            assert.equal(r.exit,1);
        }
    }
    const result=await invoke([...first,verdict()]);
    assert.equal(result.exit,0);
    assert.equal(result.receipt.agentConfiguration.state,'matched');
    const unknown=structuredClone(first);
    delete unknown[0].session.agent;
    const incomplete=await invoke([...unknown,verdict()]);
    assert.equal(incomplete.receipt.agentConfiguration.state,'unverified');
    assert.equal(incomplete.receipt.agentConfiguration.issues.length,0);
    assert.deepEqual(incomplete.receipt.agentConfiguration.unreported,['agent.model']);
});
test('A turn-shaped object cannot attest to an outcome evaluation',async()=>{
    const ev=verdict();
    for(const bad of [{...ev,evaluation:{...ev.evaluation,object:'agent.session.turn'}},
        {...ev,error:{message:'conflict'}}]){
        const r=await invoke([...first,bad]);
        assert.equal(r.exit,1);
        assert.notEqual(r.receipt.evaluation?.state,'pass');
    }
});
