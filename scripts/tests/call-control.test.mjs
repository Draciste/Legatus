import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {run} from './invoke-fixture.mjs';
import {withRealtimeReceiver,reviewCall} from '../openai-call-control.mjs';
import {testKey,callFixture,project,answer,offer,callerId} from './call-fixture.mjs';

const call='live_a';
test('Live and Realtime SIP controls bind signed input, project, operation and dependent effects',async t=>{
    const old=process.env.OPENAI_WEBHOOK_SECRET;
    process.env.OPENAI_WEBHOOK_SECRET=testKey;
    t.after(()=>old===undefined?delete process.env.OPENAI_WEBHOOK_SECRET:process.env.OPENAI_WEBHOOK_SECRET=old);
    for(const root of ['live.sessions','realtime.calls']){
        const id=root==='live.sessions'?call:'rtc_a';
        const send=(op,request=callFixture(root+'.'+op,id),response=new Response(null))=>run(root+'.'+op,request,{id},response);
        const accepted=await send('accept');
        assert.equal(accepted.receipt.call.state,'accepted');
        assert.equal(accepted.receipt.call.sourceEvent,'evt_incoming');
        assert.equal(accepted.receipt.projectId,project);
        assert.equal((await send('reject')).receipt.call.state,'rejection-requested');
        const inv=callFixture(root+'.accept',id);
        inv.control.incoming.payload+=' ';
        assert.deepEqual((await send('accept',inv)).calls,[]);
        const transfer=callFixture(root+'.refer',id,accepted.receipt);
        assert.equal((await send('refer',transfer)).receipt.call.state,'transfer-requested');
        transfer.target_uri='sip:someone-else@example.org';
        assert.deepEqual((await send('refer',transfer)).calls,[]);
        const stop=callFixture(root+'.hangup',id,accepted.receipt);
        const result=await send('hangup',stop);
        assert.equal(result.exit,0);
        const {receipt}=result;
        assert.equal(receipt.call.termination,'unverified');
        const item={resourceId:id,projectId:project,event:{type:'session.closed',session:{id},event_id:'evt_1',reason:'close_requested'}};
        const inspect=(...events)=>reviewCall({receipt,events,resourceId:id,projectId:project});
        assert.equal(inspect(item).termination,id===call?'observed':'unverified');
        for(const events of [[],[item,item],[{...item,projectId:'proj_2'}],[{...item,event:{...item.event,session:{id:id+'-1'}}}]]){
            assert.equal(inspect(...events).termination,'unverified');
        }
        for(const props of [{call:{...accepted.receipt.call,resourceId:id+'_b'}},{action:'live.create'},{projectId:'proj_2'},{httpStatus:500},{outcomeUnconfirmed:true}]){
            const bad=callFixture(root+'.hangup',id,{...accepted.receipt,...props});
            assert.equal((await send('hangup',bad)).calls.length,0);
        }
        for(const response of [new Response(null,{status:201}),Response.json({error:'wrong'}),new Response(null,{headers:{'openai-project':'proj_other'}})]){
            const error=await send('hangup',stop,response);
            assert.equal(error.calls.length,1);assert.equal(error.exit,1);assert.equal(error.receipt.call,undefined);
        }
    }
});

