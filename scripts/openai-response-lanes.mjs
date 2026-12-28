import {randomUUID} from 'node:crypto';
import {open} from 'node:fs/promises';
import {requireOrdinaryWindowsPath} from './publish-openai-file.mjs';
import {connectWebSocket} from './openai-responses-pilot.mjs';
import {validLane} from './openai-responses-steer.mjs';
import {observeSettings} from './openai-response-context.mjs';
import {responseUsageIssue} from './openai-response-usage.mjs';
import {responseHandoffIssue,trackResponseContent} from './openai-stream-integrity.mjs';
import {storageIntent} from './openai-retention.mjs';

const own=(x,k)=>Object.hasOwn(x,k);
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const text=x=>typeof x==='string'&&x.trim().length>0&&x.isWellFormed();
const label=x=>validLane(x)&&!x.startsWith('sk-');
const failure=code=>Object.assign(Error(code),{code});
const terminal=new Set(['response.completed','response.failed','response.incomplete','response.cancelled']);

// Explicit waves make both the cost and the dependency barriers visible.
// A source lane must stay idle across a fork until its child is complete.
export function planLanes(request){
    if(!obj(request)||Object.keys(request).some(k=>k!=='waves')||!Array.isArray(request.waves)||
        !request.waves.length||request.waves.length>128)throw Error('Use 1–128 waves of independent steps.');
    const seen=new Map(),latest=new Map(),names=new Set(),steps=[];
    for(const [index,wave] of request.waves.entries()){
        if(!Array.isArray(wave)||!wave.length||wave.length>16)throw Error('Use 1–16 distinct lanes per wave.');
        const group=new Map();
        for(const row of wave){
            if(!obj(row)||!label(row.key)||seen.has(row.key)||own(row,'stream_id')&&!label(row.stream_id)||
                Object.keys(row).some(k=>!['key','from','stream_id','response'].includes(k))||group.has(row.stream_id))
                throw Error('Use unique step keys and at most one step per lane in a wave.');
            const r=row.response;
            if(!obj(r)||!text(r.input)||!label(r.model)||!Number.isSafeInteger(r.max_output_tokens)||
                r.max_output_tokens<16||r.max_output_tokens>1000000||own(r,'store')&&typeof r.store!=='boolean'||
                own(r,'instructions')&&!text(r.instructions)||Object.keys(r).some(k=>
                    !['model','input','store','instructions','max_output_tokens'].includes(k))||
                Buffer.byteLength(JSON.stringify(row))>16*1024*1024-1024)
                throw Error('Each lane requires a model, text input and max_output_tokens. This route does not execute tools.');
            const from=seen.get(row.from);
            if(own(row,'from')&&(!from||from.wave>=index||latest.get(from.lane)!==row.from))
                throw Error('Continue only the latest response on a lane from an earlier wave.');
            const step={key:row.key,lane:row.stream_id,wave:index,from:row.from,model:r.model,
                maxOutputTokens:r.max_output_tokens,storageIntent:storageIntent('responses.create',{...r,store:r.store??false})};
            group.set(row.stream_id,step);seen.set(row.key,step);steps.push(step);
            if(row.stream_id!==undefined)names.add(row.stream_id);
        }
        for(const [lane,step] of group){
            const parent=seen.get(step.from);
            if(parent&&parent.lane!==lane&&group.has(parent.lane))throw Error('Fork first, then advance the source lane in a later wave.');
            latest.set(lane,step.key);
        }
    }
    if(names.size>32||steps.length>512)throw Error('Use at most 32 named lanes and 512 steps per connection.');
    return {steps,named:names.size,waves:request.waves.length,maximumInflight:Math.max(...request.waves.map(w=>w.length)),
        maximumOutputTokens:steps.reduce((n,r)=>n+r.maxOutputTokens,0),metered:true,automaticReplay:false};
}

