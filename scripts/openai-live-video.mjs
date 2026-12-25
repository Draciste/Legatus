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

// Expected markers must be derived independently from the source. Never feed sender observations back as receiver data.
export function compareVideoMarkers(expected,received,sessionId){
    const sane=m=>m&&m.sessionId===sessionId&&typeof m.marker==='string'&&m.marker.trim()&&
        Number.isSafeInteger(m.atMs)&&m.atMs>=0;
    const ordered=xs=>Array.isArray(xs)&&xs.length>0&&xs.length<=512&&xs.every((m,i)=>sane(m)&&(!i||m.atMs>xs[i-1].atMs))&&
        new Set(xs.map(m=>m.marker)).size===xs.length;
    check(typeof sessionId==='string'&&sessionId.trim()&&ordered(expected),'Invalid source markers.');
    const match=ordered(received)&&expected.length===received.length&&expected.every((m,i)=>received[i].marker===m.marker);
    return {match,scope:'supplied-receiver-samples',samples:match?received.length:0,continuousCoverage:false};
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
    const pc=new RTCPeerConnection(),owned=[];
    function close(){
        signal?.removeEventListener('abort',close);
        for(const track of owned)track.stop();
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
        const failed=()=>notify(null);
        function onMessage({data}){
            let e;
            try{e=JSON.parse(data);}catch{return failed();}
            if(e?.type==='session.started')notify(e.session);
            if(['session.closed','error','session.error'].includes(e?.type))failed();
        }
        events.addEventListener('message',onMessage);
        events.addEventListener('close',failed,{once:true});
        events.addEventListener('error',failed,{once:true});
        await waitFor(pc.setLocalDescription(await waitFor(pc.createOffer(),stop)),stop);
        const answer=await waitFor(exchange({session,transport:{type:'webrtc',sdp:pc.localDescription.sdp}},stop),stop);
        check(answer?.session&&(answer.session.model===undefined||answer.session.model===session.model)&&
            answer.transport?.type==='webrtc'&&typeof answer.transport.sdp==='string'&&answer.transport.sdp.trim(),
            'Unconfirmed session or WebRTC answer.');
        await waitFor(pc.setRemoteDescription({type:'answer',sdp:answer.transport.sdp}),stop);
        check([audio,video].every(t=>['sendonly','sendrecv'].includes(t.currentDirection)),'Audio or video refused.');
        const sessionId=answer.session.id;
        check(typeof sessionId==='string'&&sessionId.trim(),'Missing Live identity.');
        const active=await waitFor(started,stop);
        events.removeEventListener('message',onMessage);
        events.removeEventListener('close',failed);
        events.removeEventListener('error',failed);
        stop.throwIfAborted();
        check(active?.id===sessionId&&active.model===session.model&&events.readyState==='open',
            'No matching session.started for Live video.');
        check(owned.every(track=>track.readyState==='live'),'Live input ended during setup.');
        for(const track of owned)track.enabled=true;
        const confirmed={type:'session.started',id:sessionId,model:active.model,
            speechEagerness:active.speech_eagerness??null,store:active.store??null};
        let last=0;
        async function sample(){
            const stats=await pc.getStats();
            const outgoing=[...stats.values()].filter(s=>s.type==='outbound-rtp'&&s.kind==='video'&&s.mid===video.mid);
            const frames=outgoing.reduce((n,s)=>n+(s.framesSent??0),0);
            const bytes=outgoing.reduce((n,s)=>n+(s.bytesSent??0),0);
            const state=pc.connectionState==='connected'&&live(owned[1],'video')&&frames>last&&bytes>0?'sending':'unconfirmed';
            last=frames;
            return {sessionId,state,frames,bytes,atMs:performance.now(),receiverContent:'unverified'};
        }
        return {sessionId,confirmed,events,sample,close,setVideoEnabled(enabled){
            check(typeof enabled==='boolean'&&owned[1].readyState==='live','Video stopped or invalid flag.');
            owned[1].enabled=enabled;
        }};
    }catch(error){close();throw error;}
}
