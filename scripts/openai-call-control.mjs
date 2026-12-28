// Credential delivery stays inside the caller's trusted application. No
// credentials in argv, JSON/JSONL, MCP, receipts, output files or errors.
import {AsyncLocalStorage} from 'node:async_hooks';
import {parseApiJson} from './openai-json.mjs';
import {validDcid} from './openai-live-video.mjs';

const receivers=new AsyncLocalStorage();
const id=s=>typeof s==='string'&&/^[\w-]{1,256}$/u.test(s);
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const keys=(p,names)=>obj(p)&&Object.keys(p).every(k=>names.includes(k));
const one=(v,why='Invalid call parameters.')=>{if(!v)throw Error(why);};
const now=()=>Math.floor(Date.now()/1000);
const model=s=>typeof s==='string'&&/^[\w.-]{1,160}$/.test(s);
const sdp=s=>typeof s==='string'&&s.length<=512000&&s.isWellFormed()&&!s.includes('\0')&&
    /^v=0\r?\n/.test(s)&&/^m=audio\s+[0-9]+\s+\S+/m.test(s);
const digestId=s=>typeof s==='string'&&/^[a-zA-Z0-9_.-]{16,128}$/.test(s);
const incoming=['live.call.incoming','live.transport.incoming','realtime.call.incoming'];
const grantRoots={
    'realtime.secrets.create':'realtime.clientSecrets',
    'realtime.translations.secrets.create':'realtime.translations.clientSecrets',
    'realtime.legacy.sessions.create':'beta.realtime.sessions',
    'realtime.legacy.transcriptions.create':'beta.realtime.transcriptionSessions'
};
export const callRoutes=new Map();
for(const [group,methods] of [['live.sessions',['accept','fork','hangup','refer','reject']],
    ['realtime.calls',['create','accept','hangup','refer','reject']],...Object.keys(grantRoots).map(key=>[key.slice(0,-7),['create']])]){
    for(const method of methods){
        const name=group+'.'+method;
        callRoutes.set(name,{sdkPath:grantRoots[name]??group,method,id:method!=='create',params:true,kind:'write',
            required:[],call:true,grant:!!grantRoots[name],sip:method!=='create'&&method!=='fork'});
    }
}
export function callCatalog(action,entry){
    const op=callRoutes.get(action);
    if(!op)return;
    const required=op.grant?['safetyIdentifier',...(action.includes('.legacy.')?['acknowledgeLegacy']:['session'])]:
        ['control',...({create:['sdp'],accept:action.startsWith('live.')?['session']:['type','model'],
            reject:['status_code'],refer:['target_uri'],fork:['transport']}[op.method]??[])];
    Object.assign(entry,{required,startsJob:['create','accept','fork'].includes(op.method)&&!op.grant,
        transport:'HTTP',localOptions:op.grant?['request.safetyIdentifier','request.acknowledgeLegacy']:['request.control'],
        ...(action==='realtime.calls.create'?{negotiatedDataChannel:'Optional request.dcid, 0 to 65534, sent as a query parameter.'}:{}),
        control:op.grant?'application receiver':op.sip?'owned SIP call or Realtime call':'owned WebRTC session',
        ...(op.grant?{interface:'Node withRealtimeReceiver only',confidentialOutput:true,requiresPrivateReceiver:true}:{}),
        ...(action.includes('.legacy.')?{legacy:true,replacement:'realtime.secrets.create'}:{})});
}
// Bind the receiver to a single invocation with a separate async context.
// Leaving the callback unsettled is not evidence that the consumer accepted.
export function withRealtimeReceiver(receiver,run){
    one(typeof receiver==='function'&&typeof run==='function');
    return receivers.run({receiver,used:false},run);
}
function grantPlan(action,p){
    const legacy=action.includes('.legacy.'),translation=action==='realtime.translations.secrets.create';
    const {safetyIdentifier,acknowledgeLegacy,...body}=p;
    const scope=receivers.getStore();
    one(scope&&!scope.used,'Call withRealtimeReceiver in the trusted Node application first.');
    one(digestId(safetyIdentifier),'Supply a pseudonymous safetyIdentifier of 16–128 ASCII characters.');
    one(!Object.hasOwn(body,'client_secret')&&!Object.hasOwn(body,'value'),'Never submit an existing secret.');
    if(legacy){
        one(acknowledgeLegacy===true&&Object.keys(body).length>0,'Legacy Realtime requires explicit opt-in.');
        one(keys(body,action.includes('transcriptions')?['input_audio_transcription','turn_detection','input_audio_format','input_audio_noise_reduction','include']:
            ['model','modalities','instructions','voice','input_audio_format','output_audio_format','input_audio_transcription',
             'speed','tracing','turn_detection','tools','tool_choice','temperature','max_response_output_tokens','truncation','prompt']));
    }else{
        const {session,expires_after:e}=body;
        one(acknowledgeLegacy===undefined&&keys(body,['session','expires_after'])&&obj(session)&&
            !Object.hasOwn(session,'client_secret')&&!Object.hasOwn(session,'value'));
        one(e===undefined||keys(e,['anchor','seconds'])&&(e.anchor??'created_at')==='created_at'&&
            Number.isInteger(e.seconds)&&e.seconds>=10&&e.seconds<=7200,'Use a lifetime of 10–7200 seconds from creation.');
        if(translation){
            one(keys(session,['model','audio'])&&session.model==='gpt-realtime-translate'&&
                typeof session.audio?.output?.language==='string'&&/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(session.audio.output.language),
                'Provide gpt-realtime-translate and a target language.');
        }else one(session.type==='realtime'&&model(session.model)||
            session.type==='transcription'&&model(session.audio?.input?.transcription?.model));
        body.expires_after={anchor:'created_at',seconds:e?.seconds??60};
    }
    scope.used=true;
    return {body,headers:{'OpenAI-Safety-Identifier':safetyIdentifier},legacy,translation,receiver:scope.receiver,at:now()};
}
function callReceipt(action,target,c){
    const r=c.receipt;
    one(obj(r)&&typeof r.clientRequestId==='string'&&id(r.clientRequestId)&&!r.outcomeUnconfirmed&&
        r.projectId===c.project_id,'Supply the earlier successful receipt for this project.');
    if(action.endsWith('.fork')){
        one(['live.create','live.sessions.fork'].includes(r.action)&&r.httpStatus===201&&r.liveSessionId===target&&
            r.resourceStatus==='negotiated'&&r.storeRequested===true,'Only fork an owned stored session.');
        return 'webrtc';
    }
    const group=action.startsWith('live.')?'live.sessions':'realtime.calls';
    const created=group==='realtime.calls'&&r.action===group+'.create'&&r.httpStatus===201;
    one((created||r.action===group+'.accept'&&r.httpStatus===200)&&r.call?.resourceId===target&&
        r.call?.state===(created?'negotiated':'accepted')&&r.call.transport===(created?'webrtc':'sip'),
        'A matching accepted call receipt is required.');
    return r.call.transport;
}
async function verifyIncoming(client,action,target,delivery){
    const {headers,payload}=delivery??{};
    one(typeof payload==='string'&&Buffer.byteLength(payload)<=256000&&keys(headers,['webhook-id','webhook-timestamp','webhook-signature'])&&
        id(headers['webhook-id'])&&/^\d{10}$/.test(headers['webhook-timestamp'])&&typeof headers['webhook-signature']==='string'&&
        !!process.env.OPENAI_WEBHOOK_SECRET,'Supply the original signed incoming event and configure the project webhook secret.');
    await client.webhooks.verifySignature(payload,headers,process.env.OPENAI_WEBHOOK_SECRET,300);
    const event=parseApiJson(payload),isLive=action.startsWith('live.');
    one(id(event.id)&&Number.isSafeInteger(event.created_at)&&Math.abs(now()-event.created_at)<=300&&
        incoming.includes(event.type)&&event.type.startsWith(isLive?'live.':'realtime.')&&
        (event.type==='live.transport.incoming'?event.data?.type==='sip':event.data?.type===undefined)&&
        event.data?.[isLive?'session_id':'call_id']===target&&Array.isArray(event.data.sip_headers)&&
        event.data.sip_headers.every(v=>typeof v?.name==='string'&&typeof v?.value==='string'),
        'Wrong incoming event, type, time or resource.');
    return event.id;
}
export async function planCall(action,target,params,client){
    const op=callRoutes.get(action);
    if(!op)return;
    if(op.grant)return grantPlan(action,params);
    const {control:c,...body}=params;
    one(obj(c)&&c.action===action&&typeof c.project_id==='string'&&/^proj_[\w-]{1,190}$/.test(c.project_id)&&
        (!client.project||client.project===c.project_id)&&(!op.id||c.resource_id===target),
        'Authorize this exact operation, project and resource in control.');
    const plan={body,headers:{'OpenAI-Project':c.project_id},project:c.project_id};
    if(op.method==='create'){
        // The Realtime endpoint takes dcid in the query, never as a form part.
        if(body.dcid!==undefined){
            one(validDcid(body.dcid),'Use a negotiated dcid from 0 to 65534 or omit it.');
            plan.dcid=body.dcid;
            delete body.dcid;
        }
        one(keys(c,['action','project_id'])&&keys(body,['sdp','session'])&&sdp(body.sdp)&&
            (body.session===undefined||obj(body.session)&&['realtime','transcription'].includes(body.session.type)),
            'Provide an audio WebRTC offer.');
        plan.transport='webrtc';
    }else if(['accept','reject'].includes(op.method)){
        one(keys(c,['action','project_id','resource_id','incoming']));
        if(op.method==='reject')one(keys(body,['status_code'])&&Number.isInteger(body.status_code)&&body.status_code>=300&&body.status_code<=699);
        else if(action.startsWith('live.'))one(keys(body,['session'])&&body.session?.type==='live'&&model(body.session.model));
        else one(body.type==='realtime'&&model(body.model));
        plan.transport='sip';
        plan.eventId=await verifyIncoming(client,action,target,c.incoming);
    }else{
        one(keys(c,['action','project_id','resource_id','receipt',...(op.method==='refer'?['approvedTarget']:[])]));
        plan.transport=callReceipt(action,target,c);
        if(op.method==='fork')one(keys(body,['transport','session'])&&body.transport?.type==='webrtc'&&sdp(body.transport.sdp)&&
            (body.session===undefined||keys(body.session,['store','delegation','client'])&&
            (body.session.store===undefined||typeof body.session.store==='boolean')));
        if(op.method==='hangup')one(Object.keys(body).length===0);
        if(op.method==='refer')one(keys(body,['target_uri'])&&typeof body.target_uri==='string'&&c.approvedTarget===body.target_uri&&
            /^(?:tel:\+[1-9]\d{6,14}|sips?:[\w+.-]+@[a-zA-Z0-9.-]+(?::\d{1,5})?)$/.test(body.target_uri),'Approve the exact transfer target.');
    }
    return plan;
}