export async function runLanes(client,invocation,emit){
    const {timeoutSeconds,request,checkpointPath}=invocation;
    const plan=planLanes(request);
    if(client?.baseURL!=='https://api.openai.com/v1'||!client.apiKey||typeof client.WebSocketTransport!=='function'||
        timeoutSeconds>3600)throw Error('Use the official project client, a local timeout up to 3600 seconds and a new connection.');
    const signal=AbortSignal.timeout(timeoutSeconds*1000),clientRequestId=randomUUID();
    let socket,checkpoint,issue,bytes=0;
    const receipt={action:'responses.lanes',clientRequestId,automaticReplay:false,steps:plan.steps.map(s=>({...s,state:'not-sent'}))};
    const byKey=new Map(receipt.steps.map(r=>[r.key,r]));
    const responses=[],used=new Set();
    async function record(phase){
        if(!checkpoint)return;
        await checkpoint.writeFile(JSON.stringify({action:receipt.action,clientRequestId,phase,at:new Date().toISOString(),
            steps:receipt.steps.filter(s=>s.wave===receipt.wave).map(s=>({key:s.key,lane:s.lane,state:s.state,
                responseId:s.responseId,previous:s.previous,store:s.storageIntent.store,issue:s.issue}))})+'\n');
        await checkpoint.sync();
    }
    try{
        if(checkpointPath){
            await requireOrdinaryWindowsPath(checkpointPath);
            checkpoint=await open(checkpointPath,'wx',0o600);
        }
        socket=connectWebSocket(client.WebSocketTransport,client.apiKey,clientRequestId,signal);
        await socket.ready();
        const events=socket.events();
        for(const [wave,group] of request.waves.entries()){
            receipt.wave=wave;
            const active=new Map();
            for(const step of group){
                const row=byKey.get(step.key),parent=byKey.get(row.from);
                if(parent&&parent.state!=='completed'){row.state='parent-unverified';continue;}
                const frame={...step.response,type:'response.create',store:step.response.store??false,stream_id:step.stream_id};
                if(parent){frame.previous_response_id=parent.responseId;row.previous=parent.responseId;}
                row.state='dispatch-pending';
                active.set(step.stream_id,{row,frame,content:trackResponseContent()});
            }
            if(!active.size)continue;
            if(socket.hasPendingEvents())throw failure('late_lane_event');
            await record('wave_ready');
            for(const {row,frame} of active.values()){
                signal.throwIfAborted();
                socket.send(JSON.stringify(frame),()=>{row.state='attempted';},true);
            }
            while(active.size){
                const {value:event}=await events.next();
                if(!obj(event)||typeof event.type!=='string')throw failure('invalid_lane_event');
                bytes+=Buffer.byteLength(JSON.stringify(event));
                if(bytes>64*1024*1024)throw failure('lane_event_budget');
                const current=active.get(event.stream_id);
                const code=event.error?.code;
                if(!current)throw failure(code==='previous_response_not_found'?'previous_response_not_found':'foreign_or_missing_lane');
                const {row,frame,content}=current;
                if(event.type==='error'){
                    row.issue=label(code)?code:'lane_error';
                    row.state='error';
                    active.delete(row.lane);
                    continue;
                }
                const res=event.response;
                if(event.type==='response.created'){
                    if(row.responseId||res?.object!=='response'||!label(res.id)||!res.id.startsWith('resp_')||used.has(res.id))
                        throw failure('ambiguous_lane_identity');
                    row.responseId=res.id;
                    used.add(res.id);
                    row.state='observed';
                    await record('response_observed');
                }
                if(!row.responseId||event.response_id!==undefined&&event.response_id!==row.responseId||
                    res!==undefined&&(res?.id!==row.responseId||res.object!=='response'))throw failure('lane_response_mismatch');
                if(res){
                    observeSettings(row,frame,res);
                    if(row.storeVerification==='conflicting'||['invalid','conflicting'].includes(row.modelVerification)||
                        row.historyIssue||res.previous_response_id!=null&&res.previous_response_id!==row.previous||
                        res.conversation!=null)throw failure('lane_settings_mismatch');
                }
                content.observe(event);
                if(!terminal.has(event.type))continue;
                if(!res||'response.'+res.status!==event.type)throw failure('lane_terminal_mismatch');
                const comparison=content.verify(res,false);
                row.resourceStatus=res.status;
                row.issue=responseHandoffIssue(res)??comparison.reason??responseUsageIssue(res.usage)??
                    (row.previous&&res.previous_response_id!==row.previous?'parent-unverified':undefined);
                if(row.modelVerification!=='exact')row.issue??='model-unverified';
                row.state=res.status==='completed'&&!row.issue&&res.error==null?'completed':'review';
                responses.push({key:row.key,response:res});
                active.delete(row.lane);
                await record('response_terminal');
            }
        }
        if(socket.hasPendingEvents())throw failure('late_lane_event');
    }catch(error){
        issue=label(error.code)?error.code:'unconfirmed_lane';
    }finally{
        try{socket?.close();}catch{issue??='socket_close_failed';}
        try{await record('lanes_ended');}catch{issue??='checkpoint_failed';}
        try{await checkpoint?.close();}catch{issue??='checkpoint_close_failed';}
    }
    if(issue)receipt.issue=issue;
    receipt.outcomeUnconfirmed=receipt.steps.some(s=>['observed','attempted'].includes(s.state));
    receipt.outcome=issue||receipt.steps.some(s=>s.state!=='completed')?'review':'completed';
    if(receipt.outcome==='review'){
        process.exitCode=1;
        receipt.nextStep='Reconcile accepted IDs and side effects. Evaluate full context, tool image compression and cost before a new request.';
    }
    await emit({kind:'result',receipt,data:responses});
}
