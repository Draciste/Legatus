import { rasterFormat, verifyImageStructure } from './openai-image-structure.mjs';
import {createHash} from 'node:crypto';
import { parseApiJson } from './openai-json.mjs';

const historySize = 256;

function sortObjectMembers(_key, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || JSON.isRawJSON(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
}

// Only an unbroken prefix can serve as a resume cursor. Older events outside
// the retained window remain unconfirmed rather than being applied again.
export function trackResponseStream(startingAfter) {
    const history = new Map();
    const counts = {duplicate: 0, conflict: 0, gap: 0, outOfOrder: 0, unsequenced: 0};
    let highest, firstSequence, contiguous = startingAfter, durable, hasAnomaly = false;
    let origin = startingAfter === undefined ? 'unconfirmed' : 'requested-cursor';

    function invalidatePrefix(sequence) {
        if (contiguous >= sequence) contiguous = sequence > firstSequence ? sequence - 1 : undefined;
        if (durable >= sequence) durable = contiguous;
    }

    function observe(event) {
        if (event.type === 'keepalive') return { disposition: 'keepalive', deliver: true };
        const sequence = event.sequence_number;
        if (!Number.isSafeInteger(sequence) || sequence < 0) {
            counts.unsequenced++;
            hasAnomaly = true;
            return { disposition: 'unsequenced', deliver: true };
        }
        // Padding is randomly generated transport metadata. Keep it on the
        // original event for capture and exclude only this documented field.
        const comparable = typeof event.obfuscation === 'string'
            ? Object.fromEntries(Object.entries(event).filter(([key]) => key !== 'obfuscation')) : event;
        const digest = createHash('sha256').update(JSON.stringify(comparable, sortObjectMembers)).digest('hex');
        const prior = history.get(sequence);
        if (prior === digest) {
            counts.duplicate++;
            return { disposition: 'duplicate', deliver: false };
        }
        if (prior != null) {
            counts.conflict++;
            hasAnomaly = true;
            invalidatePrefix(sequence);
            return { disposition: 'conflicting-sequence', deliver: false };
        }
        if (sequence <= (highest ?? startingAfter ?? -1)) {
            counts.outOfOrder++;
            hasAnomaly = true;
            invalidatePrefix(sequence);
            return { disposition: 'old-or-out-of-order', deliver: false };
        }
        const previous = highest ?? startingAfter;
        highest = sequence;
        if (firstSequence === undefined) {
            firstSequence = sequence;
            if (startingAfter === undefined && sequence === 0 && event.type === 'response.created' &&
                typeof event.response?.id === 'string' && /^resp_[A-Za-z0-9_-]+$/.test(event.response.id)) {
                origin = 'creation-observed';
            }
        }
        history.set(sequence, digest);
        if (history.size > historySize) history.delete(history.keys().next().value);
        if (previous !== undefined && sequence !== previous + 1) {
            counts.gap++;
            hasAnomaly = true;
            return { disposition: 'gap-before-event', deliver: true };
        }
        return { disposition: 'in-order', deliver: true, cursor: hasAnomaly ? undefined : sequence };
    }

    return {
        observe,
        get latest() { return highest; },
        delivered(cursor) { if (cursor !== undefined) contiguous = cursor; },
        synced() { if (origin !== 'unconfirmed' && contiguous !== startingAfter) durable = contiguous; },
        snapshot() {
            return {
                state: highest === undefined && !hasAnomaly ? 'no-sequence-observed' :
                    hasAnomaly || origin === 'unconfirmed' ? 'incomplete-history' : 'contiguous-observed',
                lastObservedSequence: highest,
                lastDeliveredContiguousSequence: contiguous === startingAfter ? undefined : contiguous,
                lastDurableContiguousSequence: durable,
                startingAfter, firstObservedSequence: firstSequence, origin,
                counts: {...counts},
            };
        },
    };
}
export function validCompactionItem(item) {
    return typeof item.encrypted_content === 'string' && item.encrypted_content.trim().length > 0;
}

const streamedFields = {
    output_text: ['text', true], refusal: ['refusal', true],
    function_call_arguments: ['arguments', false], custom_tool_call_input: ['input', false],
};
const itemStreamKinds = { function_call: 'function_call_arguments', custom_tool_call: 'custom_tool_call_input' };
const index = value => Number.isSafeInteger(value) && value >= 0;
const identified = value => typeof value === 'string' && Boolean(value.trim());
const typed = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    typeof value.type === 'string' && Boolean(value.type.trim());

// Store only digests of observed content. Hash UTF-16 code units so a JS
// surrogate pair split across events compares identically to the final field.
export function trackResponseContent({ resumed = false } = {}) {
    const parts = new Map();
    const itemIdentities = new Map();
    const finishedItems = new Map();
    const metadata = new Map(), begun = new Set(), prefixes = [];
    function recordPrefix(out, part, p) {
        const field = p?.type === 'output_text' ? 'text' : p?.type === 'refusal' ? 'refusal' : undefined;
        if (!field) return;
        const text = p[field] ?? '';
        if (typeof text !== 'string' || p.annotations !== undefined && !Array.isArray(p.annotations)) {
            issue ??= 'stream-content-event-shape'; return;
        }
        if (prefixes.length >= 4096 || p.annotations?.length > 256) { incomplete = true; return; }
        prefixes.push({out,part,field,length:text.length,proof:fingerprint(text),annotations:p.annotations?.map(digest)});
    }
    const starts = new Map(), citations = new Map(), closed = new Set(), states = new Map();
    const partKey = e => JSON.stringify([e.output_index,e.content_index]);
    let incomplete = resumed, issue, created = false;
    const fingerprint = text => createHash('sha256').update(text, 'utf16le').digest('hex');
    const digest = value => fingerprint(JSON.stringify(value, sortObjectMembers));
    function bindItem(output, item) {
        const fields = ['id', 'type', ...(item.type === 'message' ? ['role', ...(item.phase != null ? ['phase'] : [])] :
            Object.hasOwn(itemStreamKinds, item.type) ? ['name', 'call_id'] : [])];
        if (!itemIdentities.has(output) && itemIdentities.size >= 4096) { incomplete = true; return; }
        const witness = itemIdentities.get(output) ?? {};
        for (const field of fields) {
            if (!Object.hasOwn(item, field)) continue;
            if (!identified(item[field]) || (Object.hasOwn(witness, field) && witness[field] !== item[field])) {
                issue ??= 'stream-item-identity';
            } else witness[field] = item[field];
        }
        itemIdentities.set(output, witness);
    }
    function observePart(kind, phase, id, output, part, value) {
        const [field, content] = streamedFields[kind];
        if (!identified(id) || !index(output) || content && !index(part) || typeof value !== 'string') {
            issue ??= 'stream-content-event-shape';
            return;
        }
        const key = JSON.stringify([output, content ? part : null]);
        let record = parts.get(key);
        if (!record) {
            if (parts.size >= 4096) { incomplete = true; return; }
            record = { id, kind, output, part, field, content, fromStart: starts.has(key), hash: createHash('sha256'), hasDelta: false };
            parts.set(key, record);
        }
        if (record.id !== id || record.kind !== kind) { issue ??= 'stream-item-identity'; return; }
        if (phase === 'done') {
            const digest = fingerprint(value);
            if (record.done && record.done !== digest) issue ??= 'stream-done-conflict';
            record.done = digest;
        } else if (record.done || finishedItems.has(output)) {
            issue ??= 'stream-delta-after-done';
        } else {
            record.hasDelta = true;
            record.length = (record.length ?? 0) + value.length;
            record.hash.update(value, 'utf16le');
        }
    }
    function observeCompletedPart(part, id, output, partIndex) {
        if (!typed(part)) { issue ??= 'stream-content-event-shape'; return; }
        if (part.type === 'output_text' || part.type === 'refusal') {
            observePart(part.type, 'done', id, output, partIndex, part[streamedFields[part.type][0]]);
            if (part.annotations !== undefined) {
                if (!Array.isArray(part.annotations)) { issue ??= 'stream-content-event-shape'; return; }
                const record = parts.get(JSON.stringify([output, partIndex]));
                if (!record || record.id !== id || record.kind !== part.type) return;
                if (part.annotations.length > 256) { incomplete = true; return; }
                const annotations = part.annotations.map(digest);
                if (record.annotations && record.annotations.length !== annotations.length || record.annotations?.some((proof, index) => annotations[index] !== proof)) issue ??= 'stream-done-conflict';
                record.annotations = annotations;
            }
        }
    }
    return {
        observe(event) {
            if (event.type === 'response.created') {
                if (created) issue ??= 'stream-reopened';
                created = true;
            }
            if (event.response) for (const k of ['model','store']) {
                const v = event.response[k];
                if (v == null) continue;
                if (metadata.has(k) && metadata.get(k) !== v) issue ??= 'stream-response-' + k + '-mismatch';
                else metadata.set(k,v);
            }
            if (['response.output_text.annotation.added','response.content_part.added'].includes(event.type)) {
                const { output_index: out, content_index: part, item_id: id } = event;
                if (!index(out) || !index(part) || !identified(id)) { issue ??= 'stream-content-event-shape'; return; }
                bindItem(out, { id, type: 'message' });
                const key = partKey(event);
                if (closed.has(key) || finishedItems.has(out)) issue ??= 'stream-event-after-done';
                if (event.type === 'response.content_part.added') {
                    if (!typed(event.part)) { issue ??= 'stream-content-event-shape'; return; }
                    recordPrefix(out,part,event.part);
                    if (starts.has(key) && starts.get(key).type !== event.part.type) issue ??= 'stream-item-identity';
                    if (starts.size < 4096) starts.set(key,{out,part,type:event.part.type});
                    else incomplete = true;
                } else {
                    const pos = event.annotation_index;
                    if (!index(pos) || !typed(event.annotation)) { issue ??= 'stream-content-event-shape'; return; }
                    const address = key + ':' + pos, proof = digest(event.annotation);
                    if (citations.has(address) && citations.get(address).proof !== proof) issue ??= 'stream-annotation-conflict';
                    if (citations.size < 4096) citations.set(address,{out,part,pos,proof});
                    else incomplete = true;
                }
                return;
            }
            if (event.type === 'response.content_part.done') {
                if (closed.size < 4096) closed.add(partKey(event)); else incomplete = true;
                if (!identified(event.item_id) || !index(event.output_index) || !index(event.content_index)) {
                    issue ??= 'stream-content-event-shape';
                } else observeCompletedPart(event.part, event.item_id, event.output_index, event.content_index);
                return;
            }
            if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
                const { item, output_index: output } = event;
                if (!typed(item) || !index(output)) { issue ??= 'stream-content-event-shape'; return; }
                if (!identified(item.id)) { issue ??= 'stream-content-event-shape'; return; }
                bindItem(output, item);
                if (item.status !== undefined && (event.type.endsWith('.done') ||
                    ['completed','failed','incomplete','cancelled'].includes(item.status))) {
                    if (states.has(output) && states.get(output) !== item.status) issue ??= 'stream-done-conflict';
                    if (states.size < 4096) states.set(output,item.status); else incomplete = true;
                }
                if (event.type === 'response.output_item.added') {
                    if (finishedItems.has(output)) issue ??= 'stream-event-after-done';
                    if (begun.has(output)) incomplete = true;
                    if (begun.size < 4096) begun.add(output); else incomplete = true;
                    if (item.type === 'message' && Array.isArray(item.content))
                        item.content.forEach((p,i) => recordPrefix(output,i,p));
                    return;
                }
                if (!finishedItems.has(output) && finishedItems.size >= 4096) { incomplete = true; return; }
                const count = Array.isArray(item.content) ? item.content.length : undefined;
                const prior = finishedItems.get(output);
                if (prior && (prior.id !== item.id || prior.type !== item.type || prior.count !== count)) {
                    issue ??= 'stream-done-conflict';
                    return;
                }
                const annotations = item.type === 'message' && Array.isArray(item.content)
                    ? digest(item.content.map(part => part?.annotations ?? [])) : undefined;
                if (prior && prior.annotations !== annotations) issue ??= 'stream-done-conflict';
                const tool = item.type !== 'message' && !Object.hasOwn(itemStreamKinds, item.type);
                const proof = tool ? digest(item) : undefined;
                if (prior && prior.proof !== proof) issue ??= 'stream-done-conflict';
                finishedItems.set(output, { id: item.id, type: item.type, count, annotations, proof });
                if (tool) { incomplete = true; return; }
                if (item.type === 'message') {
                    if (count === undefined) { issue ??= 'stream-content-event-shape'; return; }
                    item.content.forEach((part, partIndex) => observeCompletedPart(part, item.id, output, partIndex));
                } else {
                    const kind = itemStreamKinds[item.type];
                    observePart(kind, 'done', item.id, output, null, item[streamedFields[kind][0]]);
                }
                return;
            }
            const match = /^response\.(output_text|refusal|function_call_arguments|custom_tool_call_input)\.(delta|done)$/.exec(event.type);
            if (!match) return;
            const [, kind, phase] = match;
            observePart(kind, phase, event.item_id, event.output_index, event.content_index,
                event[phase === 'delta' ? 'delta' : streamedFields[kind][0]]);
        },
        verify(response, contiguous = true) {
            if (response.status !== 'completed' || !Array.isArray(response.output)) return { state: 'not-assessed' };
            for (const [k,v] of metadata) if (response[k] != null && response[k] !== v)
                issue ??= 'stream-response-' + k + '-mismatch';
            for (const {out,part,field,length,proof,annotations} of prefixes) {
                const p = response.output[out]?.content?.[part];
                if (typeof p?.[field] !== 'string' || fingerprint(p[field].slice(0,length)) !== proof)
                    issue ??= 'stream-output-content-mismatch';
                if (annotations?.some((a,i) => !p?.annotations?.[i] || digest(p.annotations[i]) !== a))
                    issue ??= 'stream-output-annotations-mismatch';
            }
            for (const [out,state] of states) {
                const target = response.output[out];
                if (target?.status !== undefined && target.status !== state) issue ??= 'stream-output-status-mismatch';
            }
            for (const {out,part,type} of starts.values()) {
                if (response.output[out]?.content?.[part]?.type !== type) issue ??= 'stream-output-part-missing';
            }
            for (const {out,part,pos,proof} of citations.values()) {
                const target = response.output[out]?.content?.[part];
                if (target?.type !== 'output_text' || !Array.isArray(target.annotations) ||
                    target.annotations[pos] === undefined || digest(target.annotations[pos]) !== proof)
                    issue ??= 'stream-output-annotations-mismatch';
            }
            for (const [output, item] of finishedItems) {
                const actual = response.output[output];
                if (actual?.id !== item.id || actual.type !== item.type || item.type === 'message' &&
                    (!Array.isArray(actual.content) || actual.content.length !== item.count)) issue ??= 'stream-output-part-missing';
                else if (item.proof && item.proof !== digest(actual)) issue ??= 'stream-output-tool-mismatch';
                else if (item.annotations !== undefined &&
                    item.annotations !== digest(actual.content.map(part => part?.annotations ?? []))) {
                    issue ??= 'stream-output-annotations-mismatch';
                }
            }
            for (const [output, witness] of itemIdentities) {
                if (Object.entries(witness).some(([field, value]) => response.output[output]?.[field] !== value)) {
                    issue ??= 'stream-item-identity';
                }
            }
            for (const record of parts.values()) {
                const item = response.output[record.output];
                const value = record.content ? item?.content?.[record.part] : item;
                const kind = record.content ? record.kind : record.kind === 'function_call_arguments' ? 'function_call' : 'custom_tool_call';
                if (item?.id !== record.id || value?.type !== kind || typeof value[record.field] !== 'string') {
                    issue ??= 'stream-output-part-missing';
                    continue;
                }
                const expected = fingerprint(value[record.field]);
                if (record.done && record.done !== expected || (!resumed || record.fromStart) && contiguous && record.hasDelta &&
                    record.hash.copy().digest('hex') !== expected) issue ??= 'stream-output-content-mismatch';
                if (resumed && contiguous && !record.fromStart && record.hasDelta &&
                    (value[record.field].length < record.length || record.hash.copy().digest('hex') !==
                     fingerprint(value[record.field].slice(-record.length || value[record.field].length))))
                    issue ??= 'stream-output-content-mismatch';
                if (record.annotations && (value.annotations?.length ?? 0) !== record.annotations.length || record.annotations?.some((proof, index) => value.annotations?.[index] === undefined ||
                    digest(value.annotations[index]) !== proof)) issue ??= 'stream-output-annotations-mismatch';
            }
            return issue ? { state: 'mismatch', reason: issue,
                ...(issue.startsWith('stream-response-') ? { observed: Object.fromEntries([...metadata].filter(([key,v]) =>
                    key === 'store' ? typeof v === 'boolean' : typeof v === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(v))) } : {}) } :
                { state: incomplete || !contiguous ? 'partial' :
                    parts.size || finishedItems.size ? 'observed-parts-match' : 'not-assessed',
                    observedParts: parts.size };
        },
    };
}