test('WebRTC call and fork distinguish the original resource, SDP answer and created session',async()=>{
    const action='realtime.calls.create',request=callFixture(action);
    const send=(location,reply=answer)=>run(action,request,{},async(i,url,options)=>{
        const body=new Request(url,{...options,duplex:'half'});
        assert.equal(body.url.endsWith(request.dcid===undefined?'/realtime/calls':'/realtime/calls?dcid='+request.dcid),true);
        if(request.session){
            const form=await body.formData();
            assert.equal(form.get('sdp'),offer);
            assert.equal(form.has('dcid'),false);
            assert.deepEqual(JSON.parse(form.get('session')),request.session);
        }else{
            assert.equal(body.headers.get('content-type'),'application/sdp');
            assert.equal(await body.text(),offer);
        }
        return new Response(reply,{status:201,headers:{'content-type':'application/sdp',location}});
    });
    const good=await send('/v1/realtime/calls/rtc_1');
    assert.equal(good.exit,0,JSON.stringify(good.records));
    assert.equal(good.receipt.call.resourceId,'rtc_1');
    assert.equal(good.data.sdp,answer);
    request.dcid=0;
    assert.equal((await send('/v1/realtime/calls/rtc_1')).receipt.call.requestedDcid,0);
    request.session={type:'realtime',model:'gpt-realtime-2.1'};
    request.dcid=65534;
    assert.equal((await send('/v1/realtime/calls/rtc_1')).receipt.call.requestedDcid,65534);
    for(const n of [-1,65535,0.5,null,'4']){
        request.dcid=n;
        assert.deepEqual((await send('/v1/realtime/calls/rtc_1')).calls,[]);
    }
    delete request.dcid;
    assert.equal((await send('/v1/realtime/calls/rtc_1')).exit,0);
    for(const [uri,reply] of [['/v1/realtime/calls/rtc_1',offer],['/v1/realtime/calls/rtc_1',''],
        ['https://example.com/v1/realtime/calls/rtc_1'],['/v1/realtime/calls/']])assert.equal((await send(uri,reply)).exit,1);
    const action2='live.sessions.fork',fork=callFixture(action2,call);
    const make=id=>run(action2,fork,{id:call},new Response(JSON.stringify({session:{id},transport:{type:'webrtc',sdp:answer}}),
        {status:201,headers:{'content-type':'application/json'}}));
    assert.equal((await make('live_2')).receipt.liveSessionId,'live_2');
    assert.equal((await make(call)).exit,1);
    fork.control.receipt.storeRequested=false;
    assert.equal((await make('live_2')).calls.length,0);
});
test('Ephemeral grants use a separate single-use receiver with expiry, configuration and privacy checks',async t=>{
    const folder=await mkdtemp(join(tmpdir(),'legatus-private-'));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    for(const name of ['secrets','translations.secrets','legacy.sessions','legacy.transcriptions']){
        const action='realtime.'+name+'.create',p=callFixture(action);
        const expires_at=Math.floor(Date.now()/1000)+58;
        const value='fixture_never_print_this';
        const session={...p.session,id:'sess_1',expires_at:expires_at+300,...(name==='secrets'?{object:'realtime.session'}:{type:'translation'})};
        const top={value,expires_at};
        const good=p.acknowledgeLegacy?{client_secret:top}:{...top,session};
        const send=(out=good,options={},req=p)=>run(action,req,options,async(i,url,opts)=>{
            assert.equal(new Headers(opts.headers).get('openai-safety-identifier'),callerId);
            const body=JSON.parse(opts.body);
            assert.equal(body.safetyIdentifier,undefined);assert.equal(body.acknowledgeLegacy,undefined);
            if(!req.acknowledgeLegacy)assert.equal(body.expires_after.seconds,60);
            return out;
        });
        assert.equal((await send()).calls.length,0);
        const checkpointPath=join(folder,name+'.jsonl');
        const values=[];
        const ok=await withRealtimeReceiver(secret=>{values.push(secret);return true;},async()=>{
            const first=await send(good,{checkpointPath,includeApiMessage:true});
            assert.deepEqual((await send()).calls,[]);
            return first;
        });
        assert.equal(ok.exit,0,JSON.stringify(ok.records));
        assert.deepEqual(values,[value]);
        assert.equal(ok.receipt.clientGrant.delivery,'accepted-by-caller');
        for(const text of [JSON.stringify(ok.records),await readFile(checkpointPath,'utf8')]){
            assert.ok(!text.includes(value)&&!text.includes(callerId));
        }
        for(const bad of [{...good,session:{},client_secret:{}},p.acknowledgeLegacy?{client_secret:{...top,expires_at:1}}:
            {...good,session:{...session,model:'other'}},{...good,error:'denied'}]){
            const denied=await withRealtimeReceiver(v=>values.push(v),()=>send(bad));
            assert.equal(denied.exit,1);
            assert.deepEqual(values,[value]);
        }
        const failed=await withRealtimeReceiver(()=>{throw Error(value);},()=>send(good,{includeApiMessage:true}));
        assert.equal(failed.exit,1);
        assert.equal(failed.receipt.clientGrant.delivery,'unconfirmed');
        assert.ok(!JSON.stringify(failed).includes(value));
        for(const request of [{...p,safetyIdentifier:'a@b.c'},{...p,client_secret:value},{...p,expires_after:{seconds:7210}}]){
            assert.deepEqual((await withRealtimeReceiver(()=>true,()=>send(good,{},request))).calls,[]);
        }
    }
});
