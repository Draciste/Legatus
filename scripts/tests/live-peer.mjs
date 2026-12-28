// Optional integration test. Use a trusted local Playwright entry point and installed browser.
// No microphone, camera, credentials, application server or remote model.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {compareVideoMarkers} from '../openai-live-video.mjs';

const [entry,channel,ending='conflict',mode='standard']=process.argv.slice(2);
assert.ok(['standard','negotiated'].includes(mode));
assert.ok(['conflict','finish'].includes(ending));
if(!entry||!isAbsolute(entry)||channel&&!['chrome','msedge','chromium'].includes(channel))
    throw Error('Provide the absolute path to the Playwright index.mjs and optionally chrome, msedge or chromium.');
const {chromium}=await import(pathToFileURL(entry).href);
const source=await readFile(new URL('../openai-live-video.mjs',import.meta.url));
const browser=await chromium.launch({headless:true,channel});
try{
    const page=await browser.newPage();
    await page.route(/^https?:/,route=>route.abort());
    const evidence=await page.evaluate(async ([url,ending,mode])=>{
        const {connectLiveVideo}=await import(url);
        const delay=n=>new Promise(r=>setTimeout(r,n));
        const canvas=document.createElement('canvas'),receiver=document.createElement('video');
        canvas.width=160;canvas.height=96;
        const paint=canvas.getContext('2d');
        receiver.muted=true;
        document.body.append(receiver);
        const sample=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
        const peer=new RTCPeerConnection({iceServers:[]});
        const audio=new AudioContext(),silence=audio.createMediaStreamDestination();
        const reply=audio.createMediaStreamDestination(),signal=audio.createBufferSource();
        const buffer=audio.createBuffer(1,audio.sampleRate,audio.sampleRate);
        const values=buffer.getChannelData(0);
        let seed=183;
        for(let i=0;i<values.length;i++){
            seed=(seed*16807)%2147483647;
            values[i]=(seed/2147483647-0.5)*0.4;
        }
        signal.buffer=buffer;signal.loop=true;
        signal.connect(reply);signal.start();
        const audioTrack=silence.stream.getAudioTracks()[0],videoTrack=canvas.captureStream(20).getVideoTracks()[0];
        let call,channel;
        const now=()=>Math.floor(performance.now());
        const session={id:'live_loop',model:'gpt-live-1.2',store:false,status:'active'};
        const dcid=mode==='negotiated'?4:undefined;
        const open=event=>{
            channel=event.channel;
            const start=()=>channel.send(JSON.stringify({type:'session.started',session}));
            if(channel.readyState==='open')start();
            else channel.addEventListener('open',start,{once:true});
        };
        if(dcid===undefined)peer.ondatachannel=open;
        else open({channel:peer.createDataChannel('oai-events',{negotiated:true,id:dcid})});
        peer.ontrack=({track})=>{
            if(track.kind!=='video')return;
            receiver.srcObject=new MediaStream([track]);
            receiver.play().catch(()=>{});
        };
        async function exchange({transport}){
            if(transport.dcid!==dcid)throw Error('Incorrect Live dcid');
            await peer.setRemoteDescription({type:'offer',sdp:transport.sdp});
            peer.addTrack(reply.stream.getAudioTracks()[0]);
            await peer.setLocalDescription(await peer.createAnswer());
            for(let i=0;i<100&&peer.iceGatheringState!=='complete';i++)await delay(35);
            return {session:{id:session.id},transport:{type:'webrtc',sdp:peer.localDescription.sdp}};
        }
        try{
            call=await connectLiveVideo({audioTrack,videoTrack,exchange,dcid});
            if(dcid!==undefined&&(call.events.id!==dcid||!call.events.negotiated||call.confirmed.dcid!==dcid))throw Error('Lost channel');
            await audio.resume();
            const incoming=call.receivedAudioTrack;
            if(!incoming||incoming===audioTrack)throw Error('Missing incoming audio');
            const analyser=audio.createAnalyser(),silencer=audio.createGain();
            silencer.gain.value=0;
            const player=document.createElement('audio');
            player.muted=true;
            player.srcObject=new MediaStream([incoming]);
            document.body.append(player);
            await Promise.race([player.play(),delay(5000).then(()=>{throw Error('Receiver did not start');})]);
            const source=audio.createMediaStreamSource(player.srcObject);
            source.connect(analyser).connect(silencer).connect(audio.destination);
            const samples=new Float32Array(analyser.fftSize);
            let peak=0;
            for(let i=0;i<100&&peak<0.03;i++){
                await delay(25);
                analyser.getFloatTimeDomainData(samples);
                peak=Math.max(peak,...samples);
            }
            const returned=Array.from((await peer.getStats()).values()).find(x=>x.type==='outbound-rtp'&&x.kind==='audio');
            player.pause();player.srcObject=null;player.remove();
            source.disconnect();analyser.disconnect();silencer.disconnect();
            const expected=[],received=[],outbound=[];
            for(const [marker,rgb,on] of [['blue',[0,0,255],true],['paused',[0,0,0],false],['red',[255,0,0],true]]){
                call.setVideoEnabled(on);
                const start=now();
                expected.push({marker,rgb,sessionId:session.id,atMs:start});
                // Keep painting a non-black source throughout the pause.
                const key=marker==='blue'?2:0;
                for(let i=0;i<100;i++){
                    paint.fillStyle=marker==='blue'?'blue':'red';
                    paint.fillRect(0,0,canvas.width,canvas.height);
                    await delay(55);
                    if(receiver.readyState<2)continue;
                    sample.drawImage(receiver,0,0);
                    const channels=Array.from(sample.getImageData(7,7,1,1).data).slice(0,3);
                    if(on?channels[key]<180:channels.some(x=>x>20))continue;
                    received.push({marker,rgb:channels,sessionId:call.sessionId,atMs:now()});
                    break;
                }
                outbound.push(await call.sample());
            }
            const stats=Array.from((await peer.getStats()).values());
            const inbound=stats.find(x=>x.type==='inbound-rtp'&&x.kind==='video');
            const codec=stats.find(x=>x.id===inbound?.codecId)?.mimeType;
            const update=JSON.stringify({type:'session.updated',session}).replace('"store":false','"store":true,"st\\u006fre":false');
            let observed,finish;
            if(ending==='finish'){
                channel.addEventListener('message',({data})=>{
                    const event=JSON.parse(data);
                    if(event.type==='session.close')channel.send(JSON.stringify({type:'session.closed',session,
                        client_event_id:event.event_id,event_id:'close',reason:'close_requested',usage:{seconds:4,video_seconds:3}}));
                });
                call.events.addEventListener('message',({data})=>{observed=JSON.parse(data);});
                finish=await call.finish();
            }else channel.send(update);
            for(let i=0;i<100&&(await call.sample()).state!=='closed';i++)await delay(35);
            return {expected,received,outbound,codec,update,peak,mode,dcid,replyBytes:returned?.bytesSent,ended:call.receivedAudioTrack===null,
                observed,finish,after:await call.sample(),originals:[audioTrack.readyState,videoTrack.readyState]};
        }finally{
            call?.close();
            peer.close();
            receiver.srcObject=null;
            signal.stop();reply.stream.getAudioTracks()[0].stop();
            videoTrack.stop();audioTrack.stop();
            await audio.close();
        }
    },['data:text/javascript;base64,'+source.toString('base64'),ending,mode]);
    console.log(JSON.stringify({browser:browser.version(),...evidence}));
    assert.equal(evidence.codec?.toLowerCase(),'video/h264');
    assert.equal(evidence.after.state,'closed');
    assert.ok(evidence.peak>0.03&&evidence.ended&&evidence.replyBytes>0);
    if(ending==='finish'){
        assert.ok(evidence.finish.closedByService&&evidence.finish.requestedCloseConfirmed);
        assert.equal(evidence.observed?.type,'session.closed');
        assert.deepEqual(evidence.observed.usage,{seconds:4,video_seconds:3});
        assert.deepEqual(evidence.finish.usage.counters,evidence.observed.usage);
    }
    assert.deepEqual(evidence.originals,['live','live']);
    assert.ok(evidence.outbound.some(x=>x.frames>0&&x.bytes>0&&x.state==='sending'));
    assert.equal(evidence.received.length,3);
    const check=rows=>compareVideoMarkers(evidence.expected,rows,'live_loop',{maxChannelDelta:24,maxDelayMs:6000});
    assert.equal(check(evidence.received).match,true);
    for(const [i,row] of evidence.received.entries()){
        const {rgb,atMs}=row;
        assert.ok(atMs>=evidence.expected[i].atMs&&atMs-evidence.expected[i].atMs<=6000);
        assert.equal(rgb.length,3);
        for(let j=0;j<3;j++)assert.ok(Math.abs(rgb[j]-[[0,0,255],[0,0,0],[255,0,0]][i][j])<=24);
        const wrong=structuredClone(evidence.received);
        wrong[i].rgb=[0,255,255];
        assert.equal(check(wrong).match,false);
    }
}finally{
    await browser.close();
}
