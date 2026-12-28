import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from './invoke-fixture.mjs';
import {reviewPrewarm,reviewStores,reviewIndex,containerLifetime} from '../openai-resource-reviews.mjs';

const projectId='proj_A';
const send=async(action,id,body,data,extra={})=>{
    const result=await run(action,body,{...(id?{id}:{}),...extra},Response.json(data,{headers:{'openai-project':projectId}}));
    assert.equal(result.exit,0,action+' '+JSON.stringify(result.records));
    return {receipt:result.receipt,data:result.data};
};
const list=(...data)=>({object:'list',has_more:false,data,first_id:data[0]?.id??null,last_id:data.at(-1)?.id??null});
const session=(id,tools,environment)=>send('sessions.retrieve',id,{},
    {object:'agent.session',id,agent:{tools,model:'fixture'},environment,status:'idle'});
const change=(v,fn)=>{const copy=structuredClone(v);fn(copy);return copy;};

test('Prewarm uses first dispatch, ready state, real attachment and key horizon independently',async()=>{
    const env={type:'openai_hosted',id:'env_A',object:'agent.environment',status:'ready',skills:[],plugins:[],files:[]};
    const proposedRequest={environment:{type:env.type}};
    const first=await send('environments.create',null,proposedRequest,env,{idempotencyKey:'idem_1'});
    const latest=await send('environments.retrieve',env.id,{},env);
    const plan={first,latest,projectId,proposedRequest};
    const start=Date.parse(first.receipt.prewarm.submittedAt);
    const review=(ms,more={})=>reviewPrewarm({...plan,...more},start+ms);
    assert.equal(review(299999).state,'verify-installed-files-before-attachment');
    assert.equal(review(299999).sameRequest,true);
    assert.equal(review(300000).state,'verify-possible-expiry');
    assert.equal(review(300001,{recovery:first}).state,'verify-possible-expiry');
    assert.equal(review(86400000).keyRetention,'elapsed');
    const changed=change(first,x=>x.data.id='env_other');
    assert.equal(review(300001,{recovery:changed}).state,'possible-new-environment');
    assert.throws(()=>review(300001,{recovery:change(first,x=>x.receipt.requestSha256='a'.repeat(64))}));
    const sessionId='sess_one',attached=await session(sessionId,[],{type:env.type,id:env.id});
    assert.equal(review(302000,{session:attached,sessionId}).containerBilling,'standard-from-attachment');
    assert.throws(()=>review(302000,{session:attached,sessionId:'sess_2'}));
    assert.throws(()=>review(302000,{session:change(attached,x=>x.data.environment.id='env_B'),sessionId}));
    const partial={receipt:{...first.receipt,httpStatus:409}};
    assert.equal(review(1000,{first:partial,recovery:partial}).state,'reconcile-conflict');
    assert.equal(review(1000,{first:partial,proposedRequest:{}}).sameRequest,false);
    assert.equal(review(86400000,{first:partial}).automaticReplay,false);
    const policy={created_at:1,last_active_at:70,expires_after:{anchor:'last_active_at',minutes:20},status:'running'};
    assert.equal(containerLifetime(policy,1269999).state,'retrieve-before-idle-limit');
    assert.equal(containerLifetime(policy,1270000).state,'recheck-expiry');
    assert.equal(containerLifetime({...policy,last_active_at:null},1270000).state,'unknown');
    assert.equal(containerLifetime({...policy,status:'expired'},1269999).state,'expired');
});
test('History and memory retrieval binds the actual call pair, not a configured tool or a similar note',async()=>{
    const sessionId='sess_main',storeId='store_one',turnId='turn_main',callId='call_main';
    const note={id:'note_1',content:'Téma\r\nBalón 🏀',revision:7,created_at:1,updated_at:3,path:'město.md'};
    const items=(id,...data)=>send('sessions.items.list',id,{order:'asc'},list(...data));
    for(const kind of ['memory','history']){
        const memory=kind==='memory',tools=[{type:kind,store_id:storeId}],previous='sess_previous',itemId='msg_a';
        const expected=memory?{line:2,revision:7,noteId:note.id}:{sessionId:previous,itemId};
        const source=memory?await send('memorystores.notes.retrieve',note.id,{store_id:storeId},note):await session(previous,tools);
        const sourceItems=memory?[]:[await items(previous,{id:itemId,type:'message',role:'user',turn_id:'t_old',status:'completed',
            content:[{type:'input_text',text:'Hi there'}]})];
        const value=memory?{results:[{path:note.path,matches:[[2,'Balón 🏀']],match_count:1}],returned_files:1}:
            {hits:[{ref:{session_id:previous,item_id:itemId},snippet:'there'}]};
        const part={turn_id:turnId,call_id:callId,status:'completed'};
        const plan={kind,sessionId,turnId,storeId,projectId,expected,callId,session:await session(sessionId,tools),source,sourceItems,
            items:[await items(sessionId,{...part,type:'function_call',name:memory?'notes.search':'history.search',arguments:{},id:'a'},
                {...part,id:'b',type:'function_call_output',output:[{type:'input_text',text:JSON.stringify(value)}],error:null})]};
        assert.equal(reviewStores(plan).searchResult,'matched');
        for(const modify of [
            p=>p.items[0].data.data[0].call_id='call_2',
            p=>p.session.data.agent.tools[0].store_id='other',p=>p.items[0].data.has_more=true,
            p=>p.items[0].data.data[1].turn_id='another',p=>p.source.receipt.projectId='proj_B',
            p=>memory?p.source.data.revision++:p.expected.sessionId=sessionId,
            p=>memory?p.source.data.content='stale':p.sourceItems[0].data.data[0].content[0].text='stale'
        ])assert.throws(()=>reviewStores(change(plan,modify)));
    }
});
test('Index review joins both batch literals, all files, exact indexed text, query, citation and a foreign control',async()=>{
    const fileId='file_a',fileIds=[fileId,'file_b'],storeId='vs_a',batchId='vsfb_x',excludedFileId='file_other',responseId='resp_1';
    const owner={vector_store_id:storeId};
    const b={id:batchId,...owner,created_at:1,object:'vector_store.file_batch',status:'completed',
        file_counts:{total:2,completed:2,failed:0,cancelled:0,in_progress:0}};
    const batch=await send('vectorstores.batches.retrieve',batchId,owner,b);
    assert.equal(batch.receipt.batchType,'api');
    assert.equal((await send('vectorstores.batches.retrieve',batchId,owner,{...b,object:'vector_store.files_batch'})).receipt.batchType,'sdk-compatibility');
    const rows=fileIds.map(id=>({id,object:'vector_store.file',status:'completed',...owner,created_at:1,last_error:null}));
    const inventory=[await send('vectorstores.batches.files',batchId,owner,list(...rows))];
    const marker='Město 🍃',query='Co?',answerText='Zde '+marker,filename='město.txt';
    const text={type:'text',text:marker};
    const content=await send('vectorstores.files.content',fileId,owner,{object:'vector_store.file_content.page',data:[text],has_more:false,next_page:null});
    const search=await send('vectorstores.search',storeId,{query},{object:'vector_store.search_results.page',data:[{file_id:fileId,filename,
        attributes:null,content:[text],score:0.99}],search_query:[query],has_more:false,next_page:null});
    const cited={type:'file_citation',file_id:fileId,index:answerText.length,filename};
    const response=await send('responses.retrieve',responseId,{},{object:'response',id:responseId,model:'gpt-4.1',status:'completed',output:[
        {type:'message',id:'msg_one',role:'assistant',status:'completed',content:[{type:'output_text',text:answerText,annotations:[cited]}]}]});
    const plan={projectId,storeId,batchId,fileIds,batch,inventory,excludedFileId,control:{fileId,marker,query,answerText,content,search,response,responseId}};
    assert.equal(reviewIndex(plan).controlFile,fileId);
    for(const modify of [
        p=>p.control.search.data.data[0].file_id=excludedFileId,p=>p.control.content.data.data[0].text='',
        p=>p.inventory[0].data.data.pop(),p=>p.inventory[0].receipt.scope.filter='completed',
        p=>p.control.response.data.output[0].content[0].annotations[0].file_id=fileIds[1],
        p=>p.control.response.data.output[0].content[0].annotations[0].index++,
        p=>p.control.query='jiná',p=>p.control.search.receipt.requestedId='other',p=>p.batch.data.file_counts.total++
    ])assert.throws(()=>reviewIndex(change(plan,modify)));
});
