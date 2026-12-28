import {observeSettings,tierName} from './openai-response-context.mjs';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { requireOrdinaryWindowsPath } from './publish-openai-file.mjs';
import { responseUsageIssue } from './openai-response-usage.mjs';
import { responseHandoffIssue, matchesResponseText, trackResponseContent } from './openai-stream-integrity.mjs';
import { parseApiJson } from './openai-json.mjs';

const websocketUrl = 'wss://api.openai.com/v1/responses';
const httpBase = 'https://api.openai.com/v1';
const eventLimit = 1024 * 1024;
const turnLimit = 8 * eventLimit;
const maxOutputTokens = 256;
const expectedText = 'ORCHID-724';
const terminalStatuses = new Map([
    ['response.completed', 'completed'], ['response.failed', 'failed'], ['response.incomplete', 'incomplete'],
]);
const referenceText = Array.from({ length: 36 }, (_, index) =>
    `Sample record ${index + 1} is synthetic and irrelevant to the requested code.`).join('\n');

function safeToken(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,240}$/.test(value) && !value.startsWith('sk-')
        ? value : undefined;
}

function pilotError(code) {
    return Object.assign(Error(code), { pilotCode: code });
}

import {storageIntent} from './openai-retention.mjs';
export function connectWebSocket(Transport, apiKey, clientRequestId, signal, project) {
    const socket = new Transport(websocketUrl, { headers: {
        Authorization: 'Bearer ' + apiKey, 'X-Client-Request-Id': clientRequestId, ...(project?{'OpenAI-Project':project}:{}),
    } });
    let wake;
    let failure;
    let pendingBytes = 0;
    const inbox = [];
    const notify = () => wake?.();
    const fail = code => {
        failure ??= pilotError(code);
        notify();
    };
    const onError = () => fail('websocket_transport_error');
    const onClose = () => fail('websocket_disconnected');
    const onAbort = () => fail('local_deadline');
    const onMessage = event => {
        if (failure) return;
        if (typeof event.data !== 'string' || event.data.length > eventLimit) return fail('invalid_websocket_event');
        const bytes = Buffer.byteLength(event.data);
        if (bytes > eventLimit || pendingBytes + bytes > turnLimit || inbox.length >= 4096) {
            return fail('websocket_event_limit');
        }
        pendingBytes += bytes;
        inbox.push({ text: event.data, bytes });
        notify();
    };
    socket.addEventListener('open', notify);
    socket.addEventListener('error', onError);
    socket.addEventListener('close', onClose);
    socket.addEventListener('message', onMessage);
    signal.addEventListener('abort', onAbort, { once: true });

    async function waitFor(ready) {
        while (!ready()) {
            if (failure) throw failure;
            signal.throwIfAborted();
            await new Promise(resolve => { wake = resolve; });
            wake = undefined;
        }
    }

    return {
        ready: () => waitFor(() => socket.readyState === 1),
        send(text, markDispatch, allowBuffered = false) {
            if (failure) throw failure;
            if (socket.readyState !== 1 || (!allowBuffered && inbox.length)) throw pilotError('unexpected_websocket_state');
            markDispatch();
            socket.send(text);
        },
        hasPendingEvents: () => inbox.length > 0,
        deliverLocal(value) {
            if (failure) return;
            inbox.push({ value, bytes: 0 });
            notify();
        },
        async *events() {
            while (true) {
                await waitFor(() => inbox.length > 0);
                const { text, bytes, value } = inbox.shift();
                pendingBytes -= bytes;
                yield text === undefined ? value : parseApiJson(text, { preserveNumbers: true });
            }
        },
        close() {
            signal.removeEventListener('abort', onAbort);
            socket.removeEventListener('open', notify);
            socket.removeEventListener('error', onError);
            socket.removeEventListener('close', onClose);
            socket.removeEventListener('message', onMessage);
            if (socket.readyState < 2) socket.close();
        },
    };
}

function tokenUsage(usage) {
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    return {
        input: count(usage?.input_tokens), cachedInput: count(usage?.input_tokens_details?.cached_tokens),
        output: count(usage?.output_tokens), reasoningOutput: count(usage?.output_tokens_details?.reasoning_tokens),
        total: count(usage?.total_tokens),
    };
}