export function hasInvalidCompactionInput(input) {
    return Array.isArray(input) && input.some(item => item?.type === 'compaction' && !validCompactionItem(item));
}

// ResponseOutputItem in the locked SDK. Recognising a structured item is
// not verification that a tool ran successfully.
const knownOutputs = new Set([
    'current_time_reminder','reasoning_deadline','clock_call','clock_call_output',
    'video_metadata_call','video_metadata_call_output','video_read_call','video_read_call_output',
    'multi_agent_call', // responses_multi_agent beta, in addition to the SDK union
    'message', 'file_search_call', 'function_call', 'function_call_output',
    'web_search_call', 'computer_call', 'computer_call_output', 'reasoning',
    'program', 'program_output', 'tool_search_call', 'tool_search_output',
    'additional_tools', 'compaction', 'image_generation_call', 'code_interpreter_call',
    'local_shell_call', 'local_shell_call_output', 'shell_call', 'shell_call_output',
    'apply_patch_call', 'apply_patch_call_output', 'mcp_call', 'mcp_list_tools',
    'mcp_approval_request', 'mcp_approval_response', 'custom_tool_call', 'custom_tool_call_output'
]);

export function responseOutputIssue(response, { allowReplayMessages = false } = {}) {
    if (!response || (response.status !== 'completed' && response.output === undefined)) return;
    if (response.status === 'completed' && response.error != null) return 'output-error-conflict';
    if (response.status === 'completed' && response.incomplete_details != null) return 'output-incomplete-conflict';
    if (!Array.isArray(response.output)) return 'output-array';
    for (const key of ['created_at','completed_at']) {
        if (response[key] != null && (!Number.isFinite(response[key]) || response[key] < 0)) return 'output-time';
    }
    if (response.completed_at != null && response.created_at > response.completed_at) return 'output-time-order';
    const returned = new Set();
    const callIds = new Set();
    const itemIds = new Set();
    for (const item of response.output) {
        if (!typed(item)) return 'output-item';
        if (!allowReplayMessages && response.status === 'completed' && !knownOutputs.has(item.type)) return 'output-item-unassessed';
        if (item.type.endsWith('_output') && identified(item.call_id)) {
            if (returned.has(item.call_id)) return 'output-duplicate-return';
            returned.add(item.call_id);
        }
        if (item.type === 'compaction') {
            if (!validCompactionItem(item)) return 'output-compaction-content';
            if (!identified(item.id)) return 'output-compaction-id';
        }
        if (Object.hasOwn(item, 'id')) {
            if (!identified(item.id)) return 'output-item-id';
            if (itemIds.has(item.id)) return 'output-duplicate-item-id';
            itemIds.add(item.id);
        }
        if (!allowReplayMessages && item.type === 'message') {
            if (Object.hasOwn(item, 'role') && item.role !== 'assistant' ||
                response.status === 'completed' && item.role !== 'assistant') return 'output-message-role';
            if (response.status === 'completed' && !identified(item.id)) return 'output-item-id';
            if (response.status === 'completed' && (item.error != null || item.status !== 'completed')) return 'output-item-status';
        }
        if (item.type === 'message' && (!Array.isArray(item.content) || item.content.some(part => !typed(part) ||
            (!allowReplayMessages && response.status === 'completed' && !['output_text', 'refusal'].includes(part.type)) ||
            (part.type === 'output_text' && (typeof part.text !== 'string' || !wellFormed(part.text) ||
                (!allowReplayMessages && response.status === 'completed' && part.annotations !== undefined &&
                (!Array.isArray(part.annotations) || part.annotations.some(a => !citation(a,part.text)))))) ||
            (part.type === 'refusal' && !visibleText(part.refusal))))) return 'output-message-content';
        if (item.type === 'function_call' || item.type === 'custom_tool_call') {
            const custom = item.type === 'custom_tool_call';
            if (response.status === 'completed' && item.status !== undefined && item.status !== 'completed') return 'output-item-status';
            if (typeof item.call_id !== 'string' || !item.call_id.trim() ||
                typeof item.name !== 'string' || !item.name.trim() ||
                typeof item[custom ? 'input' : 'arguments'] !== 'string') {
                return custom ? 'output-custom-tool-call-fields' : 'output-function-call-fields';
            }
            if (callIds.has(item.call_id)) return 'output-duplicate-call-id';
            callIds.add(item.call_id);
            if (custom) continue;
            // In-progress output can contain unfinished argument text.
            if (response.status !== 'completed' && item.status !== 'completed') continue;
            try {
                const args = parseApiJson(item.arguments, { preserveNumbers: true });
                if (!args || typeof args !== 'object' || Array.isArray(args)) return 'output-function-call-arguments';
            } catch { return 'output-function-call-arguments'; }
        }
    }
}


