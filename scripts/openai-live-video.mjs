// Browser entry. Use tracks the operator has already granted and a trusted server exchange.
function check(ok,msg){if(!ok)throw Error(msg);}
function live(t,kind){return t?.kind===kind&&t.readyState==='live'&&t.enabled===true;}
function waitFor(promise,signal){
    if(signal.aborted)return Promise.reject(signal.reason);
    let cancel;
    const stop=new Promise((_,reject)=>{
        cancel=()=>reject(signal.reason);
        signal.addEventListener('abort',cancel,{once:true});
    });
    return Promise.race([promise,stop]).finally(()=>signal.removeEventListener('abort',cancel));
}

// The browser module is deliberately standalone. Once JSON.parse has
// validated the grammar, scan each object for duplicate (also escaped)
// field names. An ambiguous acknowledgement must never enable a sender.
export function parseLiveEvent(text){
    check(typeof text==='string'&&text.length<=1024*1024,'Invalid Live event.');
    const event=JSON.parse(text);
    check(typeof event?.type==='string'&&event.type.length>0,'Missing Live event type.');
    const stack=[];
    for(let i=0;i<text.length;i++){
        const c=text[i];
        if(c==='{')stack.push(new Set());
        else if(c==='[')stack.push(null);
        else if(c==='}'||c===']')stack.pop();
        else if(c==='"'){
            const begin=i;
            while(text[++i]!=='"')if(text[i]==='\\')i++;
            let next=i+1;
            while(next<text.length&&/\s/.test(text[next]))next++;
            if(text[next]!==':')continue;
            const key=JSON.parse(text.slice(begin,i+1)), keys=stack.at(-1);
            check(keys&&!keys.has(key),'Duplicate Live event member.');
            keys.add(key);
        }
    }
    return event;
}

// Expected markers must be derived independently from the source. Never feed sender observations back as receiver data.
export function compareVideoMarkers(expected,received,sessionId,options={}){
    const sane=m=>m&&m.sessionId===sessionId&&typeof m.marker==='string'&&m.marker.trim()&&
        Number.isSafeInteger(m.atMs)&&m.atMs>=0;
    const ordered=xs=>Array.isArray(xs)&&xs.length>0&&xs.length<=512&&
        Array.from(xs).every((m,i)=>sane(m)&&(!i||m.atMs>xs[i-1].atMs))&&
        new Set(xs.map(m=>m.marker)).size===xs.length;
    check(typeof sessionId==='string'&&sessionId.trim()&&ordered(expected),'Invalid source markers.');
    const rgb=expected.some(m=>Object.hasOwn(m,'rgb'));
    const channels=[0,1,2];
    const pixel=m=>Array.isArray(m.rgb)&&m.rgb.length===3&&
        channels.every(k=>Number.isInteger(m.rgb[k])&&m.rgb[k]>=0&&m.rgb[k]<=255);
    check(!rgb||expected.every(pixel),'Invalid source RGB.');
    check(options&&typeof options==='object'&&!Array.isArray(options)&&
        Object.keys(options).every(k=>k==='maxChannelDelta'||k==='maxDelayMs'),'Invalid marker comparison options.');
    const tolerance=Object.hasOwn(options,'maxChannelDelta')?options.maxChannelDelta:0;
    const bounded=Object.hasOwn(options,'maxDelayMs');
    check((rgb||!Object.hasOwn(options,'maxChannelDelta'))&&Number.isInteger(tolerance)&&tolerance>=0&&tolerance<128&&
        (!bounded||Number.isSafeInteger(options.maxDelayMs)&&options.maxDelayMs>=0),'Invalid sample tolerance.');
    const match=ordered(received)&&expected.length===received.length&&expected.every((m,i)=>{
        const r=received[i];
        return r.marker===m.marker&&(!bounded||r.atMs>=m.atMs&&r.atMs-m.atMs<=options.maxDelayMs)&&
            (!rgb||pixel(r)&&channels.every(k=>Math.abs(m.rgb[k]-r.rgb[k])<=tolerance));
    });
    return {match,scope:'supplied-receiver-samples',samples:match?received.length:0,continuousCoverage:false,
        basis:rgb?'markers-and-rgb':'markers-only',timing:bounded?'bounded':'order-only'};
}

