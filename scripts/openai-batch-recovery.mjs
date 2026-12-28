import {dialogueInputIssues} from './openai-response-dialogue.mjs';
import {observeHistory} from './openai-response-context.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { parseApiJson } from './openai-json.mjs';
import { checkPublicationTarget, discardStagedArtifact, openStagedArtifact, pinPublicationTarget, publishFile } from './publish-openai-file.mjs';
import { maxArtifactBytes } from './openai-local-limits.mjs';
import { responseOutputIssue, responseOutputKinds, visibleText, replayTool, mediaUrl, inputPart } from './openai-stream-integrity.mjs';
import { checkImageEdit,editSourceIssue,validImageReference } from './openai-contracts.mjs';
import { embeddingIssue, embeddingInputIssue, embeddingLimits, embeddingProfileFor, moderationIssue, moderationProfileFor, validImageResult } from './openai-result-validation.mjs';
import { verifyImageStructure, rasterFormat, imageSizeEvidence } from './openai-image-structure.mjs';

import { responseUsageIssue } from './openai-response-usage.mjs';

const maxRows = 50000;
const maxLineBytes = 16 * 1024 * 1024;
const terminalStates = new Set(['completed', 'failed', 'expired', 'cancelled']);

export function batchCountIssue(batch, required = false) {
    const counts = batch.request_counts;
    if (counts === undefined) return required ? 'counts-unavailable' : undefined;
    if (!counts || typeof counts !== 'object' || Array.isArray(counts) ||
        ![counts.total, counts.completed, counts.failed].every(value => Number.isSafeInteger(value) && value >= 0)) {
        return 'count-format';
    }
    const remaining = counts.total - counts.completed - counts.failed;
    if (remaining < 0 || (batch.status === 'completed' && remaining !== 0)) return 'count-total';
}

function requireDownload(receipt, fileId) {
    if (Number.isSafeInteger(receipt?.bytes) && receipt.bytes > maxArtifactBytes) {
        throw Error('Artifact is over the local 1 GiB streaming limit. Retain it for separate review.');
    }
    if (typeof fileId !== 'string' || !/^file[-_][A-Za-z0-9_-]+$/.test(fileId) ||
        !receipt || receipt.fileId !== fileId || receipt.error ||
        typeof receipt.path !== 'string' || !Number.isSafeInteger(receipt.bytes) ||
        receipt.bytes < 0 || typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.sha256)) {
        throw Error('Collect the matching file with its current files.content or batches.wait receipt, including SHA-256.');
    }
    assertReceipt(receipt);
    if ([receipt.requestedId, receipt.resourceId].some(id => id != null && id !== fileId)) {
        throw Error('Conflicting File identity on download.');
    }
    return receipt;
}

function assertBatchBinding(part, batch) {
    for (const item of [part, part?.receipt, part?.data]) {
        if (item?.batchId != null && item.batchId !== batch.id)
            throw Error('Conflicting Batch identity on transfer.');
    }
}

