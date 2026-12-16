const count = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// A raw Responses object reports all three base counts when usage is present.
// Local plans and old receipts can supply just the measurements they collected.
export function responseUsageIssue(usage, { required = false, partial = false } = {}) {
    if (usage == null) return required ? 'usage-missing' : undefined;
    if (!record(usage)) return 'usage-shape';
    const { input_tokens: input, output_tokens: output, total_tokens: total,
        input_tokens_details: inputDetails, output_tokens_details: outputDetails } = usage;
    if ([input, output, total].some(value => (value !== undefined || !partial) && !count(value))) return 'token-count';
    if (input !== undefined && output !== undefined &&
        (!count(input + output) || (total !== undefined && total !== input + output))) return 'token-total';
    if ([inputDetails, outputDetails].some(details => details !== undefined && !record(details))) return 'usage-detail-shape';
    const aliasCached = partial ? usage.cachedInputTokens : undefined;
    const aliasWrites = partial ? usage.cacheWriteTokens : undefined;
    if ((aliasCached !== undefined && inputDetails?.cached_tokens !== undefined && aliasCached !== inputDetails.cached_tokens) ||
        (aliasWrites !== undefined && inputDetails?.cache_write_tokens !== undefined && aliasWrites !== inputDetails.cache_write_tokens)) {
        return 'token-detail-conflict';
    }
    const cached = inputDetails?.cached_tokens === undefined ? aliasCached : inputDetails.cached_tokens;
    const writes = inputDetails?.cache_write_tokens === undefined ? aliasWrites : inputDetails.cache_write_tokens;
    const reasoning = outputDetails?.reasoning_tokens;
    for (const [value, parent] of [[cached, input], [writes, input], [reasoning, output],
        [inputDetails?.audio_tokens, input], [outputDetails?.audio_tokens, output],
        [outputDetails?.accepted_prediction_tokens, output], [outputDetails?.rejected_prediction_tokens, output]]) {
        if (value !== undefined && (!count(value) || (parent !== undefined && value > parent))) return 'token-detail-count';
    }
    if (cached !== undefined && writes !== undefined && (!count(cached + writes) ||
        (input !== undefined && cached + writes > input))) return 'cache-read-write-total';
    // Child counters are subsets. Count only the lower bound of a missing parent.
    const minimum = (input ?? Math.max((cached ?? 0) + (writes ?? 0), inputDetails?.audio_tokens ?? 0)) +
        (output ?? Math.max(reasoning ?? 0, outputDetails?.audio_tokens ?? 0,
            outputDetails?.accepted_prediction_tokens ?? 0, outputDetails?.rejected_prediction_tokens ?? 0));
    if (!count(minimum) || (total !== undefined && minimum > total)) return 'token-total';
    const split = inputDetails?.cache_write_tokens_details;
    if (split !== undefined && (!record(split) || !count(split.ttl_30m_tokens) || !count(split.ttl_12h_tokens) ||
        !count(writes) || !count(split.ttl_30m_tokens + split.ttl_12h_tokens) ||
        writes !== split.ttl_30m_tokens + split.ttl_12h_tokens)) return 'cache-write-split';
}