function voiceKey(voice){
    if(typeof voice==='string'&&voice.trim())return 'name:'+voice;
    if(typeof voice?.id==='string'&&voice.id.trim())return 'id:'+voice.id;
    return null;
}
export function checkMediaOptions(session){
    const owner=session.delegation;
    if(owner!=null)check(['client','responses','decisions'].includes(owner.type)&&
        (owner.responses===undefined||owner.type==='responses')&&(owner.decisions===undefined||owner.type==='decisions'),
        'Invalid Live delegation owner.');
    for(const flag of [session.store,session.delegation?.responses?.include_input_audio])
        check(flag===undefined||typeof flag==='boolean','Invalid media retention or forwarding option.');
    const voice=session.audio?.output?.voice;
    check(voice===undefined||voiceKey(voice),'Invalid Live voice.');
}

// The HTTP answer may contain only an ID. The active event must confirm
// requested settings before a track carrying source data can be enabled.
export function liveIdentity(id){
    return typeof id==='string' && /^live_[A-Za-z0-9_-]{1,235}$/.test(id);
}

export function liveChoices(session,reported,partial=false){
    const problems=[];
    if(reported.id!==undefined&&!liveIdentity(reported.id))problems.push('session-id');
    if(reported.status!==undefined&&reported.status!=='active')problems.push('session-state');
    if(reported.expires_at!==undefined&&(!Number.isSafeInteger(reported.expires_at)||
        reported.expires_at<=Date.now()/1000))problems.push('session-expired');
    const owner=reported.delegation;
    if((!partial||owner!==undefined)&&((session.delegation?.type??'client')!==(owner==null?'client':owner.type)||
        (owner?.responses!==undefined&&owner.type!=='responses')||(owner?.decisions!==undefined&&owner.type!=='decisions')))
        problems.push('delegation-mismatch');
    const requested=session.delegation?.responses;
    const echoed=reported.delegation?.responses;
    for(const [key,want,got] of [
        ['model',session.model,reported.model],['speech_eagerness',session.speech_eagerness,reported.speech_eagerness],
        ['store',session.store,reported.store],['include_input_audio',requested?.include_input_audio,echoed?.include_input_audio],
        ['delegation-model',requested?.model,echoed?.model],
        ['voice',voiceKey(session.audio?.output?.voice),reported.audio?.output?.voice===undefined?
            undefined:voiceKey(reported.audio.output.voice)]
    ])if(want!=null&&want!==got&&(!partial||got!==undefined))
        problems.push(key+(got==null?'-unverified':'-mismatch'));
    if(requested?.include_input_audio===undefined && echoed?.include_input_audio!==undefined &&
        echoed.include_input_audio!==false)problems.push('include_input_audio-mismatch');
    if(session.store===undefined && reported.store!==undefined && reported.store!==false)problems.push('store-mismatch');
    return problems;
}

