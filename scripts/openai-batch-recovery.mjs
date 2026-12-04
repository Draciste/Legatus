import { createHash, randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { parseApiJson } from './openai-json.mjs';
import { checkPublicationTarget, discardStagedArtifact, openStagedArtifact, pinPublicationTarget, publishFile } from './publish-openai-file.mjs';
import { maxArtifactBytes } from './openai-local-limits.mjs';
import { responseOutputIssue } from './openai-stream-integrity.mjs';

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
        receipt.bytes < 0 || !/^[a-f0-9]{64}$/.test(receipt.sha256 ?? '')) {
        throw Error('Collect the matching file with its current files.content or batches.wait receipt, including SHA-256.');
    }
    return receipt;
}

async function scanArtifact(artifact, onRow, signal) {
    const file = await open(artifact.path, 'r');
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
        if (typeof row?.custom_id !== 'string' || !row.custom_id.length || row.custom_id.length > 1024) {
            throw Error('JSONL contains an invalid custom_id.');
        }
        await onRow(row, text.trimEnd());
    }
    try {
        const info = await file.stat();
        if (!info.isFile() || info.size !== artifact.bytes) throw Error('Artifact size differs from the recorded download.');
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
const batchBodyChecks = new Map([
    ['/v1/chat/completions', body => body.object === 'chat.completion' && nonemptyRows(body.choices, choice =>
        object(choice?.message) && choice.message.role === 'assistant' &&
        (typeof choice.message.content === 'string' || choice.message.content === null &&
            (nonemptyRows(choice.message.tool_calls, object) || object(choice.message.function_call) ||
                typeof choice.message.refusal === 'string')))],
    ['/v1/completions', body => body.object === 'text_completion' &&
        nonemptyRows(body.choices, choice => typeof choice?.text === 'string')],
    ['/v1/embeddings', body => body.object === 'list' && nonemptyRows(body.data, item =>
        item?.object === 'embedding' && Number.isSafeInteger(item.index) && item.index >= 0 &&
        (typeof item.embedding === 'string' && item.embedding.length > 0 ||
            nonemptyRows(item.embedding, value => Number.isFinite(JSON.isRawJSON(value) ? Number(value.rawJSON) : value))))],
    ['/v1/moderations', body => nonemptyRows(body.results, row => typeof row?.flagged === 'boolean' &&
        object(row.categories) && object(row.category_scores))],
]);
const imageBody = body => nonemptyRows(body.data, image => [image?.b64_json, image?.url]
    .some(value => typeof value === 'string' && value.length > 0));
batchBodyChecks.set('/v1/images/generations', imageBody);
batchBodyChecks.set('/v1/images/edits', imageBody);

function batchOutput(endpoint, response) {
    const body = response.body;
    if ([202, 206].includes(response.status_code)) return 'nonfinalResponses';
    const check = batchBodyChecks.get(endpoint);
    if (!object(body) || body.error != null) return 'invalidResponseOutputs';
    if (endpoint !== '/v1/responses') {
        return check ? check(body) ? 'verifiedResponseOutputs' : 'invalidResponseOutputs' : 'unassessedResponseOutputs';
    }
    if (body.object !== 'response') return 'invalidResponseOutputs';
    if (['queued', 'in_progress', 'incomplete', 'failed', 'cancelled'].includes(body.status)) return 'nonfinalResponses';
    if (body.status !== 'completed' || responseOutputIssue(body)) return 'invalidResponseOutputs';
    if (body.output.length === 0) return 'emptyResponseOutputs';
    if (body.output.some(item => item.type === 'message' && item.content.some(part => part.type === 'refusal'))) {
        return 'refusalResponses';
    }
    return 'verifiedResponseOutputs';
}

function addOutputEvidence(observed, issues, endpoint, row) {
    const state = batchOutput(endpoint, row.response);
    observed[state] = (observed[state] ?? 0) + 1;
    if (state !== 'verifiedResponseOutputs' && state !== 'unassessedResponseOutputs') {
        if (issues.length < 12) issues.push({ customId: row.custom_id, issue: state });
        return true;
    }
    return false;
}

export async function verifyBatchArtifacts(batch, files, signal, input) {
    const expected = { returned: batch.request_counts?.completed, errors: batch.request_counts?.failed };
    const observed = { returned: 0, errors: 0, expiredUnexecuted: 0 };
    const outputIssues = [];
    const ids = new Set();
    try {
        for (const file of files) {
            if (file.error) return { state: 'incomplete-download', expected };
            await scanArtifact(file, row => {
                if (ids.has(row.custom_id) || ids.size >= maxRows) throw Error('Invalid or excessive Batch result identities.');
                ids.add(row.custom_id);
                const result = classifyArtifactRow(row, batch.status, file.type);
                observed[result === 'reviewError' ? 'errors' : result]++;
                if (result === 'returned') addOutputEvidence(observed, outputIssues, batch.endpoint, row);
            }, signal);
        }
    } catch {
        return { state: signal?.aborted ? 'deadline' : 'invalid-results', expected, observed };
    }
    let inputIdsCompared = false, originalCount;
    if (input) {
        const original = new Set();
        try {
            await scanArtifact(requireDownload(input, batch.input_file_id), row => {
                if (!validInputRow(row, batch.endpoint) || original.has(row.custom_id)) throw Error('Invalid original request.');
                original.add(row.custom_id);
            }, signal);
        } catch {
            return { state: signal?.aborted ? 'deadline' : 'invalid-input', expected, observed, inputIdsCompared };
        }
        inputIdsCompared = true;
        originalCount = original.size;
        if (Array.from(ids).some(id => !original.has(id)) || (batch.status === 'completed' && ids.size !== original.size)) {
            return { state: 'input-id-mismatch', expected, observed, inputIdsCompared };
        }
    }
    if (!['completed', 'expired'].includes(batch.status) || batchCountIssue(batch, true)) {
        return { state: 'counts-unconfirmed', expected, observed, inputIdsCompared };
    }
    const rows = observed.returned + observed.errors + observed.expiredUnexecuted;
    const matches = rows === batch.request_counts.total && expected.returned === observed.returned &&
        [observed.errors, observed.errors + observed.expiredUnexecuted].includes(expected.errors) &&
        (!inputIdsCompared || ids.size === originalCount);
    return { state: matches ? (inputIdsCompared ? 'input-ids-verified' : 'counts-verified') : 'count-mismatch',
        expected, observed, inputIdsCompared, outputIssues };
}

function downloadFromResult(result) {
    if (result?.receipt?.action !== 'files.content') return null;
    if (result.data?.fileId != null && result.data.fileId !== result.receipt.requestedId) {
        throw Error('The result File ID disagrees with the requested File ID.');
    }
    return { ...result.data, fileId: result.receipt.requestedId };
}

function inputFromResult(result, sourcePath) {
    if (result?.receipt?.action === 'uploads.transfer' && result.receipt.resourceStatus === 'completed' &&
        result.data?.file?.id === result.receipt.fileId && result.data.file.purpose === 'batch') {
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

export async function planBatchRecovery({ wait, input, inputSourcePath, output, error, retryPath }) {
    const target = retryPath && await pinPublicationTarget(retryPath);
    const batch = wait?.data?.batch;
    if (wait?.receipt?.action !== 'batches.wait' || batch?.object !== 'batch' ||
        !/^batch_[A-Za-z0-9_-]+$/.test(batch.id ?? '') || batch.id !== wait.receipt.requestedId ||
        (wait.receipt.resourceId != null && wait.receipt.resourceId !== batch.id) ||
        (wait.receipt.resourceStatus != null && wait.receipt.resourceStatus !== batch.status) ||
        typeof batch.endpoint !== 'string' || !/^\/v1(?:\/[A-Za-z0-9_-]+)+$/.test(batch.endpoint) ||
        (batch.output_file_id && batch.output_file_id === batch.error_file_id) ||
        !terminalStates.has(batch.status)) {
        throw Error('A matching terminal Batch receipt with a valid endpoint and File identities is required.');
    }
    const original = requireDownload(inputFromResult(input, inputSourcePath), batch.input_file_id);
    const observed = new Map();
    const outputChecks = {}, outputIssues = [];
    for (const [kind, supplied] of [['output', output], ['error', error]]) {
        const fileId = batch[kind + '_file_id'];
        if (!fileId) continue;
        const listed = wait.data.files?.filter(file => file.type === kind && file.fileId === fileId) ?? [];
        const successful = listed.filter(receipt => !receipt.error).map(receipt => requireDownload(receipt, fileId));
        const artifact = requireDownload(supplied ? downloadFromResult(supplied) : successful[0], fileId);
        if (successful.some(receipt => receipt.bytes !== artifact.bytes || receipt.sha256 !== artifact.sha256)) {
            throw Error('Successful receipts disagree on the Batch artifact bytes.');
        }
        await scanArtifact(artifact, row => {
            if (observed.has(row.custom_id)) throw Error('Duplicate or conflicting result custom_id.');
            const state = classifyArtifactRow(row, batch.status, kind);
            const review = state === 'returned' && addOutputEvidence(outputChecks, outputIssues, batch.endpoint, row);
            observed.set(row.custom_id, review ? 'reviewOutput' : state);
        });
    }

    const tally = { returned: 0, expiredUnexecuted: 0, reviewError: 0, reviewOutput: 0, unresolved: 0 };
    const examples = { expiredUnexecuted: [], reviewError: [], reviewOutput: [], unresolved: [] };
    const seen = new Set();
    if (target) await checkPublicationTarget(target);
    const temporary = target && path.join(target.parent, '.legatus-part-' + randomUUID());
    const writer = temporary && await openStagedArtifact(temporary, 'wx', target);
    const retryHash = writer && createHash('sha256');
    let retryBytes = 0, staged;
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
            if (state === 'expiredUnexecuted' && writer) {
                const bytes = Buffer.from(text + '\n');
                await writer.writeFile(bytes);
                retryHash.update(bytes);
                retryBytes += bytes.length;
            }
        });
        if (!total || [...observed.keys()].some(id => !seen.has(id))) throw Error('Result IDs do not match the original input.');
        const counts = batch.request_counts;
        const countsMatch = Boolean(!batchCountIssue(batch, true) &&
            counts.total === total && counts.completed === tally.returned + tally.reviewOutput &&
            Number.isSafeInteger(counts.failed) && [tally.reviewError, tally.reviewError + tally.expiredUnexecuted].includes(counts.failed));
        const canPublish = batch.status === 'expired' && countsMatch && !tally.unresolved && tally.expiredUnexecuted > 0;
        if (writer) await writer.sync();
        await writer?.close();
        const publication = canPublish && temporary ? await publishFile(temporary, retryPath,
            { expectedBytes: retryBytes, expectedSha256: retryHash.digest('hex'), target }) : undefined;
        return { batchId: batch.id, batchStatus: batch.status, inputFileId: batch.input_file_id, total, countsMatch,
            tally, examples, outputChecks, outputIssues, canPublish, retryPath: canPublish ? retryPath ?? null : null, publication, submitted: false,
            note: 'Review flagged outputs separately. The retry file only includes explicitly unexecuted expired requests.' };
    } finally {
        await writer?.close();
        if (temporary) await discardStagedArtifact(temporary, staged, target);
    }
}