function replayItems(items) {
    return items.map(({ created_by, ...item }) => {
        if (item.type === 'message' && item.role === 'assistant') return item;
        if (item.type === 'reasoning' && typeof item.encrypted_content === 'string' && item.encrypted_content) return item;
        throw pilotError('unreplayable_output_item');
    });
}

function totals(arm, expectedTurns) {
    const rows = arm.turns;
    const sum = field => rows.reduce((total, row) => total + (row[field] ?? 0), 0);
    const usage = Object.fromEntries(Object.keys(tokenUsage()).map(key => {
        const total = rows.length === expectedTurns && rows.every(row => row.usage?.[key] != null)
            ? rows.reduce((sum, row) => sum + row.usage[key], 0) : null;
        return [key, Number.isSafeInteger(total) ? total : null];
    }));
    return { requestJsonBytes: sum('requestJsonBytes'), eventJsonBytes: sum('eventJsonBytes'),
        elapsedTurnMs: Math.round(sum('elapsedMs')), usage };
}

export async function runResponsesPilot(client, apiKey, invocation, emit, onDispatch = () => {}) {
    const request = invocation.request;
    if (!request || typeof request !== 'object' || Array.isArray(request) ||
        Object.keys(request).some(key => !['model', 'turns', 'order', 'recoveryProject'].includes(key))) {
        throw Error('Responses pilot accepts model, turns, order and recoveryProject.');
    }
    const {recoveryProject}=request;
    if(recoveryProject!==undefined && (typeof recoveryProject!=='string'||!/^proj_[\w-]{1,190}$/.test(recoveryProject)))
        throw Error('Explicit recovery requires a project ID and stores the synthetic responses.');
    const { model, turns = 2, order = 'http-first' } = request;
    const { timeoutSeconds = 120, checkpointPath } = invocation;
    if (typeof model !== 'string' || !/^[A-Za-z0-9_.:-]{1,240}$/.test(model) || model.startsWith('sk-') ||
        !Number.isInteger(turns) || turns < 2 || turns > 5 ||
        !['http-first', 'websocket-first'].includes(order) || !Number.isInteger(timeoutSeconds) ||
        timeoutSeconds < 1 || timeoutSeconds > 3600) {
        throw Error('Provide a model, 2–5 turns, http-first or websocket-first, and a valid local deadline.');
    }
    if (client.baseURL !== httpBase || typeof client.WebSocketTransport !== 'function' ||
        typeof apiKey !== 'string' || !/^sk-[A-Za-z0-9_-]{16,}$/.test(apiKey)) {
        throw Error('Responses pilot requires the official API client, an API key and the native WebSocket transport.');
    }

    const receipt = { action: 'responses.pilot', storageIntent:storageIntent('responses.pilot',request),pilotId: randomUUID(), projectHint: safeToken(invocation.projectHint) };
    const data = { scope: 'synthetic_prompts', model, order, plannedTurnsPerArm: turns,
        store: Boolean(recoveryProject), serviceTier: 'default', maxOutputTokensPerTurn: maxOutputTokens,
        measurements: {
            payload: 'UTF-8 of compact request and parsed event JSON; excludes framing, headers and compression.',
            latency: 'Per-turn local dispatch to terminal event or failure; WebSocket handshake reported separately.',
            usage: 'API response usage. Capacity and billed cost are not measured by this pilot.',
        },
        arms: { http: { status: 'not_attempted', turns: [] }, websocket: { status: 'not_attempted', turns: [] } },
    };
    const common = { model, store: Boolean(recoveryProject), service_tier: 'default', max_output_tokens: maxOutputTokens,
        include: ['reasoning.encrypted_content'],
        instructions: 'This is a synthetic transport benchmark. Respond with only the requested benchmark code.',
    };
    const signal = AbortSignal.timeout(timeoutSeconds * 1000);
    requireOrdinaryWindowsPath(checkpointPath);
    const checkpoint = checkpointPath && await open(checkpointPath, 'wx', 0o600);
    async function record(phase, fields) {
        if (!checkpoint) return;
        try {
            await checkpoint.writeFile(JSON.stringify({ ...receipt, ...fields, phase, at: new Date().toISOString() }) + '\n');
            await checkpoint.sync();
        } catch {
            data.checkpointWriteFailed = true;
            throw pilotError('checkpoint_write_failed');
        }
    }

    const observedIds = new Set();
    async function runArm(name) {
        const arm = data.arms[name];
        const websocket = name === 'websocket';
        const wsClientRequestId = websocket ? randomUUID() : undefined;
        const armStartedAt = performance.now();
        let connection;
        let previousId;
        const history = [];
        try {
            signal.throwIfAborted();
            if (websocket) {
                arm.clientRequestId = wsClientRequestId;
                const connectingAt = performance.now();
                try {
                    connection = connectWebSocket(client.WebSocketTransport, apiKey, wsClientRequestId, signal, recoveryProject);
                    await connection.ready();
                } finally { arm.handshakeElapsedMs = Math.round(performance.now() - connectingAt); }
            }
            for (let index = 0; index < turns; index++) {
                signal.throwIfAborted();
                const user = { role: 'user', content: index === 0
                    ? `Remember the benchmark code ${expectedText}. Return it now.\n\n${referenceText}`
                    : 'Repeat the benchmark code requested in the first turn.' };
                const row = { pilotArm: name, pilotTurn: index + 1, attemptId: randomUUID(),
                    requestedServiceTier:common.service_tier,storeRequested:common.store,requestedModel:model,
                    clientRequestId: wsClientRequestId ?? randomUUID() };
                arm.turns.push(row);
                const payload = websocket
                    ? { type: 'response.create', ...common, input: [user],
                        ...(previousId ? { previous_response_id: previousId } : {}) }
                    : { ...common, stream: true, input: [...history, user] };
                const expectedParent = payload.previous_response_id ?? null;
                const text = JSON.stringify(payload);
                let dispatch = false;
                let startedAt;
                let stream;
                const markDispatch = () => {
                    startedAt = performance.now();
                    dispatch = true;
                    onDispatch();
                    row.requestJsonBytes = Buffer.byteLength(text);
                };
                try {
                    await record('dispatch_pending', row);
                    signal.throwIfAborted();
                    if (websocket) {
                        connection.send(text, markDispatch);
                        stream = connection.events();
                    } else {
                        markDispatch();
                        const call = client.responses.create(payload, { maxRetries: 0, signal,
                            headers: { 'X-Client-Request-Id': row.clientRequestId, ...(recoveryProject?{'OpenAI-Project':recoveryProject}:{}) } });
                        const raw = client.readResponseEvents ? await call.asResponse() : undefined;
                        const parsed = raw ? undefined : await call.withResponse();
                        const response = raw ?? parsed.response;
                        row.httpStatus = response.status;
                        row.requestId = safeToken(parsed?.request_id ?? response.headers.get('x-request-id'));
                        if (row.httpStatus!==200 || response.headers.has('content-range')) {
                            if(raw) await raw.body?.cancel().catch(()=>{});
                            else parsed.data?.controller?.abort();
                            throw pilotError('unexpected_http_representation');
                        }
                        if (!/^text\/event-stream(?:[;\s]|$)/i.test(response.headers.get('content-type') ?? '')) {
                            throw pilotError('unexpected_http_content_type');
                        }
                        stream = raw ? client.readResponseEvents(raw, signal) : parsed.data;
                    }
                    row.eventJsonBytes = 0;
                    const streamedContent = trackResponseContent();
                    let sequence = 0, contiguous = true;
                    for await (const event of stream) {
                        if (!event || typeof event.type !== 'string') throw pilotError('invalid_response_event');
                        const bytes = Buffer.byteLength(JSON.stringify(event));
                        row.eventJsonBytes += bytes;
                        if (bytes > eventLimit || row.eventJsonBytes > turnLimit) throw pilotError('response_event_limit');
                        if (event.type === 'error') {
                            row.apiErrorCode = safeToken(event.error?.code ?? event.code);
                            row.apiErrorType = safeToken(event.error?.type);
                            if (!row.responseId && (row.apiErrorType === 'invalid_request_error' ||
                                row.apiErrorCode === 'previous_response_not_found')) row.resourceStatus = 'rejected';
                            throw pilotError('api_error_event');
                        }
                        if (event.type === 'response.output_text.delta') {
                            row.firstTextMs ??= Math.round(performance.now() - startedAt);
                        }
                        if (event.type !== 'keepalive') {
                            contiguous &&= event.sequence_number === sequence++;
                            streamedContent.observe(event);
                        }
                        const terminal = terminalStatuses.get(event.type);
                        if (event.type !== 'response.created' && event.type !== 'response.in_progress' && !terminal) continue;
                        const response = event.response;
                        const id = response?.id;
                        if (response?.object !== 'response' || typeof id!=='string' || !/^resp_[A-Za-z0-9_-]{1,235}$/.test(id ?? '') ||
                            (row.responseId && row.responseId !== id) ||
                            (!row.responseId && observedIds.has(id))) throw pilotError('response_identity_mismatch');
                        const firstId = !row.responseId;
                        row.responseId = id;
                        observedIds.add(id);
                        observeSettings(row,{...common,previous_response_id:expectedParent,conversation:null},response);
                        if(row.storeVerification==='conflicting') throw pilotError('response_storage_conflict');
                        if(row.historyIssue) throw pilotError('response_parent_mismatch');
                        if (!terminal && (response.error!=null || response.incomplete_details!=null ||
                            (response.status!=null && !['queued','in_progress'].includes(response.status)))) {
                            row.protocolIssue='inconsistent-progress';
                            throw pilotError('response_progress_conflict');
                        }
                        if (!terminal && Object.hasOwn(response,'model') && response.model!==model)
                            row.earlyModelState='different-identifier';
                        if (terminal) {
                            if (response.status !== terminal) throw pilotError('response_status_mismatch');
                            row.elapsedMs = Math.round(performance.now() - startedAt);
                            row.resourceStatus = terminal;
                            row.reportedModel = safeToken(response.model) ?? row.reportedModel;
                            row.modelState = !row.reportedModel ? 'not-reported' :
                                row.reportedModel === model ? 'exact' : 'different-identifier';
                            const issue = responseUsageIssue(response.usage);
                            row.usage = tokenUsage(issue ? undefined : response.usage);
                            if (issue) row.usageVerification = { state: 'unverified', reason: issue };
                        }
                        if (firstId) await record('response_observed', row);
                        if (!terminal) continue;
                        if (terminal !== 'completed') {
                            row.apiErrorCode = safeToken(response.error?.code ?? response.incomplete_details?.reason);
                            throw pilotError('response_' + terminal);
                        }
                        const outputIssue = responseHandoffIssue(response);
                        if (outputIssue) throw pilotError('invalid_terminal_' + outputIssue.replaceAll('-', '_'));
                        row.streamContentVerification = streamedContent.verify(response, contiguous);
                        if (row.streamContentVerification.state === 'mismatch') {
                            throw pilotError(row.streamContentVerification.reason.replaceAll('-', '_'));
                        }
                        row.expectedOutput = matchesResponseText(response.output,expectedText);
                        await record('response_terminal', row);
                        previousId = id;
                        if (!websocket && index + 1 < turns) history.push(user, ...replayItems(response.output));
                        break;
                    }
                    if (row.resourceStatus !== 'completed') throw pilotError('stream_ended_before_terminal');
                } catch (error) {
                    if(dispatch&&!row.resourceStatus){
                        const disconnectedAt=performance.now();
                        const {measureRecovery}=await import('./openai-recovery.mjs');
                        row.recovery=await measureRecovery({resourceId:row.responseId,stored:common.store,disconnectedAt,expectedParent,
                            conflictingWitness:!!row.protocolIssue||row.storeVerification==='conflicting'||!!row.historyIssue||row.earlyModelState==='different-identifier'||['response_parent_mismatch','response_identity_mismatch'].includes(error.pilotCode),
                            project:recoveryProject,signal,expectedText,expectedModel:model},client);
                    }
                    if (error.streamTypeConflict) row.streamTypeConflict = error.streamTypeConflict;
                    row.localCode = signal.aborted ? 'local_deadline' : error.pilotCode ??
                        (row.streamTypeConflict ? 'stream_event_type_conflict' :
                            error instanceof SyntaxError ? 'invalid_response_event' : 'request_failed');
                    if (Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
                        row.httpStatus = error.status;
                        if (!row.responseId && error.status < 500 && ![408, 409, 425].includes(error.status)) {
                            row.resourceStatus = 'rejected';
                        }
                    }
                    row.apiErrorCode ??= safeToken(error.code);
                    row.requestId ??= safeToken(error.request_id ?? error.headers?.get?.('x-request-id'));
                    if (startedAt !== undefined) row.elapsedMs ??= Math.round(performance.now() - startedAt);
                    row.dispatch = dispatch ? 'attempted' : 'not-attempted';
                    row.outcomeUnconfirmed = dispatch && !row.resourceStatus;
                    await record('error', row).catch(() => {});
                    throw error;
                } finally {
                    if (!websocket) stream?.controller?.abort();
                }
            }
            arm.status = 'completed';
        } catch (error) {
            arm.status = 'stopped';
            arm.localCode = arm.turns.at(-1)?.localCode ??
                (signal.aborted ? 'local_deadline' : error.pilotCode ?? 'connection_setup_failed');
        } finally {
            connection?.close();
            arm.elapsedMs = Math.round(performance.now() - armStartedAt);
        }
    }

    try {
        for (const name of order === 'http-first' ? ['http', 'websocket'] : ['websocket', 'http']) {
            await runArm(name);
            if (data.arms[name].status !== 'completed') break;
        }
    } finally {
        if (checkpoint) {
            try { await checkpoint.close(); }
            catch { data.checkpointWriteFailed = true; }
        }
    }
    const arms = Object.values(data.arms);
    for (const arm of arms) arm.totals = totals(arm, turns);
    data.transportCompleted = arms.every(arm => arm.status === 'completed');
    data.expectedOutputsMatched = data.transportCompleted ? arms.every(arm => arm.turns.every(row => row.expectedOutput)) : null;
    const rows = arms.flatMap(arm => arm.turns);
    data.transportComparable = data.expectedOutputsMatched === true;
    data.modelState = rows.some(row => ['conflicting','invalid'].includes(row.modelVerification)) ? 'conflicting' :
        rows.some(row => row.modelState === 'different-identifier') ? 'different-identifier' :
        !data.transportCompleted || rows.some(row => row.modelState !== 'exact') ? 'unconfirmed' : 'exact';
    const tiers=new Set(rows.map(r=>tierName(r.reportedServiceTier)).filter(t=>t!==undefined));
    data.tierState=rows.some(r=>['conflicting','invalid'].includes(r.tierVerification))||tiers.size>1?
        'inconsistent':!data.transportCompleted||rows.some(row=>row.reportedServiceTier===undefined)?'not-reported':'consistent';
    data.storageState=rows.some(r=>r.storeVerification==='conflicting')?'conflicting':
        !data.transportCompleted||rows.some(r=>r.storeVerification!=='matching')?'not-reported':'matching';
    data.comparisonBasis=data.tierState==='consistent'&&data.storageState==='matching'?'reported':
        data.tierState==='inconsistent'||data.storageState==='conflicting'?'conflicting':'requested-only';
    data.pricingVerified=false;
    data.comparisonAvailable = data.transportComparable && data.modelState === 'exact' && data.comparisonBasis!=='conflicting';
    data.usageState = arms.some(arm => arm.turns.some(row => row.usageVerification?.state === 'unverified')) ? 'unverified'
        : arms.every(arm => arm.totals.usage.total !== null) ? 'verified' : 'incomplete';
    if (!data.transportCompleted || data.checkpointWriteFailed) data.status = 'partial';
    else data.status = data.comparisonAvailable ? 'completed' : 'comparison_failed';
    receipt.storageVerification=data.storageState;
    const recoveries=rows.map(row=>row.recovery?.state).filter(Boolean);
    receipt.retrieval=!recoveries.length?'not-tested':recoveries.every(s=>s==='recovered')?'recovered':'unverified';
    receipt.outcomeUnconfirmed = arms.some(arm => arm.turns.some(row => row.outcomeUnconfirmed));
    await emit({ kind: 'result', receipt, data });
    if (data.status !== 'completed') process.exitCode = 1;
}