export async function connectLiveVideo({audioTrack,videoTrack,exchange,session={model:'gpt-live-1.2'},timeoutMs=15000,signal}){
    check(live(audioTrack,'audio')&&live(videoTrack,'video')&&typeof exchange==='function'&&session?.model==='gpt-live-1.2',
        'Live 1.2 requires authorized, enabled audio and video tracks and a server exchange.');
    check(Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=120000,'Invalid connection timeout.');
    const timeout=AbortSignal.timeout(timeoutMs);
    const stop=signal?AbortSignal.any([signal,timeout]):timeout;
    stop.throwIfAborted();
    const codecs=RTCRtpSender.getCapabilities('video')?.codecs.filter(c=>c.mimeType.toLowerCase()==='video/h264');
    check(codecs?.length,'H264 unavailable.');
    const requested=structuredClone(session);
    checkMediaOptions(requested);
    requested.store??=false;
    const pc=new RTCPeerConnection(),owned=[];
    let closed=false,detach=()=>{},timer,expires=Infinity;
    function bindExpiry(snapshot){
        if(snapshot.expires_at===undefined||closed)return;
        // An omitted or later echo must not silently extend an earlier bound.
        expires=Math.min(expires,snapshot.expires_at*1000);
        clearTimeout(timer);
        const expire=()=>{
            const left=expires-Date.now();
            if(left<=0)close();
            else if(!closed)timer=setTimeout(expire,Math.min(left,2147483647));
        };
        expire();
    }
    function close(){
        if(closed)return;
        closed=true;
        clearTimeout(timer);
        detach();
        signal?.removeEventListener('abort',close);
        for(const track of owned){track.enabled=false;track.stop();}
        pc.close();
    }
    try{
        signal?.addEventListener('abort',close,{once:true});
        owned.push(audioTrack.clone());
        owned.push(videoTrack.clone());
        // A successful HTTP answer identifies a session, but only session.started
        // attests to its active configuration. Keep both sources muted until then.
        for(const track of owned)track.enabled=false;
        const audio=pc.addTransceiver(owned[0],{direction:'sendrecv'});
        const video=pc.addTransceiver(owned[1],{direction:'sendonly'});
        video.setCodecPreferences(codecs);
        const events=pc.createDataChannel('oai-events');
        let notify;
        const started=new Promise(resolve=>{notify=resolve;});
        let confirmation;
        const failed=()=>{notify(null);close();};
        function onMessage({data}){
            let e;
            try{e=parseLiveEvent(data);}catch{return failed();}
            if(e&&Object.hasOwn(e,'session_id')&&(!liveIdentity(e.session_id)||
                e.session_id!==(e.type==='session.started'?e.session?.id:confirmation?.id)))return failed();
            if(e?.type==='session.started'){
                if(confirmation)return failed();
                confirmation=e.session;
                notify(confirmation);
            }
            if(e?.type==='session.updated'&&(!confirmation||!e.session||e.session.id!==confirmation.id||
                liveChoices(requested,e.session).length))return failed();
            if(e?.type==='session.updated')bindExpiry(e.session);
            if(['session.closed','error','session.error'].includes(e?.type))failed();
        }
        events.addEventListener('message',onMessage);
        events.addEventListener('close',failed,{once:true});
        events.addEventListener('error',failed,{once:true});
        detach=()=>{
            events.removeEventListener('message',onMessage);
            events.removeEventListener('close',failed);
            events.removeEventListener('error',failed);
        };
        await waitFor(pc.setLocalDescription(await waitFor(pc.createOffer(),stop)),stop);
        const answer=await waitFor(exchange({session:structuredClone(requested),transport:{type:'webrtc',sdp:pc.localDescription.sdp}},stop),stop);
        check(answer?.session&&!liveChoices(requested,answer.session,true).length&&
            answer.transport?.type==='webrtc'&&typeof answer.transport.sdp==='string'&&answer.transport.sdp.trim(),
            'Unconfirmed session or WebRTC answer.');
        await waitFor(pc.setRemoteDescription({type:'answer',sdp:answer.transport.sdp}),stop);
        check([audio,video].every(t=>['sendonly','sendrecv'].includes(t.currentDirection)),'Audio or video refused.');
        const sessionId=answer.session.id;
        check(liveIdentity(sessionId)&&(!Object.hasOwn(answer,'session_id')||answer.session_id===sessionId),'Missing Live identity.');
        const active=await waitFor(started,stop);
        stop.throwIfAborted();
        check(!closed&&active?.id===sessionId&&active.model===requested.model&&events.readyState==='open',
            'No matching session.started for Live video.');
        check(!liveChoices(requested,active).length,'Live configuration missing or different. Media disabled.');
        check(owned.every(track=>track.readyState==='live'),'Live input ended during setup.');
        bindExpiry(answer.session);
        bindExpiry(active);
        check(!closed&&Date.now()<expires,'Expired Live session.');
        for(const track of owned)track.enabled=true;
        const confirmed={type:'session.started',id:sessionId,model:active.model,
            speechEagerness:active.speech_eagerness??null,store:active.store??null,
            includeInputAudio:active.delegation?.responses?.include_input_audio??null};
        let last=0;
        async function sample(){
            // Timer callbacks may be throttled while a tab is hidden or the renderer is busy.
            const stopped=()=>({sessionId,state:'closed',frames:last,receiverContent:'unverified'});
            if(Date.now()>=expires)close();
            if(closed)return stopped();
            let stats;
            try { stats=await pc.getStats(); }
            catch(error) {
                if(Date.now()>=expires)close();
                if(closed)return stopped();
                throw error;
            }
            if(Date.now()>=expires)close();
            if(closed)return stopped();
            const outgoing=[...stats.values()].filter(s=>s.type==='outbound-rtp'&&s.kind==='video'&&s.mid===video.mid);
            const frames=outgoing.reduce((n,s)=>n+(s.framesSent??0),0);
            const bytes=outgoing.reduce((n,s)=>n+(s.bytesSent??0),0);
            const state=closed?'closed':pc.connectionState==='connected'&&live(owned[1],'video')&&frames>last&&bytes>0?'sending':'unconfirmed';
            last=frames;
            return {sessionId,state,frames,bytes,atMs:performance.now(),receiverContent:'unverified'};
        }
        return {sessionId,confirmed,events,sample,close,setVideoEnabled(enabled){
            if(Date.now()>=expires)close();
            check(!closed&&typeof enabled==='boolean'&&owned[1].readyState==='live','Video stopped or invalid flag.');
            owned[1].enabled=enabled;
        }};
    }catch(error){close();throw error;}
}