async function scanArtifact(artifact, onRow, signal) {
    const file = await open(artifact.path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const checksum = createHash('sha256');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let rows = 0;
    let fragments = [];
    let lineBytes = 0;
    function consume(piece) {
        if (piece.length) fragments.push(piece);
        lineBytes += piece.length;
        if (lineBytes > maxLineBytes) throw Error('JSONL line is over 16 MiB.');
    }
    async function finishLine() {
        const text = decoder.decode(Buffer.concat(fragments, lineBytes));
        fragments = [];
        lineBytes = 0;
        if (!text.trim()) return;
        if (++rows > maxRows) throw Error('JSONL exceeds 50,000 data rows.');
        const row = parseBatchJson(text);
        if (typeof row?.custom_id !== 'string' || !visibleText(row.custom_id) || row.custom_id.length > 1024) {
            const codes = typeof row?.custom_id === 'string' && !visibleText(row.custom_id) ?
                [...row.custom_id.slice(0,12)].map(c=>'U+'+c.codePointAt(0).toString(16).toUpperCase().padStart(4,'0')) : [];
            throw Error('JSONL contains an invalid custom_id.' + (codes.length ? ' ' + codes.join(' ') : ''));
        }
        await onRow(row, text.trimEnd());
    }
    try {
        const info = await file.stat();
        if (!info.isFile() || info.size !== artifact.bytes) throw Error('Artifact size differs from the recorded download.');
        signal?.throwIfAborted(); // already aborted streams can emit before the iterator attaches
        for await (const chunk of file.createReadStream({ autoClose: false, signal })) {
            bytes += chunk.length;
            if (bytes > artifact.bytes) throw Error('Artifact grew during reading.');
            checksum.update(chunk);
            let start = 0;
            for (let position = chunk.indexOf(10); position !== -1; position = chunk.indexOf(10, start)) {
                consume(chunk.subarray(start, position));
                await finishLine();
                start = position + 1;
            }
            consume(chunk.subarray(start));
        }
        if (lineBytes) await finishLine();
        if (bytes !== artifact.bytes || checksum.digest('hex') !== artifact.sha256) {
            throw Error('Artifact bytes differ from the recorded download.');
        }
    } finally {
        await file.close();
    }
    return rows;
}

function classifyResultRow(row, batchStatus) {
    const status = row.response?.status_code;
    if (Number.isInteger(status) && status >= 200 && status < 300 && row.error == null && row.response?.body != null) {
        return 'returned';
    }
    const error = row.error;
    if (row.response === null && error && typeof error === 'object' && !Array.isArray(error) &&
        typeof error.code === 'string' && error.code.trim()) {
        return batchStatus === 'expired' && error.code === 'batch_expired' ? 'expiredUnexecuted' : 'reviewError';
    }
    if (Number.isInteger(status) && status >= 400 && status < 600 && error == null && row.response.body != null) {
        return 'reviewError';
    }
    throw Error('A result row did not establish a response or a known error.');
}

function classifyArtifactRow(row, batchStatus, kind) {
    const result = classifyResultRow(row, batchStatus);
    if ((kind === 'output') !== (result === 'returned')) throw Error('Unexpected Batch result file for this row.');
    return result;
}

function validInputRow(row, endpoint) {
    return row.method === 'POST' && row.url === endpoint &&
        row.body && typeof row.body === 'object' && !Array.isArray(row.body);
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonemptyRows = (rows, valid) => Array.isArray(rows) && rows.length > 0 && rows.every(valid);
const imageEndpoints = new Set(['/v1/images/generations', '/v1/images/edits']);
const nonblank = value => typeof value === 'string' && Boolean(value.trim());
function functionCall(call) {
    if (!object(call) || !nonblank(call.name) || typeof call.arguments !== 'string') return false;
    try { return object(parseApiJson(call.arguments, { preserveNumbers: true })); } catch { return false; }
}
function validChatCalls(calls) {
    const ids = new Set();
    return nonemptyRows(calls, call => {
        if (!visibleText(call?.id) || ids.has(call.id)) return false;
        ids.add(call.id);
        return call.type === 'function' ? functionCall(call.function) :
            call.type === 'custom' && visibleText(call.custom?.name) && typeof call.custom?.input === 'string';
    });
}
function promptCount(prompt) {
    if (typeof prompt === 'string') return visibleText(prompt) ? 1 : -1;
    if (!Array.isArray(prompt) || !prompt.length) return -1;
    const tokens = a => Array.isArray(a) && a.length && a.every(t => Number.isSafeInteger(t) && t >= 0);
    if (tokens(prompt)) return 1;
    return prompt.every(t => typeof t === 'string') || prompt.every(tokens) ? prompt.length : -1;
}

function completionOutput(body, expected, chat) {
    const kinds = new Set();
    const indexes = new Set();
    if (body.object !== (chat ? 'chat.completion' : 'text_completion') || !Array.isArray(body.choices) || !body.choices.length ||
        (expected?.count !== undefined && body.choices.length !== expected.count)) return 'invalidResponseOutputs';
    for (const choice of body.choices) {
        if (!Number.isSafeInteger(choice?.index) || choice.index < 0 || choice.index >= body.choices.length ||
            indexes.has(choice.index)) return 'invalidResponseOutputs';
        indexes.add(choice.index);
        const reason = choice.finish_reason;
        if (!chat && typeof choice.text !== 'string') return 'invalidResponseOutputs';
        const message = choice.message;
        if (chat && (!object(message) || message.role !== 'assistant' || (message.refusal != null && !visibleText(message.refusal)) ||
            (message.content != null && typeof message.content !== 'string'))) return 'invalidResponseOutputs';
        if (reason === 'length' || reason === 'content_filter') kinds.add('nonfinalResponses');
        else if (chat && nonblank(message.refusal)) kinds.add('refusalResponses');
        else if (chat && ['tool_calls', 'function_call'].includes(reason)) {
            const valid = reason === 'function_call' ? functionCall(message.function_call) : validChatCalls(message.tool_calls);
            if (!valid) return 'invalidResponseOutputs';
            kinds.add('toolActionResponses');
        } else if (reason === 'stop') {
            if (chat && (message.tool_calls != null || message.function_call != null)) return 'invalidResponseOutputs';
            if (!visibleText(chat ? message.content : choice.text)) kinds.add('emptyResponseOutputs');
        } else return 'invalidResponseOutputs';
    }
    return ['nonfinalResponses', 'refusalResponses', 'toolActionResponses', 'emptyResponseOutputs']
        .find(kind => kinds.has(kind)) ?? (expected?.count === undefined ? 'unboundResponseOutputs' : 'verifiedResponseOutputs');
}

function imageOutput(body, expected) {
    if (!nonemptyRows(body.data, image => validImageResult(image, expected?.representation)) ||
        (expected?.count !== undefined && expected.count !== body.data.length)) return 'invalidResponseOutputs';
    for (const image of body.data) {
        if (!image.b64_json) continue;
        const bytes = Buffer.from(image.b64_json, 'base64');
        const format = rasterFormat(bytes);
        if (!format || expected?.format && format !== expected.format) return 'invalidResponseOutputs';
        try {
            const dimensions = verifyImageStructure(bytes, format);
            if (imageSizeEvidence(dimensions, expected?.size, body.size).state === 'mismatch') return 'invalidResponseOutputs';
        } catch { return 'invalidResponseOutputs'; }
    }
    if (body.data.some(image => image.url)) return 'referenceResponseOutputs';
    return expected?.count === undefined ? 'unboundResponseOutputs' : 'verifiedResponseOutputs';
}

function batchOutput(endpoint, response, expected) {
    const body = response.body;
    if (![200,201].includes(response.status_code)) return 'nonfinalResponses';
    if (!object(body) || body.error != null) return 'invalidResponseOutputs';
    if (endpoint === '/v1/chat/completions' || endpoint === '/v1/completions')
        return completionOutput(body, expected, endpoint === '/v1/chat/completions');
    if (endpoint === '/v1/embeddings') return embeddingIssue(body, expected) ? 'invalidResponseOutputs' :
        expected?.count === undefined ? 'unboundResponseOutputs' : 'verifiedResponseOutputs';
    if (endpoint === '/v1/moderations') return moderationIssue(body, expected ?? {}) ? 'invalidResponseOutputs' :
        expected?.count === undefined ? 'unboundResponseOutputs' : 'verifiedResponseOutputs';
    if (imageEndpoints.has(endpoint)) return imageOutput(body, expected);
    if (endpoint !== '/v1/responses') return 'unassessedResponseOutputs';
    if (body.object !== 'response') return 'invalidResponseOutputs';
    if (['queued', 'in_progress', 'incomplete', 'failed', 'cancelled'].includes(body.status)) return 'nonfinalResponses';
    if (body.status !== 'completed' || responseOutputIssue(body)) return 'invalidResponseOutputs';
    const kinds = responseOutputKinds(body);
    if (kinds.includes('approval-required')) return 'approvalRequiredResponses';
    if (kinds.includes('tool-failed')) return 'failedToolResponses';
    if (kinds.includes('tool-pending')) return 'pendingToolResponses';
    if (kinds.includes('tool-unverified')) return 'unverifiedToolResponses';
    if (kinds.includes('empty')) return 'emptyResponseOutputs';
    if (kinds.includes('refusal')) return 'refusalResponses';
    if (kinds.includes('tool-call')) return 'toolActionResponses';
    return 'verifiedResponseOutputs';
}

// Track all bindings even after the bounded example list fills. Reclassify
// the first occurrence as well as later ones without retaining response bodies.
function bindings() {
    return { keys: new Map(), conflicts: new Set(), verified: new Set(), warnings: [], warningCounts:{missing:0,reused:0}, parameters: {}, usage: {} };
}

function recordIds(index, row, responseId) {
    const id = row.custom_id;
    for (const [kind, value] of [['line', row.id], ['request', row.response?.request_id], ['response', responseId]]) {
        if (!nonblank(value)) {
            if (kind === 'line' || kind === 'request' && row.response) {
                index.warningCounts.missing++;
                if(index.warnings.length<12)index.warnings.push({kind,customId:id,reason:'missing-or-invalid'});
            }
            continue;
        }
        const key = kind + ':' + value;
        const first = index.keys.get(key);
        if (!index.keys.has(key)) index.keys.set(key, id);
        else if (kind === 'response') {
            index.conflicts.add(first);
            index.conflicts.add(id);
        } else {
            index.warningCounts.reused++;
            if(index.warnings.length<12)index.warnings.push({kind,first,customId:id,reason:'reused'});
        }
    }
}

function checkBinding(index, row, endpoint, expected) {
    const body = row.response.body;
    const completion = endpoint === '/v1/chat/completions' || endpoint === '/v1/completions';
    recordIds(index, row, completion || endpoint === '/v1/responses' ? body?.id : null);
    if (endpoint !== '/v1/responses' && !completion) return;
    const raw = body?.usage;
    const usageRecord = completion && raw != null ? {
        input_tokens: raw.prompt_tokens, output_tokens: raw.completion_tokens, total_tokens: raw.total_tokens,
        input_tokens_details: raw.prompt_tokens_details, output_tokens_details: raw.completion_tokens_details
    } : raw;
    const usage = raw == null ? 'not-reported' : responseUsageIssue(usageRecord) ? 'invalid' : 'consistent';
    index.usage[usage] = (index.usage[usage] ?? 0) + 1;
    const pattern = endpoint === '/v1/chat/completions' ? /^chatcmpl[-_][A-Za-z0-9_-]+$/ :
        completion ? /^cmpl[-_][A-Za-z0-9_-]+$/ : /^resp_[A-Za-z0-9_-]+$/;
    let review = !nonblank(body?.id) || !pattern.test(body.id) ? 'response-identity-unverified'
        : usage === 'invalid' ? 'invalid-response-usage' : undefined;
    if (!expected || !body) return review;
    for (const [key, requested, reported] of [['model', expected.model, body.model],
        ['effort', expected.effort, completion ? body.reasoning_effort : body.reasoning?.effort]]) {
        const state = !nonblank(requested) ? 'not-requested' : !nonblank(reported) ? 'not-reported'
            : reported === requested ? 'exact' : 'different-identifier';
        const label = key + '-' + state;
        index.parameters[label] = (index.parameters[label] ?? 0) + 1;
        if (state === 'different-identifier' || state === 'not-reported' || key === 'model' && state === 'not-requested') review ??= label;
    }
    if (endpoint === '/v1/responses' && (expected.previous != null || body.previous_response_id != null)) {
        const label = expected.previous == null ? 'previous-not-requested' :
            body.previous_response_id === undefined ? 'previous-not-reported' :
            nonblank(expected.previous) && body.previous_response_id === expected.previous ? 'previous-exact' : 'previous-mismatch';
        index.parameters[label] = (index.parameters[label] ?? 0)+1;
        if (label!=='previous-exact') review ??= label;
    }
    if (endpoint === '/v1/responses') {
        const scope={};
        const issue=observeHistory(scope,{conversation:expected.conversation,previous_response_id:expected.previous},body);
        if (expected.conversation!=null || body.conversation!=null || issue && expected.previous==null && body.previous_response_id==null) {
            const label=issue?'conversation-mismatch':body.conversation==null?'conversation-not-reported':
                expected.conversation==null?'conversation-not-requested':'conversation-exact';
            index.parameters[label]=(index.parameters[label]??0)+1;
            if(label!=='conversation-exact')review??=label;
        }
    }
    if (endpoint === '/v1/responses' && expected.store !== undefined) {
        const label = typeof expected.store !== 'boolean' ? 'store-invalid-request' :
            body.store === undefined ? 'store-not-reported' : expected.store === body.store ? 'store-exact' : 'store-mismatch';
        index.parameters[label] = (index.parameters[label] ?? 0) + 1;
        if (label !== 'store-exact') review ??= label;
    }
    return review;
}

function finishBindings(index, checks, issues, rows) {
    for (const customId of index.conflicts) {
        if (index.verified.has(customId)) checks.verifiedResponseOutputs--;
        if (rows?.get(customId) === 'returned') rows.set(customId, 'reviewOutput');
        if (issues.length < 12) issues.push({ customId, issue: 'duplicate-response-id' });
    }
    return { conflictingResponseRows: index.conflicts.size, warnings: index.warnings, warningCounts:index.warningCounts, parameters: index.parameters, usage: index.usage };
}

// Minimum input check only. Never infer retry permission from a bad output.
function retryInput(x) {
    if (!object(x) || !visibleText(x.type)) return false;
    if (x.type==='additional_tools') return x.role==='developer' && Array.isArray(x.tools) && x.tools.every(replayTool);
    if (Object.hasOwn(x,'role')) return false;
    switch(x.type) {
        case 'program_output': return [x.id,x.call_id].every(visibleText) && typeof x.result==='string' && ['completed','incomplete'].includes(x.status);
        case 'program': return [x.code,x.call_id,x.fingerprint,x.id].every(visibleText);
        case 'function_call_output': case 'custom_tool_call_output':
            return visibleText(x.call_id) &&
                (typeof x.output==='string'||nonemptyRows(x.output,inputPart));
        case 'item_reference': return visibleText(x.id);
        case 'function_call': return visibleText(x.name) && visibleText(x.call_id) && typeof x.arguments==='string';
        case 'custom_tool_call': return visibleText(x.name) && visibleText(x.call_id) && typeof x.input==='string';
        case 'computer_call_output': return visibleText(x.call_id) && x.output?.type==='computer_screenshot' &&
            (visibleText(x.output.file_id)||mediaUrl(x.output.image_url));
        case 'mcp_approval_response': return visibleText(x.approval_request_id) && typeof x.approve==='boolean';
        default: return Object.keys(x).length>1 && (x.id==null || visibleText(x.id)) && ['reasoning','compaction',
            'computer_call','code_interpreter_call','web_search_call','file_search_call','image_generation_call','shell_call',
            'local_shell_call','shell_call_output','local_shell_call_output','mcp_call','mcp_list_tools','mcp_approval_request',
            'apply_patch_call','apply_patch_call_output','tool_search_call','tool_search_output','clock_call','clock_call_output',
            'current_time_reminder','reasoning_deadline','video_read_call','video_read_call_output','video_metadata_call','video_metadata_call_output'].includes(x.type);
    }
}
// Shared, local preflight. Unknown future features are not a promise of
// compatibility. Batch replay also requires an independently safe input shape.
import {toolsIssue} from './openai-contracts.mjs';
export function responseIssues(body,batch=false,options={}) {
    const issueTools=toolsIssue(body);
    const issues=dialogueInputIssues(body,options);
    if(Object.hasOwn(body,'stream_id'))issues.push('stream_id');
    if(body.multi_agent!==undefined && !(options.multiAgent||options.count && !batch))issues.push('multi_agent: use responses.multiagent.create');
    const issue=path=>issues.push(path);
    if(issueTools) issue(issueTools);
    if(body.prompt!=null) issue('prompt');
    if(body.model!==undefined&&!visibleText(body.model)) issue('model');
    if(body.previous_response_id!=null && body.conversation!=null) issue('conversation');
    if(body.max_output_tokens!=null && (!Number.isSafeInteger(body.max_output_tokens)||body.max_output_tokens<1)) issue('max_output_tokens');
    for(const [k,max] of [['temperature',2],['top_p',1]]) {
        const v=body[k];
        if(v!=null && !(batch && JSON.isRawJSON(v)) && (!Number.isFinite(v)||v<0||v>max)) issue(k);
    }
    const astra=/^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$/.test(body.model);
    if(body.reasoning!=null && !object(body.reasoning)) issue('reasoning');
    if(body.reasoning?.summary!=null && !visibleText(body.reasoning.summary)) issue('reasoning.summary');
    if(body.metadata!=null && (!object(body.metadata) ||
        Object.values(body.metadata).some(v=>typeof v!=='string'))) issue('metadata');
    const format=body.text?.format;
    if(format?.type==='json_schema'){
        if(!visibleText(format.name)) issue('text.format.name');
        if(!object(format.schema)) issue('text.format.schema');
    }
    const effort=body.reasoning?.effort;
    if(effort!=null && !['low','medium','high','xhigh','max',...astra?[]:['none','minimal']].includes(effort)) issue('reasoning.effort');
    if(astra && body.reasoning?.mode==='pro') issue('reasoning.mode');
    if(astra && body.service_tier==='ultrafast'||/^gpt-6\.[23]-/.test(body.model)&&body.service_tier==='flex') issue('service_tier');
    const persistent=body.reasoning?.experimental?.persistent;
    const tool=(type,execution)=>Array.isArray(body.tools)&&body.tools.some(t=>t?.type===type&&(!execution||t.execution===execution));
    if(persistent!=null && (!astra || persistent.deadline!=='24h' || effort!==undefined || !tool('clock') || batch))
        issue('reasoning.experimental.persistent');
    if(body.background_options!=null && (batch || body.background!==true || !object(body.background_options) ||
        body.background_options.completion_window!=='soonest' && (body.stream===true ||
        !['2h','8h'].includes(body.background_options.completion_window) ||
        body.service_tier!=null && !['auto','default'].includes(body.service_tier)))) issue('background_options.completion_window');
    const approvals = new Set();
    if(Array.isArray(body.input)) for(const [i,x] of body.input.entries()){
        const prefix='input['+i+']';
        if(!object(x)){issue(prefix);continue;}
        if(x.type!==undefined && !visibleText(x.type)) issue(prefix+'.type');
        // A decision is scoped to this request. A later copy, even if it
        // agrees, is not a second independent authorization.
        if (x.type === 'mcp_approval_response') {
            if (!visibleText(x.approval_request_id) || approvals.has(x.approval_request_id))
                issue(prefix+'.approval_request_id');
            else approvals.add(x.approval_request_id);
            if (typeof x.approve !== 'boolean') issue(prefix+'.approve');
        }
        if(batch && x.type==='function_call'){
            try{if(typeof x.arguments!=='string'||!object(parseApiJson(x.arguments))) issue(prefix+'.arguments');}
            catch{issue(prefix+'.arguments');}
        }
        if(x.type==='function_call_output' && !visibleText(x.call_id)) issue(prefix+'.call_id');
        const message=x.type==='message'||x.type===undefined;
        const key=message?'content':'output';
        if(!message&&!['function_call_output','custom_tool_call_output'].includes(x.type)) continue;
        if(!Array.isArray(x[key])) continue;
        for(const [j,v] of x[key].entries()){
            if(!object(v)||['text','image_url'].includes(v.type)||v.type==='output_text' && x.role!=='assistant' ||
                ['input_audio','input_video_reference'].includes(v.type) &&
                (!inputPart(v)||message && x.role!=='user'||batch ||
                    v.type==='input_video_reference'&&!tool('video_read',v.execution)))
                issue(prefix+'.'+key+'['+j+']');
        }
    }
    return issues;
}
function retryField(endpoint,body) {
    for(const key of ['max_output_tokens','max_tokens','max_completion_tokens','n'])
        if(Object.hasOwn(body,key)&&(!Number.isSafeInteger(body[key])||body[key]<=0)) return key;
    if(body.model!==undefined && !visibleText(body.model)) return 'model';
    if(body.stream!==undefined && body.stream!==false) return 'stream';
    if(endpoint==='/v1/responses'){
        if(body.background!==undefined && body.background!==false) return 'background';
    }
    if(imageEndpoints.has(endpoint)){
        if(!visibleText(body.prompt))return 'prompt';
        if(endpoint.endsWith('/edits')){
            try { checkImageEdit(body,false,false); }
            catch { return body.encrypted_edit_state!==undefined?'encrypted_edit_state':
                body.previous_request_id!==undefined?'previous_request_id':'store'; }
            const issue=editSourceIssue(body);
            if(issue)return issue;
            if(body.markup!=null && (body.mask!=null||!validImageReference(body.markup)))return 'markup';
            if(body.mask!=null && !validImageReference(body.mask))return 'mask';
        }
    }
    if(endpoint==='/v1/embeddings'){
        const inputIssue=embeddingInputIssue(body.input);
        if(inputIssue)return inputIssue;
        if(body.dimensions!=null && (!Number.isSafeInteger(body.dimensions)||body.dimensions<1)) return 'dimensions';
        if(body.encoding_format!=null && !['float','base64'].includes(body.encoding_format)) return 'encoding_format';
        if(Array.isArray(body.input)){
            const bad=body.input.findIndex(v=>typeof v==='string'&&!visibleText(v));
            if(bad>=0) return 'input['+bad+']';
        }
    }
    for (const [k,min,max] of [['temperature',0,2],['top_p',0,1]]) {
        if (body[k]==null) continue;
        // parseBatchJson preserves unrepresentable numeric literals. Keep the original line untouched.
        const raw=JSON.isRawJSON(body[k]) ? body[k].rawJSON : undefined;
        const v=raw===undefined?body[k]:Number(raw);
        if (!Number.isFinite(v) || v < min || v > max) return k;
        if (raw) {
            // At a rounded integer boundary, compare the significant digits before accepting.
            const digits = raw.split(/e/i)[0].replace(/[-.]/g,'').replace(/^0+|0+$/g,'');
            if (raw.startsWith('-') && digits || v === max && digits[0] === String(max) && digits.length > 1) return k;
        }
    }
    if (body.parallel_tool_calls!=null && typeof body.parallel_tool_calls!=='boolean') return 'parallel_tool_calls';
    if (body.include!=null && (!Array.isArray(body.include)|| !body.include.every(visibleText))) return 'include';
    if (body.tools!=null) {
        if (!Array.isArray(body.tools)) return 'tools';
        const i=body.tools.findIndex(t=>endpoint==='/v1/chat/completions' && ['function','custom'].includes(t?.type)
            ? !replayTool({...t[t.type],type:t.type}) : !replayTool(t));
        if (i>=0) return 'tools['+i+']';
    }
    if (endpoint==='/v1/responses' && Object.hasOwn(body,'stream_id'))return 'stream_id';
    if (endpoint==='/v1/responses' && Array.isArray(body.input)) {
        const i=body.input.findIndex(x=>x?.type && x.type!=='message' && !retryInput(x));
        if (i>=0) return 'input['+i+']';
    }
    if (!retryShape(endpoint,body)) return endpoint.includes('chat/') ? 'messages' : endpoint.includes('completions') ? 'prompt' : 'input';
}
function retryShape(endpoint, body) {
    const chat = endpoint === '/v1/chat/completions';
    const message = x => object(x) && (['user','developer','system','assistant'].includes(x.role) ||
        chat && (x.role === 'tool' && visibleText(x.tool_call_id) || x.role === 'function' && visibleText(x.name))) &&
        (x.tool_calls == null || chat && x.role === 'assistant' && validChatCalls(x.tool_calls)) &&
        (x.function_call == null || chat && x.role === 'assistant' && functionCall(x.function_call)) &&
        (visibleText(x.content) || Array.isArray(x.content) && x.content.length > 0 &&
            x.content.every(v => object(v) && nonblank(v.type) &&
                (!chat ? (v.type==='output_text' ? x.role==='assistant' && visibleText(v.text) : inputPart(v)) :
                    x.role!=='user' ? v.type==='text' && visibleText(v.text) :
                    v.type==='image_url' ? mediaUrl(v.image_url?.url) :
                    v.type==='input_audio' ? visibleText(v.input_audio?.data) && visibleText(v.input_audio?.format) :
                    v.type==='text' && visibleText(v.text))) ||
            x.role === 'assistant' && x.content == null && (x.tool_calls != null || x.function_call != null));
    if (['max_output_tokens','max_tokens','max_completion_tokens','n'].some(key =>
        Object.hasOwn(body,key) && (!Number.isSafeInteger(body[key]) || body[key] <= 0)) ||
        (body.model !== undefined && !nonblank(body.model)) ||
        (body.tools !== undefined && (!Array.isArray(body.tools) || !body.tools.every(t => object(t) && nonblank(t.type)))) ||
        (body.instructions != null && typeof body.instructions !== 'string')) return false;
    if ((body.stream !== undefined && body.stream !== false) ||
        (body.store !== undefined && typeof body.store !== 'boolean')) return false;
    if (endpoint === '/v1/responses') {
        if (observeHistory({},body) || body.background !== undefined && body.background !== false ||
            body.prompt != null && !nonblank(body.prompt.id) ||
            body.previous_response_id != null && (!nonblank(body.previous_response_id) || !/^resp_[A-Za-z0-9_-]+$/.test(body.previous_response_id)) ||
            body.reasoning != null && (!object(body.reasoning) || body.reasoning.effort != null &&
                !['none','minimal','low','medium','high','xhigh','max'].includes(body.reasoning.effort))) return false;
        const valid = visibleText(body.input) || Array.isArray(body.input) && body.input.length &&
            body.input.every(x => object(x) && (x.type === 'message' || x.type===undefined ? message(x) :
                retryInput(x)));
        return nonblank(body.model) &&
            (valid || body.input == null && nonblank(body.previous_response_id));
    }
    if (endpoint === '/v1/moderations') return visibleText(body.input) || nonemptyRows(body.input,
        v=>visibleText(v) || v?.type==='text' && visibleText(v.text) || v?.type==='image_url' && mediaUrl(v.image_url?.url));
    if (imageEndpoints.has(endpoint)) return visibleText(body.prompt);
    if (!nonblank(body.model)) return false;
    if (chat) return (body.reasoning_effort == null || ['none','minimal','low','medium','high','xhigh','max'].includes(body.reasoning_effort)) && Array.isArray(body.messages) && body.messages.length > 0 && body.messages.every(message);
    if (endpoint === '/v1/completions') return promptCount(body.prompt) > 0;
    return endpoint === '/v1/embeddings' && promptCount(body.input)>0 && (typeof body.input!=='string' || visibleText(body.input));
}

function addOutputEvidence(observed, issues, endpoint, row, expected, index, reasons) {
    const mismatch = checkBinding(index, row, endpoint, expected);
    let state = batchOutput(endpoint, row.response, expected);
    if (mismatch && state === 'verifiedResponseOutputs') {
        state = 'unverifiedResponseBindings';
        reasons?.set(row.custom_id, mismatch);
        if (issues.length < 12) issues.push({ customId: row.custom_id, issue: mismatch });
        observed[state] = (observed[state] ?? 0) + 1;
        return true;
    }
    if (state === 'verifiedResponseOutputs') index.verified.add(row.custom_id);
    observed[state] = (observed[state] ?? 0) + 1;
    if (state !== 'verifiedResponseOutputs' && state !== 'unassessedResponseOutputs' && state !== 'referenceResponseOutputs' &&
        (state !== 'unboundResponseOutputs' || expected !== undefined)) {
        reasons?.set(row.custom_id, state);
        if (issues.length < 12) issues.push({ customId: row.custom_id, issue: state });
        return true;
    }
    return false;
}

async function batchInputs(artifact, endpoint, signal, rules) {
    const original = new Map();
    await scanArtifact(artifact, row => {
        if (!validInputRow(row, endpoint) || original.has(row.custom_id)) throw Error('Invalid original request.');
        const body = row.body;
        const count = body.n == null ? 1 : Number.isSafeInteger(body.n) && body.n > 0 ? body.n : -1;
        let expected;
        if (endpoint === '/v1/embeddings') expected = embeddingProfileFor(body);
        else if (endpoint === '/v1/moderations') expected = moderationProfileFor(body);
        else if (imageEndpoints.has(endpoint)) expected = { count, size: body.size,
            representation: ['url', 'b64_json'].includes(body.response_format) ? body.response_format : undefined,
            format: ['png', 'gif', 'webp', 'jpeg'].includes(body.output_format) ? body.output_format : undefined };
        else if (endpoint === '/v1/chat/completions' || endpoint === '/v1/completions') expected = {
            count: endpoint === '/v1/completions' ? (count < 1 ? -1 : count * promptCount(body.prompt)) : count,
            model: body.model, effort: body.reasoning_effort };
        else if (endpoint === '/v1/responses') expected = { model: body.model, effort: body.reasoning?.effort, store: body.store, previous: body.previous_response_id, conversation:body.conversation };
        rules?.input(row);
        original.set(row.custom_id, expected);
    }, signal);
    return original;
}

// The delivery verifier stays useful for open-ended requests. An opt-in
// content check observes the very same hash-checked streams, never a reopen.
export async function verifyBatchArtifacts(batch, files, signal, input) {
    return inspectBatch(batch, files, signal, input);
}

function requireKeys(value, keys) {
    if (!object(value) || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) {
        throw Error('Expected only ' + keys.join(', ') + ' in the Batch check.');
    }
}

function expectedTexts(target) {
    const suffix = target?.kind === 'after-prefix';
    requireKeys(target, ['kind', 'batchId', 'inputSha256', suffix ? 'prefix' : 'rows']);
    const desired = new Map(), pending = new Set();
    if (suffix) {
        if (!visibleText(target.prefix)) throw Error('Supply an exact input prefix.');
    } else {
        if (target.kind !== 'exact-text' || !Array.isArray(target.rows) || !target.rows.length || target.rows.length > maxRows)
            throw Error('Select after-prefix or exact-text with one expected text per custom ID.');
        for (const row of target.rows) {
            requireKeys(row, ['customId', 'text']);
            if (!visibleText(row.customId) || !visibleText(row.text) || desired.has(row.customId))
                throw Error('Invalid or duplicate expected Batch item.');
            pending.add(row.customId);
            desired.set(row.customId, digestText(row.text));
        }
    }
    const counts = { matched: 0, mismatched: 0, unverified: 0 };
    const issues = [];
    let invalidInput = false;
    return {
        input(row) {
            if (!suffix) {
                if (!pending.delete(row.custom_id)) invalidInput = true;
                return;
            }
            const value = row.body.input;
            if (typeof value !== 'string' || !value.startsWith(target.prefix) ||
                !visibleText(value.slice(target.prefix.length))) invalidInput = true;
            else desired.set(row.custom_id, digestText(value.slice(target.prefix.length)));
        },
        output(row) {
            const body = row.response.body, parts = body?.output;
            const messages = Array.isArray(parts) ? parts.filter(item => item?.type !== 'reasoning') : [];
            const message = messages[0], content = message?.content;
            const answer = messages.length === 1 && message?.type === 'message' && message.role === 'assistant' &&
                message.status === 'completed' && (message.phase == null || message.phase === 'final_answer') &&
                Array.isArray(content) && content.length === 1 && content[0]?.type === 'output_text'
                ? content[0].text : null;
            const wanted = desired.get(row.custom_id);
            const state = !wanted || !visibleText(answer) ? 'unverified' :
                digestText(answer) === wanted ? 'matched' : 'mismatched';
            counts[state]++;
            if (state !== 'matched' && issues.length < 12) issues.push({ customId: row.custom_id, state });
        },
        result(total) {
            if (invalidInput || pending.size || desired.size !== total) throw Error('Target does not cover the exact input.');
            return { ...counts, issues, omitted: counts.mismatched + counts.unverified - issues.length };
        }
    };
}

function digestText(text) {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

function checkBatchTimeline(batch) {
    const stamps = ['created_at','in_progress_at','finalizing_at','cancelling_at','expires_at','expired_at','completed_at','failed_at','cancelled_at'];
    const terminal = {expired_at:'expired', completed_at:'completed',failed_at:'failed',cancelled_at:'cancelled'};
    const end = Object.keys(terminal).find(k=>terminal[k]===batch.status);
    for (const key of stamps) {
        const v=batch[key];
        if (v==null) continue;
        if (!Number.isSafeInteger(v) || v<0 || v<batch.created_at || terminal[key] && terminal[key]!==batch.status ||
            end && batch[end]!=null && key!=='expires_at' && v>batch[end] ||
            key==='expired_at' && v<batch.expires_at || key==='finalizing_at' && v<batch.in_progress_at ||
            key==='cancelling_at' && v<batch.in_progress_at)
            throw Error('Conflicting Batch timeline at '+key+'.');
    }
    if (batch.status==='expired' && (batch.error!=null || batch.errors!=null && (!object(batch.errors)||!Array.isArray(batch.errors.data)||batch.errors.data.length)))
        throw Error('Inspect Batch errors before retrying.');
}

// Do not infer completion from request counts in a contradictory envelope.
// Check only fields supplied by the provider, including abbreviated receipts.
export function batchEvidenceIssue(batch) {
    if (conflictingRoles(batch)) return 'conflicting-file-identities';
    if (['completed','expired'].includes(batch.status) && (batch.error != null ||
        batch.errors != null && (!object(batch.errors) || !Array.isArray(batch.errors.data) || batch.errors.data.length)))
        return 'batch-errors';
    try { checkBatchTimeline(batch); }
    catch { return 'conflicting-timeline'; }
}

export async function checkBatchContent(plan, inputPath, outputPath, signal) {
    requireKeys(plan, ['batch', 'input', 'output', 'target']);
    const { batch, input, output, target } = plan;
    for (const artifact of [input, output]) requireKeys(artifact, ['fileId', 'bytes', 'sha256']);
    if (batch?.object !== 'batch' || typeof batch.id !== 'string' || !/^batch_[\w-]+$/.test(batch.id) ||
        batch.id !== target?.batchId || batch.endpoint !== '/v1/responses' || batch.status !== 'completed' ||
        batch.error_file_id != null || batch.error != null || batch.errors != null &&
            (!Array.isArray(batch.errors.data) || batch.errors.data.length) ||
        batchCountIssue(batch, true) || !batch.request_counts.total || batch.request_counts.failed ||
        target.inputSha256 !== input.sha256 || typeof input.sha256 !== 'string' || typeof output.sha256 !== 'string') {
        throw Error('Supply the original, fully completed Responses Batch and its input-bound target.');
    }
    checkBatchTimeline(batch);
    const rules = expectedTexts(target);
    const original = requireDownload({ ...input, path: inputPath }, batch.input_file_id);
    const saved = requireDownload({ ...output, path: outputPath, type: 'output' }, batch.output_file_id);
    const delivery = await inspectBatch(batch, [saved], signal, original, rules);
    const summary = { batchId: batch.id, inputSha256: input.sha256, outputSha256: output.sha256,
        scope: target.kind, delivery, retryAuthorized: false };
    if (delivery.state !== 'input-ids-verified') return { ...summary, state: 'unverified', content: null };
    const content = rules.result(batch.request_counts.total);
    const bound = !delivery.binding.warnings.length && !delivery.binding.conflictingResponseRows &&
        delivery.observed.verifiedResponseOutputs === batch.request_counts.total;
    const state = !bound ? 'unverified' : content.mismatched ? 'mismatch' :
        content.matched === batch.request_counts.total ? 'matches-key' : 'unverified';
    return { ...summary, state, content };
}

// Observe every usable line before diagnosing repeated custom IDs. A single
// duplicate can otherwise hide an unrelated output/error conflict. Counts
// refer to distinct IDs. Samples are bounded even for large deliveries.
function resultIdentities() {
    const roles = new Map(), duplicates = new Set(), conflicts = new Set();
    return {
        add(id, kind) {
            const bit = kind === 'output' ? 1 : 2;
            const previous = roles.get(id) ?? 0;
            if (previous & bit) duplicates.add(id);
            if (previous & (3 ^ bit)) conflicts.add(id);
            roles.set(id, previous | bit);
            return !previous;
        },
        summary(original) {
            const missing = [], foreign = [];
            if (original) {
                for (const id of original.keys()) if (!roles.has(id)) missing.push(id);
                for (const id of roles.keys()) if (!original.has(id)) foreign.push(id);
            }
            const describe = ids => ({ count: ids.length, sample: ids.slice(0, 12) });
            return { distinct: roles.size, duplicates: describe([...duplicates]), conflicts: describe([...conflicts]),
                ...(original ? { missing: describe(missing), foreign: describe(foreign) } : {}) };
        },
    };
}

async function inspectBatch(batch, files, signal, input, rules) {
    const reason = batchEvidenceIssue(batch);
    if (reason) return { state: 'invalid-results', reason };
    const expected = { returned: batch.request_counts?.completed, errors: batch.request_counts?.failed };
    const observed = { returned: 0, errors: 0, expiredUnexecuted: 0 };
    const outputIssues = [], index = bindings();
    const ids = resultIdentities(), supplied = new Set();
    let original;
    if (input) {
        try {
            assertBatchBinding(input, batch);
            original = await batchInputs(requireDownload(input, batch.input_file_id), batch.endpoint, signal, rules);
        }
        catch { return { state: signal?.aborted ? 'deadline' : 'invalid-input', expected, observed, inputIdsCompared: false }; }
    }
    try {
        for (const file of files) {
            if (file.error) return { state: 'incomplete-download', expected };
            if (!['output','error'].includes(file.type) || supplied.has(file.type)) throw Error('Unexpected artifact role.');
            supplied.add(file.type);
            assertBatchBinding(file, batch);
            requireDownload(file, batch[file.type + '_file_id']);
            await scanArtifact(file, row => {
                const result = classifyArtifactRow(row, batch.status, file.type);
                if (!ids.add(row.custom_id, file.type)) return;
                observed[result === 'reviewError' ? 'errors' : result]++;
                if (result !== 'returned') recordIds(index, row);
                if (result === 'returned') {
                    addOutputEvidence(observed, outputIssues, batch.endpoint, row, original?.get(row.custom_id), index);
                    rules?.output(row);
                }
            }, signal);
        }
    } catch {
        // A digest or size check can fail after parsing every row. Do not
        // publish provisional success counters from unverified bytes.
        return { state: signal?.aborted ? 'deadline' : 'invalid-results', expected };
    }
    const inputIdsCompared = Boolean(original), identities = ids.summary(original);
    if (identities.duplicates.count || identities.conflicts.count || identities.distinct > maxRows)
        return { state: 'invalid-results', expected, inputIdsCompared, identities };
    if (['output','error'].some(role => batch[role + '_file_id'] != null && !supplied.has(role)))
        return { state: 'incomplete-download', expected, observed, inputIdsCompared, identities };
    if (original && (identities.foreign.count || batch.status === 'completed' && identities.missing.count)) {
        return { state: 'input-id-mismatch', expected, observed, inputIdsCompared, identities };
    }
    if (!['completed', 'expired'].includes(batch.status) || batchCountIssue(batch, true)) {
        return { state: 'counts-unconfirmed', expected, observed, inputIdsCompared };
    }
    const rows = observed.returned + observed.errors + observed.expiredUnexecuted;
    const matches = rows === batch.request_counts.total && expected.returned === observed.returned &&
        [observed.errors, observed.errors + observed.expiredUnexecuted].includes(expected.errors) &&
        (!original || identities.distinct === original.size);
    return { state: matches ? (inputIdsCompared ? 'input-ids-verified' : 'counts-verified') : 'count-mismatch',
        expected, observed, inputIdsCompared, identities, outputIssues, binding: finishBindings(index, observed, outputIssues) };
}

function conflictingRoles(batch) {
    const ids = [batch.input_file_id, batch.output_file_id, batch.error_file_id].filter(id => id != null);
    return ids.some(id => !nonblank(id)) || new Set(ids).size !== ids.length;
}

function assertReceipt(result, { embeddedFile = false } = {}) {
    if (result?.kind != null && result.kind!=='result' || result?.ok===false || result?.success===false)
        throw Error('Batch transfer did not return a successful result envelope.');
    const batch = result?.receipt?.action === 'batches.wait' ? result.data?.batch : null;
    // A terminal resource (including an expired batch) and a successful
    // file transfer are independent. Legacy receipts omit optional fields.
    const success = embeddedFile ? ['uploaded','processed'] :
        ['completed','success','succeeded','processed','downloaded','verified','ok'];
    const resource = v => v == null || (batch ? terminalStates.has(v) && v === batch.status : success.includes(v));
    for (const part of [result,result?.receipt,result?.data]) {
        if (part == null) continue;
        const verification = part.verification;
        if (part.error != null || part.ok != null && part.ok !== true || part.success != null && part.success !== true ||
            part.batchEvidenceVerification != null && part.batchEvidenceVerification.state !== 'verified' ||
            part.status != null && !success.includes(part.status) && !(batch && resource(part.status)) ||
            part.phase != null && ![...success,'response_received','terminal_event','file_saved'].includes(part.phase) ||
            !resource(part.resourceStatus) || part.outcomeUnconfirmed != null && part.outcomeUnconfirmed !== false ||
            verification != null && !['verified','match','matched'].includes(verification?.state ?? verification) ||
            part.httpStatus != null && (!Number.isInteger(part.httpStatus) || ![200,201].includes(part.httpStatus)))
            throw Error('Batch transfer evidence is inconsistent. Reconcile the original receipt before retrying.');
    }
}
function checkTransferBytes(result, bytes, digest) {
    for (const part of [result, result.receipt, result.data, result.data?.file]) {
        if (!part) continue;
        if ([part.bytes, part.sourceBytes].some(n => n != null && n !== bytes) ||
            [part.sha256, part.sourceSha256].some(hash => hash != null && hash !== digest))
            throw Error('Conflicting transfer byte count or SHA-256.');
    }
}

function downloadFromResult(result) {
    assertReceipt(result);
    if (result?.receipt?.action !== 'files.content') return null;
    if ([result.data?.fileId, result.receipt.resourceId, result.receipt.fileId, result.fileId, result.requestedId,
        result.resourceId].some(id => id != null && id !== result.receipt.requestedId)) {
        throw Error('The result File ID disagrees with the requested File ID.');
    }
    checkTransferBytes(result, result.data?.bytes, result.data?.sha256);
    return { ...result.data, fileId: result.receipt.requestedId };
}

function inputFromResult(result, sourcePath) {
    assertReceipt(result);
    if (result?.receipt?.action === 'uploads.transfer' && (
        result.data?.status != null && result.data.status !== 'completed' ||
        result.receipt.fileStatus != null && (result.receipt.fileStatus === 'error' ||
            result.receipt.fileStatus !== result.data?.file?.status) ||
        result.data?.id != null && result.data.id !== result.receipt.uploadId ||
        result.data?.file?.bytes != null && result.data.file.bytes !== result.data.bytes ||
        result.data?.purpose != null && result.data.purpose !== 'batch')) throw Error('Conflicting Batch upload evidence.');
    if (result?.receipt?.action === 'uploads.transfer' && result.receipt.resourceStatus === 'completed' &&
        result.data?.file?.id === result.receipt.fileId && result.data.file.purpose === 'batch') {
        const { file } = result.data;
        // An Upload may have completed even if the embedded File failed.
        assertReceipt(file, { embeddedFile: true });
        checkTransferBytes(result, result.data.bytes, result.receipt.sourceSha256);
        return { path: sourcePath, bytes: result.data.bytes, fileId: result.receipt.fileId,
            sha256: result.receipt.sourceSha256 };
    }
    return downloadFromResult(result);
}

export function parseBatchJson(text) {
    // Decision fields must be exact integers. Other numeric values stay opaque,
    // and original request lines are published directly from their input text.
    return parseApiJson(text, { preserveNumbers: true });
}

export async function planBatchRecovery({ wait, input, inputSourcePath, output, error, retryPath, preview = false }) {
    if (typeof preview !== 'boolean' || (preview && retryPath !== undefined)) {
        throw Error('Use a boolean preview and omit retryPath when preview is true.');
    }
    const decisions = preview ? [] : null;
    const target = retryPath && await pinPublicationTarget(retryPath);
    assertReceipt(wait);
    const batch = wait?.data?.batch;
    if (wait?.receipt?.action !== 'batches.wait' || batch?.object !== 'batch' ||
        typeof batch.id !== 'string' || !/^batch_[A-Za-z0-9_-]+$/.test(batch.id) || batch.id !== wait.receipt.requestedId ||
        (wait.receipt.resourceId != null && wait.receipt.resourceId !== batch.id) ||
        (wait.receipt.resourceStatus != null && wait.receipt.resourceStatus !== batch.status) ||
        typeof batch.endpoint !== 'string' || !/^\/v1(?:\/[A-Za-z0-9_-]+)+$/.test(batch.endpoint) ||
        conflictingRoles(batch) ||
        !terminalStates.has(batch.status)) {
        throw Error('A matching terminal Batch receipt with a valid endpoint and File identities is required.');
    }
    checkBatchTimeline(batch);
    if (batchEvidenceIssue(batch)) throw Error('Conflicting Batch evidence.');
    for (const part of [wait, input, output, error]) assertBatchBinding(part, batch);
    for (const file of wait.data.files ?? []) {
        assertBatchBinding(file, batch);
        if (!file.error || !(file.type === 'error' ? error : output)) assertReceipt(file);
        if (!['output', 'error'].includes(file.type) || file.fileId !== batch[file.type + '_file_id'] ||
            [file.resourceId, file.requestedId].some(id => id != null && id !== file.fileId))
            throw Error('Conflicting Batch artifact identity.');
    }
    const original = requireDownload(inputFromResult(input, inputSourcePath), batch.input_file_id);
    const constraints = await batchInputs(original, batch.endpoint);
    const reasons = preview ? new Map() : null;
    const observed = new Map(), invalidTrace = new Set(), identities = resultIdentities();
    const outputChecks = {}, outputIssues = [], index = bindings();
    for (const [kind, supplied] of [['output', output], ['error', error]]) {
        const fileId = batch[kind + '_file_id'];
        if (!fileId && supplied) throw Error('Missing Batch artifact identity.');
        if (!fileId) continue;
        const listed = wait.data.files?.filter(file => file.type === kind && file.fileId === fileId) ?? [];
        const successful = listed.filter(receipt => !receipt.error).map(receipt => requireDownload(receipt, fileId));
        const artifact = requireDownload(supplied ? downloadFromResult(supplied) : successful[0], fileId);
        if (successful.some(receipt => receipt.bytes !== artifact.bytes || receipt.sha256 !== artifact.sha256)) {
            throw Error('Successful receipts disagree on the Batch artifact bytes.');
        }
        await scanArtifact(artifact, row => {
            const state = classifyArtifactRow(row, batch.status, kind);
            if (!identities.add(row.custom_id, kind)) return;
            if (state !== 'returned') recordIds(index, row);
            const review = state === 'returned' && addOutputEvidence(outputChecks, outputIssues, batch.endpoint, row, constraints.get(row.custom_id), index, reasons);
            if (state === 'expiredUnexecuted' && Object.hasOwn(row,'id') && !nonblank(row.id)) invalidTrace.add(row.custom_id);
            observed.set(row.custom_id, review ? 'reviewOutput' : state);
        });
    }

    const reconciliation = identities.summary(constraints);
    if (reconciliation.duplicates.count || reconciliation.conflicts.count || reconciliation.foreign.count) {
        if (!preview) throw Error('Duplicate or conflicting result custom_id or result IDs do not match the original input.');
        return { batchId: batch.id, batchStatus: batch.status, inputFileId: batch.input_file_id,
            preview: true, state: 'invalid-results', identities: reconciliation, decisions: [],
            canPublish: false, submitted: false, retryPath: null, countsMatch: false,
            note: 'Resolve result identities against the original input before selecting any row.' };
    }
    const binding = finishBindings(index, outputChecks, outputIssues, observed);
    const invalidRetryIds = [], invalidRetryReasons = [];
    const tally = { returned: 0, expiredUnexecuted: 0, reviewError: 0, reviewOutput: 0, unresolved: 0 };
    const examples = { expiredUnexecuted: [], reviewError: [], reviewOutput: [], unresolved: [] };
    const seen = new Set();
    if (target) await checkPublicationTarget(target);
    const temporary = target && path.join(target.parent, '.legatus-part-' + randomUUID());
    const writer = temporary && await openStagedArtifact(temporary, 'wx', target);
    const retryHash = writer && createHash('sha256');
    let retryBytes = 0, embeddingInputs=0, longTokenVectors=0, staged;
    try {
        if (writer) staged = await writer.stat({ bigint: true });
        const total = await scanArtifact(original, async (row, text) => {
            if (seen.has(row.custom_id) || !validInputRow(row, batch.endpoint)) {
                throw Error('Input JSONL contains duplicate IDs or requests inconsistent with the recorded Batch endpoint.');
            }
            seen.add(row.custom_id);
            const state = observed.get(row.custom_id) ?? 'unresolved';
            tally[state]++;
            if (examples[state]?.length < 12) examples[state].push(row.custom_id);
            const fields=state==='expiredUnexecuted' ? [...new Set([
                ...batch.endpoint==='/v1/responses'?responseIssues(row.body,true):[],
                retryField(batch.endpoint,row.body)
            ].filter(Boolean))] : [];
            const field=fields[0];
            const badId = invalidTrace.has(row.custom_id) || row.id != null && !nonblank(row.id);
            if (state === 'expiredUnexecuted' && (field || badId)) {
                const problem = {customId:row.custom_id,...(field?{field:'body.'+field,...fields.length>1?{fields:fields.map(k=>'body.'+k)}:{}}:{}),
                    reason:badId ? 'invalid-line-id' : 'invalid-'+batch.endpoint.slice(4).replaceAll('/','-')+'-fields'};
                decisions?.push({...problem, state, retryCandidate:false});
                if (invalidRetryIds.length < 12) {
                    invalidRetryIds.push(row.custom_id);
                    invalidRetryReasons.push(problem);
                }
                return;
            }
            if (preview) decisions.push({customId:row.custom_id,state,retryCandidate:state==='expiredUnexecuted',
                reason:index.conflicts.has(row.custom_id) ? 'duplicate-response-id' : reasons.get(row.custom_id) ?? state});
            if (state === 'expiredUnexecuted') {
                if(batch.endpoint==='/v1/embeddings'){
                    embeddingInputs+=embeddingProfileFor(row.body).count;
                    if(Array.isArray(row.body.input)&&typeof row.body.input[0]==='number'&&
                        row.body.input.length>embeddingLimits.inputsPerRequest)longTokenVectors++;
                }
                const bytes=Buffer.from(text+'\n');
                retryBytes+=bytes.length;
                if(writer && retryBytes<=200_000_000 && embeddingInputs<=embeddingLimits.inputsPerBatch){
                    await writer.writeFile(bytes);
                    retryHash.update(bytes);
                }
            }
        });
        if (!total || [...observed.keys()].some(id => !seen.has(id))) throw Error('Result IDs do not match the original input.');
        const counts = batch.request_counts;
        const countsMatch = Boolean(!batchCountIssue(batch, true) &&
            counts.total === total && counts.completed === tally.returned + tally.reviewOutput &&
            Number.isSafeInteger(counts.failed) && [tally.reviewError, tally.reviewError + tally.expiredUnexecuted].includes(counts.failed));
        const limitIssues=[];
        if(embeddingInputs>embeddingLimits.inputsPerBatch)limitIssues.push('batch-embedding-input-count');
        if(retryBytes>200_000_000)limitIssues.push('batch-input-bytes');
        const canPublish = !limitIssues.length && !invalidRetryIds.length && batch.status === 'expired' && countsMatch && !tally.unresolved && tally.expiredUnexecuted > 0;
        if (writer) await writer.sync();
        await writer?.close();
        const publication = canPublish && temporary ? await publishFile(temporary, retryPath,
            { expectedBytes: retryBytes, expectedSha256: retryHash.digest('hex'), target }) : undefined;
        return { batchId: batch.id, batchStatus: batch.status, inputFileId: batch.input_file_id, total, countsMatch,
            identities: reconciliation, ...(preview ? {preview:true,decisions} : {}),
            timelineWarnings:[], retryBytes, limitIssues,
            ...(batch.endpoint==='/v1/embeddings'?{embeddingInputs,embeddingLimits,longTokenVectors,
                ...(longTokenVectors?{vectorNotice:'A flat token vector is one input. Confirm provider array limits before submission.'}:{})}:{}),
            binding, retryValidation: 'minimum-endpoint-fields', invalidRetryIds, invalidRetryReasons,
            tally, examples, outputChecks, outputIssues, canPublish, retryPath: canPublish ? retryPath ?? null : null, publication, submitted: false,
            note: 'Review flagged outputs separately. The retry file only includes explicitly unexecuted expired requests.' };
    } finally {
        await writer?.close();
        if (temporary) await discardStagedArtifact(temporary, staged, target);
    }
}
