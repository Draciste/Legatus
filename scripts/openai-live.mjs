import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { checkPublicationTarget, discardStagedArtifact, openStagedArtifact, pinPublicationTarget, publishFile } from './publish-openai-file.mjs';
import { parseApiJson } from './openai-json.mjs';

const url = 'wss://api.openai.com/v1/live/sessions';
const maxOutputBytes = 16 * 1024 * 1024;
const maxEventCharacters = 1024 * 1024;
const maxSessionEvents = 32 * 1024;
const maxSessionEventCharacters = 64 * 1024 * 1024;
const maxSessionDuration = 120;
const maxTranscriptUnits = 65536;

function wellFormedTranscript(text, truncated) {
    if (truncated && /[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    return { text: text.toWellFormed(), repaired: !text.isWellFormed() };
}

import { liveEvidence } from './openai-contracts.mjs';
import { checkMediaOptions, liveChoices, liveIdentity, liveMeter, liveDelegations } from './openai-live-video.mjs';
export async function runLiveAudio(WebSocketTransport, apiKey, handle, destination, params, signal, receipt, record, target, mediaTiming) {
    const { session, listen_seconds: listenSeconds = 5, retain_partial: retainPartial = false } = params;
    checkMediaOptions(session??{});
    const effective=structuredClone(session??{});
    effective.store??=false;
    const format = effective.audio?.format;
    const modelId = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,120}$/.test(value) ? value : undefined;
    const rate = format?.rate;
    const input = await handle.stat();
    if (!format || format.type !== 'audio/pcm' || ![16000, 24000].includes(rate) || typeof session.model !== 'string' || !session.model.trim() ||
        Object.keys(params).some(key => !['session', 'listen_seconds', 'retain_partial'].includes(key)) ||
        typeof retainPartial !== 'boolean' ||
        !Number.isInteger(listenSeconds) || listenSeconds < 1 || listenSeconds > 30 ||
        !input.isFile() || input.size < 2 || input.size % 2 || input.size > rate * 2 * maxSessionDuration) {
        throw Error('Expected up to 120 seconds of raw mono PCM16, matching session.audio.format, and optional listen_seconds=1..30.');
    }
    receipt.requestedModel = modelId(session.model);
    if (!WebSocketTransport) throw Error('This Node runtime has no qualified Live WebSocket transport.');
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead === header.length && /^(?:RIFF|RIFX|RF64)$/.test(header.toString('ascii', 0, 4))
        && header.toString('ascii', 8, 12) === 'WAVE') {
        throw Error('This is a WAV container. Pass raw PCM without its file header.');
    }
    signal.throwIfAborted();
    if (target) await checkPublicationTarget(target);
    else target = await pinPublicationTarget(destination);
    const temporary = path.join(target.parent, '.legatus-part-' + randomUUID());
    const output = await openStagedArtifact(temporary, 'wx+', target);
    let staged;
    let socket;
    let receivedBytes = 0;
    let outputAudio;
    let receivedEvents = 0;
    let receivedEventCharacters = 0;
    let sentBytes = 0;
    let localCloseRequested = false;
    let reportedFormat;
    let formatRejected = false;
    let inputTranscript = '';
    let outputTranscript = '';
    let inputTruncated = false;
    let outputTruncated = false;
    let finalEvent;
    let usageIssue;
    const meter=liveMeter(),delegations=liveDelegations(effective);
    let start, close, fail;
    const started = new Promise(resolve => { start = resolve; });
    const ended = new Promise(resolve => { close = resolve; });
    const failure = new Promise((resolve, reject) => { fail = reject; });
    let closing = false;
    let transportFailure;
    const stop = error => {
        if (closing) return;
        closing = true;
        transportFailure = error;
        fail(error);
        try { socket?.close(); } catch {}
    };
    const abort = () => stop(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    failure.catch(() => {});
    const awaitSocket = pending => Promise.race([pending, failure]);
    let expires=Infinity;
    const send = body => {
        if(body.type==='session.input_audio.append'&&Date.now()>=expires){
            formatRejected=true;
            throw Object.assign(Error('Expired Live session. Audio stopped.'),{code:'LIVE_SESSION_EXPIRED'});
        }
        signal.throwIfAborted();
        if (transportFailure) throw transportFailure;
        if (socket.readyState !== 1 || socket.bufferedAmount > 256 * 1024) {
            throw Error('The Live audio connection cannot accept more input.');
        }
        socket.send(JSON.stringify(body));
    };
    async function collectOutput(transportError) {
        closing = true;
        const sessionClosed = Boolean(finalEvent);
        const inputComplete = sentBytes === input.size;
        const usageVerified = sessionClosed && !usageIssue;
        const closedNormally = !transportError && sessionClosed && localCloseRequested && finalEvent.reason === 'close_requested';
        const bytes = receivedBytes - receivedBytes % 2;
        let audio = null;
        let outputError;
        const partial = !(closedNormally && inputComplete && bytes > 0 && bytes === receivedBytes);
        try {
            if (!formatRejected && bytes && (!partial || retainPartial)) {
                // Keep a complete authorised result even on a slow disk. Record
                // local overruns separately from interrupted network input.
                const started = performance.now(), interrupted = signal.aborted;
                const pcm = outputAudio.subarray(0, bytes);
                await output.writeFile(pcm);
                await output.sync();
                const sha256 = createHash('sha256').update(pcm).digest('hex');
                await output.close();
                const publication = await publishFile(temporary, destination, { expectedBytes: bytes, expectedSha256: sha256, target });
                if (!interrupted) mediaTiming?.(started, 'local-audio-publication');
                audio = { path: destination, bytes, sha256, publication, format: reportedFormat ?? format,
                    formatSource: reportedFormat ? 'reported' : 'requested', partial };
            }
        } catch (error) { outputError = { category: error.name, code: error.code, publication: error.publication }; }
        const inputText = wellFormedTranscript(inputTranscript, inputTruncated);
        const outputText = wellFormedTranscript(outputTranscript, outputTruncated);
        return { audio, inputTranscript: inputText.text, outputTranscript: outputText.text,
            transcriptTruncated: inputTruncated || outputTruncated,
            ...(inputText.repaired || outputText.repaired ? { transcriptEncodingRepaired: true } : {}),
            usage: usageVerified ? finalEvent.usage : undefined, usageError: usageIssue,
            closeReason: finalEvent?.reason, sessionClosed, localCloseRequested, inputComplete,
            outputComplete: Boolean(audio && !partial), audioReceived: receivedBytes > 0, outputPublished: Boolean(audio),
            applicationComplete: null, sentBytes, receivedBytes, requestedFormat: format, outputError,
            ...(transportError ? { interrupted: true, transportError: { category: transportError.name, code: transportError.code } } : {}) };
    }
    try {
        staged = await output.stat({ bigint: true });
        await record('live_connecting');
        signal.throwIfAborted();
        await record('live_connection_attempted');
        socket = new WebSocketTransport(url, { headers: {
            Authorization: 'Bearer ' + apiKey, 'X-Client-Request-Id': receipt.clientRequestId,
        } });
        socket.addEventListener('open', () => {
            if (closing) return;
            try { send({ type: 'session.start', session: effective }); }
            catch (error) { stop(error); }
        });
        socket.addEventListener('error', () => stop(Error('Live WebSocket transport failed.')));
        socket.addEventListener('close', () => stop(Error('Live disconnected before session.closed.')));
        socket.addEventListener('message', event => {
            if (closing) return;
            try {
                signal.throwIfAborted();
                if (typeof event.data !== 'string' || event.data.length > maxEventCharacters) throw Error('Unexpected Live event size or encoding.');
                if (++receivedEvents > maxSessionEvents) {
                    throw Object.assign(Error('Live session event count exceeded.'), { code: 'LIVE_EVENT_COUNT_LIMIT' });
                }
                receivedEventCharacters += event.data.length;
                if (receivedEventCharacters > maxSessionEventCharacters) {
                    throw Object.assign(Error('Live session event data budget exceeded.'), { code: 'LIVE_EVENT_DATA_LIMIT' });
                }
                const body = parseApiJson(event.data, { preserveNumbers: true });
                if (body.type === 'error' || body.type === 'session.error') throw Object.assign(Error('Live API returned a session error.'),
                    { code: body.error?.code, type: body.error?.type, param: body.error?.param });
                if (Object.hasOwn(body, 'session_id') && (!body.session_id ||
                    body.session_id !== (body.type === 'session.started' ? body.session?.id : receipt.liveSessionId))) {
                    throw Error('Live event reports an inconsistent session identity.');
                }
                if (body.type === 'session.started' || body.type === 'session.updated') {
                    if ((body.type === 'session.started') === Boolean(receipt.liveSessionId))
                        throw Error('Unexpected Live session configuration sequence.');
                    if (modelId(body.session?.model)) receipt.reportedModel = modelId(body.session.model);
                    const id = body.session?.id;
                    if (!liveIdentity(id) || (receipt.liveSessionId && receipt.liveSessionId !== id)) {
                        formatRejected=true;
                        Object.assign(receipt,{reviewConfiguration:true,nextStep:'review',liveInputBytesSent:sentBytes,
                            liveConfiguration:{state:'review',problems:['session-id']}});
                        throw Object.assign(Error('Live session identity is invalid.'),{code:'LIVE_CONFIGURATION_UNCONFIRMED'});
                    }
                    receipt.liveSessionId = id;
                    liveEvidence(receipt,{session:effective},body);
                    const problems=receipt.liveConfiguration.problems;
                    const reported=body.session.audio?.format;
                    if(reported?.type!==format.type || reported.rate!==rate)
                        problems.push(reported==null?'format-unverified':'format-mismatch');
                    if(problems.length){
                        formatRejected=true;
                        receipt.liveConfiguration.state='review';
                        receipt.reviewConfiguration=true;
                        receipt.nextStep='review';
                        receipt.liveInputBytesSent=sentBytes;
                        throw Object.assign(Error('Live configuration missing or different. Audio stopped.'),
                            {code:'LIVE_CONFIGURATION_UNCONFIRMED'});
                    }
                    if(body.session.expires_at!==undefined)expires=Math.min(expires,body.session.expires_at*1000);
                    reportedFormat = { type: reported.type, rate: reported.rate };
                    if(body.type==='session.started')start();
                }
                if (!receipt.liveSessionId && /^session\.(?:output_audio|input_transcript|output_transcript)\./.test(body.type))
                    throw Error('Live media arrived before session.started.');
                if (body.type === 'session.output_audio.delta') {
                    if (typeof body.delta !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.delta)) {
                        throw Error('Live output audio has invalid base64.');
                    }
                    const data = Buffer.from(body.delta, 'base64');
                    if (!data.length || data.toString('base64').replace(/=+$/, '') !== body.delta.replace(/=+$/, '') ||
                        (body.delta.endsWith('=') && body.delta.length % 4 !== 0)) {
                        throw Error('Live output audio has invalid base64.');
                    }
                    if (receivedBytes + data.length > maxOutputBytes) {
                        throw Object.assign(Error('Live output audio budget exceeded.'), { code: 'LIVE_AUDIO_BYTE_LIMIT' });
                    }
                    // Keep one bounded clip. Event fragmentation must not enqueue disk writes.
                    outputAudio ??= Buffer.alloc(maxOutputBytes);
                    data.copy(outputAudio, receivedBytes);
                    receivedBytes += data.length;
                }
                if (typeof body.delta === 'string') {
                    if (body.type === 'session.input_transcript.delta') {
                        inputTruncated ||= inputTranscript.length + body.delta.length > maxTranscriptUnits;
                        inputTranscript += body.delta.slice(0, maxTranscriptUnits - inputTranscript.length);
                    }
                    if (body.type === 'session.output_transcript.delta') {
                        outputTruncated ||= outputTranscript.length + body.delta.length > maxTranscriptUnits;
                        outputTranscript += body.delta.slice(0, maxTranscriptUnits - outputTranscript.length);
                    }
                }
                if (body.type==='response.event'||body.type==='session.delegation.created'){
                    if(!receipt.liveSessionId)throw Error('Live delegation arrived before session.started.');
                    delegations.observe(body);
                    receipt.liveDelegations=delegations.result();
                }
                if (body.type === 'session.usage.updated') {
                    meter.observe(receipt.liveSessionId,body.usage);
                    receipt.liveMeter=meter.result();
                }
                if (body.type === 'session.closed') {
                    if (!receipt.liveSessionId || body.session?.id !== receipt.liveSessionId ||
                        typeof body.reason !== 'string' || !body.reason.trim()) {
                        throw Error('Live terminal event omitted the expected identity or reason.');
                    }
                    // ID-only terminal events add no settings. Explicit contradictions
                    // invalidate the active receipt even after all frames were sent.
                    const issues=liveChoices(effective,body.session,true);
                    const last=body.session.audio?.format;
                    if(last!==undefined&&(last?.type!==format.type||last?.rate!==rate))issues.push('format-mismatch');
                    if(issues.length){
                        formatRejected=true;
                        Object.assign(receipt.liveConfiguration,{state:'review',problems:issues,terminal:true});
                        if(body.session.store!==undefined)receipt.liveConfiguration.storage.reported=body.session.store;
                        Object.assign(receipt,{reviewConfiguration:true,nextStep:'review',liveInputBytesSent:sentBytes});
                        throw Object.assign(Error('Live terminal configuration changed.'),{code:'LIVE_CONFIGURATION_UNCONFIRMED'});
                    }
                    meter.observe(receipt.liveSessionId,body.usage,{final:true});
                    receipt.liveMeter=meter.result();
                    if (receipt.liveMeter.state!=='verified') usageIssue='Unverified Live counters: '+receipt.liveMeter.issues.join(', ');
                    finalEvent = body;
                    closing = true;
                    close();
                }
            } catch (error) { stop(error); }
        });
        await awaitSocket(Promise.race([started, ended]));
        if (!receipt.liveSessionId) throw Error('Live ended before starting.');
        await record('live_started');
        const frame = Buffer.alloc(rate / 5);
        let nextFrameAt = performance.now();
        for (let offset = 0; offset < input.size && !finalEvent; offset += frame.length) {
            const frameBytes = Math.min(frame.length, input.size - offset);
            let copied = 0;
            while (copied < frameBytes) {
                const { bytesRead } = await handle.read(frame, copied, frameBytes - copied, offset + copied);
                if (!bytesRead) throw Error('Live input ended prematurely.');
                copied += bytesRead;
            }
            if (finalEvent) break;
            send({ type: 'session.input_audio.append', audio: frame.subarray(0, frameBytes).toString('base64') });
            sentBytes += frameBytes;
            nextFrameAt += frameBytes * 1000 / (rate * 2);
            await awaitSocket(Promise.race([ended, delay(Math.max(0, nextFrameAt - performance.now()), undefined, { signal })]));
        }
        const silence = Buffer.alloc(frame.length).toString('base64');
        for (let frameNumber = 0; frameNumber < 8 && !finalEvent; frameNumber++) {
            send({ type: 'session.input_audio.append', audio: silence });
            await awaitSocket(Promise.race([ended, delay(100, undefined, { signal })]));
        }
        if (!finalEvent) await awaitSocket(Promise.race([ended, delay(listenSeconds * 1000, undefined, { signal })]));
        if (!finalEvent) {
            localCloseRequested = true;
            send({ type: 'session.close' });
        }
        await awaitSocket(ended);
        receipt.resourceStatus = 'closed';
        receipt.liveCloseReason = finalEvent.reason;
        receipt.liveUsageVerification = usageIssue ? 'invalid' : 'verified';
        if (receipt.liveUsageVerification === 'verified') receipt.liveUsageSeconds = finalEvent.usage.seconds;
        await record('live_closed', { outputBytes: receivedBytes, closeReason: finalEvent.reason });
        return await collectOutput();
    } catch (error) {
        stop(error);
        if (!retainPartial || !socket) throw error;
        return await collectOutput(error);
    } finally {
        closing = true;
        signal.removeEventListener('abort', abort);
        try { socket?.close(); } catch {}
        await output.close().catch(() => {});
        await discardStagedArtifact(temporary, staged, target);
    }
}
