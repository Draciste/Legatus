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
    const cached = inputDetails?.cached_tokens;
    const writes = inputDetails?.cache_write_tokens;
    const reasoning = outputDetails?.reasoning_tokens;
    for (const [value, parent] of [[cached, input], [writes, input], [reasoning, output]]) {
        if (value !== undefined && (!count(value) || (parent !== undefined && value > parent))) return 'token-detail-count';
    }
    if (cached !== undefined && writes !== undefined && (!count(cached + writes) ||
        (input !== undefined && cached + writes > input))) return 'cache-read-write-total';
    const split = inputDetails?.cache_write_tokens_details;
    if (split !== undefined && (!record(split) || !count(split.ttl_30m_tokens) || !count(split.ttl_12h_tokens) ||
        !count(writes) || !count(split.ttl_30m_tokens + split.ttl_12h_tokens) ||
        writes !== split.ttl_30m_tokens + split.ttl_12h_tokens)) return 'cache-write-split';
}