const wellFormed = text => typeof text === 'string' && text.isWellFormed();
export const visibleText = text => wellFormed(text) && /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{M}\u2800]/u.test(text);
const dictionary = v => !!v && typeof v === 'object' && !Array.isArray(v);
const urlTarget = url => typeof url === 'string' && URL.canParse(url) && /^https?:\/\//i.test(url);
function citation(a,text) {
    if (!typed(a)) return false;
    const boundary = n => index(n) && n <= text.length && !/[\uDC00-\uDFFF]/u.test(text[n] ?? '');
    const span = boundary(a.start_index) && boundary(a.end_index) && a.start_index < a.end_index;
    switch(a.type) {
        case 'url_citation': return span && urlTarget(a.url) && visibleText(a.title);
        case 'container_file_citation': return span && identified(a.container_id) && identified(a.file_id) && visibleText(a.filename);
        case 'file_citation': return visibleText(a.filename) && identified(a.file_id) && boundary(a.index);
        case 'file_path': return identified(a.file_id) && boundary(a.index);
        default: return false;
    }
}
const validResult = v => dictionary(v) && ['text','file_id','filename'].every(k => v[k] === undefined || visibleText(v[k])) &&
    (v.score === undefined || Number.isFinite(v.score) && v.score >= 0 && v.score <= 1) &&
    (v.attributes == null || dictionary(v.attributes)) && [v.text,v.file_id,v.filename].some(visibleText);
