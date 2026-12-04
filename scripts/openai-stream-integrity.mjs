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

// Store only digests of observed content. Hash UTF-16 code units so a JS
// surrogate pair split across events compares identically to the final field.
export function trackResponseContent({ resumed = false } = {}) {
    const parts = new Map();
    let incomplete = resumed, issue;
    const fingerprint = text => createHash('sha256').update(text, 'utf16le').digest('hex');
    return {
        observe(event) {
            const match = /^response\.(output_text|refusal|function_call_arguments|custom_tool_call_input)\.(delta|done)$/.exec(event.type);
            if (!match) return;
            const [, kind, phase] = match;
            const [field, content] = streamedFields[kind];
            const { item_id: id, output_index: output, content_index: part } = event;
            const value = event[phase === 'delta' ? 'delta' : field];
            if (typeof id !== 'string' || !id || !Number.isSafeInteger(output) || output < 0 ||
                (content && (!Number.isSafeInteger(part) || part < 0)) || typeof value !== 'string') {
                incomplete = true;
                return;
            }
            const key = JSON.stringify([kind, output, content ? part : null]);
            let record = parts.get(key);
            if (!record) {
                if (parts.size >= 4096) { incomplete = true; return; }
                record = { id, kind, output, part, field, content, hash: createHash('sha256'), hasDelta: false };
                parts.set(key, record);
            }
            if (record.id !== id) { issue ??= 'stream-item-identity'; return; }
            if (phase === 'done') {
                const digest = fingerprint(value);
                if (record.done && record.done !== digest) issue ??= 'stream-done-conflict';
                record.done = digest;
            } else if (record.done) {
                issue ??= 'stream-delta-after-done';
            } else {
                record.hasDelta = true;
                record.hash.update(value, 'utf16le');
            }
        },
        verify(response, contiguous = true) {
            if (response.status !== 'completed' || !Array.isArray(response.output)) return { state: 'not-assessed' };
            for (const record of parts.values()) {
                const item = response.output[record.output];
                const value = record.content ? item?.content?.[record.part] : item;
                const kind = record.content ? record.kind : record.kind === 'function_call_arguments' ? 'function_call' : 'custom_tool_call';
                if (item?.id !== record.id || value?.type !== kind || typeof value[record.field] !== 'string') {
                    issue ??= 'stream-output-part-missing';
                    continue;
                }
                const expected = fingerprint(value[record.field]);
                if (record.done && record.done !== expected || !resumed && contiguous && record.hasDelta &&
                    record.hash.copy().digest('hex') !== expected) issue ??= 'stream-output-content-mismatch';
            }
            return issue ? { state: 'mismatch', reason: issue } :
                { state: parts.size ? incomplete || !contiguous ? 'partial' : 'observed-parts-match' : 'not-assessed',
                    observedParts: parts.size };
        },
    };
}

export function hasInvalidCompactionInput(input) {
    return Array.isArray(input) && input.some(item => item?.type === 'compaction' && !validCompactionItem(item));
}

export function responseOutputIssue(response) {
    if (!response || (response.status !== 'completed' && response.output === undefined)) return;
    if (!Array.isArray(response.output)) return 'output-array';
    const typed = item => item !== null && typeof item === 'object' && !Array.isArray(item) &&
        typeof item.type === 'string' && item.type.trim().length > 0;
    const callIds = new Set();
    for (const item of response.output) {
        if (!typed(item)) return 'output-item';
        if (item.type === 'message' && (!Array.isArray(item.content) || item.content.some(part => !typed(part) ||
            (part.type === 'output_text' && typeof part.text !== 'string') ||
            (part.type === 'refusal' && typeof part.refusal !== 'string')))) return 'output-message-content';
        if (item.type === 'compaction') {
            if (!validCompactionItem(item)) return 'output-compaction-content';
            if (typeof item.id !== 'string' || !item.id.trim()) return 'output-compaction-id';
        }
        if (item.type === 'function_call' || item.type === 'custom_tool_call') {
            const custom = item.type === 'custom_tool_call';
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