async function grantResult(plan,x,receipt,signal){
    const data=plan.legacy?x?.client_secret:x;
    const session=plan.legacy?x:x?.session;
    const requested=plan.body.session;
    const expires=data?.expires_at;
    one(obj(x)&&!x.error&&obj(session)&&typeof data?.value==='string'&&/^[!-~]{8,8192}$/.test(data.value)&&
        Number.isSafeInteger(expires)&&expires>now()&&expires<=now()+(plan.body.expires_after?.seconds??7200)+5,
        'Grant missing, expired or outside requested lifetime.');
    let sessionId=session.id??null;
    if(!plan.legacy){
        one(id(sessionId)&&session.type===(plan.translation?'translation':requested.type));
        if(plan.translation)one(session.model===requested.model&&session.audio?.output?.language===requested.audio.output.language&&
            Number.isSafeInteger(session.expires_at)&&session.expires_at>now());
        else if(requested.type==='realtime')one(session.object==='realtime.session'&&session.model===requested.model);
        else one(typeof session.object==='string'&&session.audio?.input?.transcription?.model===requested.audio.input.transcription.model);
    }else one(sessionId===null||id(sessionId));
    const meta={sessionId,type:plan.translation?'translation':requested?.type??'legacy',expiresAt:expires,
        safetyIdentifier:'sent',legacy:plan.legacy,delivery:'unconfirmed',connected:'unverified'};
    receipt.clientGrant=meta;
    signal.throwIfAborted();
    let onAbort;
    try{
        const stop=new Promise((_,reject)=>{
            onAbort=()=>reject(Error('Delivery interrupted.'));
            signal.addEventListener('abort',onAbort,{once:true});
        });
        const ok=await Promise.race([stop,plan.receiver(data.value,Object.freeze({...meta}))]);
        one(ok===true&&expires>now()&&!signal.aborted);
    }catch{throw Error('Private grant delivery was not confirmed.');}
    finally{signal.removeEventListener('abort',onAbort);}
    meta.delivery='accepted-by-caller';
    return {...meta};
}
export async function receiveCall(response,plan,receipt,readJson,signal){
    const {action,requestedId:id0}=receipt,op=callRoutes.get(action);
    if(plan.project){
        one(!response.headers.has('openai-project')||response.headers.get('openai-project')===plan.project,'Project changed.');
        receipt.projectId=plan.project;
        receipt.projectBinding=response.headers.has('openai-project')?'matched':'request-only';
    }
    if(op.grant)return grantResult(plan,await readJson(response),receipt,signal);
    const base={resourceId:id0,transport:plan.transport,sourceEvent:plan.eventId};
    if(op.method==='create'){
        one(response.status===201&&/^application\/sdp(?:;|$)/i.test(response.headers.get('content-type')??''));
        const url=new URL(response.headers.get('location')??'','https://api.openai.com');
        one(url.origin==='https://api.openai.com'&&!url.search&&!url.hash&&!url.username&&!url.password&&
            /^\/v1\/realtime\/calls\/[\w-]+$/.test(url.pathname),'Call ID missing from Location.');
        const bytes=[];
        let size=0;
        for await(const chunk of response.body){
            size+=chunk.byteLength;one(size<=512000);
            bytes.push(chunk);
        }
        const answer=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(bytes));
        one(sdp(answer)&&answer!==plan.body.sdp);
        receipt.call={...base,resourceId:url.pathname.split('/').at(-1),state:'negotiated',
            ...(plan.dcid===undefined?{}:{requestedDcid:plan.dcid})};
        return {sdp:answer};
    }
    if(op.method==='fork'){
        const result=await readJson(response);
        one(response.status===201&&id(result?.session?.id)&&result.session.id!==id0&&result.transport?.type==='webrtc'&&
            sdp(result.transport.sdp)&&result.transport.sdp!==plan.body.transport.sdp&&!result.error);
        receipt.liveSessionId=result.session.id;
        receipt.resourceStatus='negotiated';
        receipt.storeRequested=plan.body.session?.store??false;
        return result;
    }
    one(response.status===200&&await readJson(response,true)===null,'Expected an empty call acknowledgement.');
    receipt.call={...base,state:({hangup:'hangup-acknowledged',accept:'accepted',refer:'transfer-requested',reject:'rejection-requested'})[op.method],
        termination:'unverified'};
    return {...receipt.call};
}

// Match evidence from the original sideband, never infer an end from a dropped
// socket or from the acknowledgement alone.
export function reviewCall({receipt,events,resourceId,projectId}){
    one(id(resourceId)&&typeof projectId==='string'&&/^proj_[\w-]+$/.test(projectId)&&Array.isArray(events));
    const live=receipt?.action==='live.sessions.hangup';
    const request=(live||receipt?.action==='realtime.calls.hangup')&&receipt.projectId===projectId&&
        receipt.httpStatus===200&&receipt.call?.resourceId===resourceId&&receipt.call.state==='hangup-acknowledged';
    const matched=events.filter(row=>row?.projectId===projectId&&row.resourceId===resourceId);
    const closed=matched.filter(({event:e})=>live&&e?.type==='session.closed'&&e.session?.id===resourceId&&
        (e.session_id===undefined||e.session_id===resourceId)&&id(e.event_id)&&typeof e.reason==='string'&&e.reason.length>0);
    const result=request&&closed.length===1;
    return {resourceId,request:request?'acknowledged':'unverified',termination:result?'observed':'unverified',
        reason:result?closed[0].event.reason:null,initiator:result&&closed[0].event.reason==='close_requested'?'close-request-indicated':'unverified',
        automaticReplay:false};
}