const contentOutput = v => visibleText(v) || Array.isArray(v) && v.length > 0 && v.every(p =>
    p?.type === 'input_text' && visibleText(p.text) ||
    p?.type === 'input_image' && (identified(p.file_id) || identified(p.image_url)) ||
    p?.type === 'input_file' && [p.file_id,p.file_data,p.file_url].some(identified));
function returnedKind(item) {
    const bad = 'tool-unverified', good = 'structured';
    if (!identified(item.id)) return bad;
    if (item.type === 'local_shell_call_output') return visibleText(item.output) ? good : bad;
    if (!identified(item.call_id)) return bad;
    if (item.type === 'clock_call_output') return visibleText(item.output) ? good : bad;
    if (item.type === 'video_metadata_call_output') return ['server','client'].includes(item.execution) &&
        (visibleText(item.output) || dictionary(item.output) && Object.keys(item.output).length) ? good : bad;
    if (item.status !== 'completed') return bad;
    const out = item.output;
    switch (item.type) {
        case 'custom_tool_call_output': case 'function_call_output': return contentOutput(out) ? good : bad;
        case 'apply_patch_call_output': return out == null || wellFormed(out) ? good : bad;
        case 'computer_call_output': return out?.type === 'computer_screenshot' &&
            (identified(out.file_id) || identified(out.image_url)) ? good : bad;
        case 'shell_call_output':
            if (!Array.isArray(out) || !out.length || !out.every(row => wellFormed(row?.stdout) && wellFormed(row?.stderr) &&
                (row.outcome?.type === 'timeout' || row.outcome?.type === 'exit' && Number.isSafeInteger(row.outcome.exit_code)))) return bad;
            return out.some(row => row.outcome.exit_code !== 0) ? 'tool-failed' : good;
        case 'tool_search_output': return ['server','client'].includes(item.execution) && Array.isArray(item.tools) &&
            item.tools.every(typed) ? good : bad;
        case 'video_read_call_output': {
            if (!['server','client'].includes(item.execution)) return bad;
            if (visibleText(out)) return good;
            const time = v => Number.isFinite(v) && v >= 0;
            const frames = out?.frames ?? [];
            if (!Array.isArray(frames) || !frames.every((f,i) => time(f?.timestamp_seconds) &&
                (!i || frames[i-1].timestamp_seconds < f.timestamp_seconds) &&
                (f.image_url === undefined || identified(f.image_url)))) return bad;
            if (out?.audio !== undefined && (!time(out.audio?.start_seconds) ||
                out.audio.audio_url !== undefined && !identified(out.audio.audio_url))) return bad;
            return frames.length || out?.audio ? good : bad;
        }
        case 'program_output': return dictionary(item.result) && Object.keys(item.result).length ? good : bad;
        default: return bad;
    }
}

