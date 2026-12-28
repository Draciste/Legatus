import {createHmac} from 'node:crypto';

const signingKey=Buffer.from('local-ephemeral-delivery-fixture');
export const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
export const answer='v=0\r\nm=audio 10 UDP/TLS/RTP/SAVPF 111\r\n';
export const testKey='whsec_'+signingKey.toString('base64');
export const callerId='pseudonymous-fixture-a';
export const language='cs';
export const project='proj_1';

export function callFixture(action,id='obj_id',source){
    const live=action.startsWith('live.');
    const method=action.split('.').at(-1);
    const group=live?'live.sessions':'realtime.calls';
    if(action.includes('.legacy.'))return {safetyIdentifier:callerId,acknowledgeLegacy:true,input_audio_format:'pcm16'};
    if(action.includes('.secrets.'))return {safetyIdentifier:callerId,
        session:action.includes('.translations.')?{model:'gpt-realtime-translate',audio:{output:{language}}}:{type:'realtime',model:'gpt-realtime-2.1'}};
    const control={action,project_id:project};
    if(method==='create')return {control,sdp:offer};
    control.resource_id=id;
    if(['accept','reject'].includes(method)){
        const time=Math.floor(Date.now()/1000);
        const payload=JSON.stringify({id:'evt_incoming',type:live?'live.transport.incoming':'realtime.call.incoming',created_at:time,
            data:{sip_headers:[],...(live?{type:'sip',session_id:id}:{call_id:id})}});
        const sig=createHmac('sha256',signingKey).update(['wh_id',time,payload].join('.')).digest('base64');
        control.incoming={payload,headers:{'webhook-id':'wh_id','webhook-signature':'v1,'+sig,'webhook-timestamp':String(time)}};
        if(method==='reject')return {control,status_code:486};
        return live?{control,session:{type:'live',model:'gpt-live-1.2'}}:{control,type:'realtime',model:'gpt-realtime-2.1'};
    }
    const base={projectId:project,clientRequestId:'local_id'};
    if(method==='fork'){
        control.receipt=source??{...base,httpStatus:201,action:'live.create',liveSessionId:id,storeRequested:true,resourceStatus:'negotiated'};
        return {control,transport:{type:'webrtc',sdp:offer}};
    }
    control.receipt=source??{...base,action:group+'.accept',httpStatus:200,call:{resourceId:id,transport:'sip',state:'accepted'}};
    if(method==='refer'){
        control.approvedTarget='sip:example@example.org';
        return {control,target_uri:control.approvedTarget};
    }
    return {control};
}