function validTool(item) {
    if (!identified(item.id)) return false;
    if (item.type === 'mcp_list_tools') return (item.status === undefined || item.status === 'completed') &&
        identified(item.server_label) && Array.isArray(item.tools) &&
        new Set(item.tools.map(t => t?.name)).size === item.tools.length &&
        item.tools.every(t => identified(t?.name) && dictionary(t.input_schema) && (t.input_schema.type === undefined || t.input_schema.type === 'object') && (t.input_schema.properties === undefined || dictionary(t.input_schema.properties)));
    if (item.status !== 'completed') return false;
    switch (item.type) {
        case 'image_generation_call': {
            if (!identified(item.result) || item.result.length > 64*1024*1024) return false;
            const bytes = Buffer.from(item.result,'base64');
            if (bytes.toString('base64') !== item.result) return false;
            try { return Boolean(verifyImageStructure(bytes,rasterFormat(bytes))); } catch { return false; }
        }
        case 'web_search_call': {
            const a = item.action;
            if (a?.type === 'open_page') return urlTarget(a.url);
            if (a?.type === 'find_in_page') return identified(a.pattern) && urlTarget(a.url);
            return a?.type === 'search' && (a.query === undefined || identified(a.query)) &&
                (a.queries === undefined || Array.isArray(a.queries) && a.queries.every(identified)) &&
                (a.sources === undefined || Array.isArray(a.sources) && a.sources.every(x => x?.type === 'url' && urlTarget(x.url)));
        }
        case 'file_search_call': return Array.isArray(item.queries) && item.queries.every(identified) &&
            (item.results == null || Array.isArray(item.results) && item.results.every(validResult));
        case 'mcp_call':
            if (!visibleText(item.output)) return false;
            if (!visibleText(item.name) || !visibleText(item.server_label)) return false;
            try { return typeof item.arguments === 'string' && dictionary(parseApiJson(item.arguments)); } catch { return false; }
        case 'code_interpreter_call': return identified(item.container_id) && (item.code === null || typeof item.code === 'string') &&
            Array.isArray(item.outputs) && item.outputs.every(v => v?.type === 'logs' && typeof v.logs === 'string' ||
                v?.type === 'image' && urlTarget(v.url));
        default: return false;
    }
}
export function responseOutputKinds(response) {
    const kinds = new Set();
    for (const item of response.output ?? []) {
        if (item.type !== 'message') {
            if (item.type === 'reasoning' && identified(item.id) && Array.isArray(item.summary) &&
                item.summary.every(s => s?.type === 'summary_text' && wellFormed(s.text)) && item.error == null &&
                (item.status === undefined || item.status === 'completed')) continue;
            const status = item.status;
            if (item.error != null || ['failed','cancelled','incomplete'].includes(status)) kinds.add('tool-failed');
            else if (item.type === 'mcp_approval_request') kinds.add('approval-required');
            else if (['queued','in_progress','searching','interpreting','generating','calling'].includes(status)) kinds.add('tool-pending');
            else if (item.type === 'current_time_reminder' || item.type === 'reasoning_deadline') {
                if (!identified(item.id) || !(item.type === 'current_time_reminder' ? visibleText(item.current_time) :
                    visibleText(item.deadline) && ['activated','updated','turn_start'].includes(item.reason))) kinds.add('tool-unverified');
            }
            else if (item.type === 'clock_call' || item.type === 'video_read_call' || item.type === 'video_metadata_call')
                kinds.add(identified(item.id) && identified(item.call_id) ? 'tool-call' : 'tool-unverified');
            else if (Object.hasOwn(itemStreamKinds, item.type) ||
                ['computer_call','local_shell_call','shell_call','apply_patch_call'].includes(item.type) ||
                item.type === 'tool_search_call' && item.execution === 'client') kinds.add('tool-call');
            else if (item.type.endsWith('_call') || item.type === 'mcp_list_tools')
                kinds.add(validTool(item) ? 'structured' : 'tool-unverified');
            else if (item.type.endsWith('_output')) kinds.add(returnedKind(item));
            else if (item.type === 'mcp_approval_response' && (!identified(item.id) || !identified(item.approval_request_id) || typeof item.approve !== 'boolean') ||
                item.type === 'reasoning') kinds.add('tool-unverified');
            else kinds.add('structured');
            continue;
        }
        for (const part of item.content) {
            if (part.type === 'refusal') kinds.add('refusal');
            else if (part.type === 'output_text' && visibleText(part.text)) kinds.add('text');
            else if (part.type !== 'output_text') kinds.add('structured');
        }
    }
    return kinds.size ? [...kinds] : ['empty'];
}
