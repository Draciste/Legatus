const count = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Choose rates by total input for one call, before removing reads and writes.
export function rateBands(model, pricing) {
    const known = /^gpt-(?:6\.3-astra|6\.2-(?:astra|sol)|6\.1-(?:terra|sol)|6-(?:luna|astra|sol)|5\.6-(?:sol|terra|luna)|5\.[45](?:-pro)?)(?:-\d{4}-\d\d-\d\d)?$/.test(model);
    const threshold = pricing?.longThresholdTokens ?? 272000;
    const splitRate = known || pricing?.longPerMillion != null || pricing?.longThresholdTokens != null;
    return { threshold, splitRate, invalid: splitRate && (!count(threshold) || !threshold || known && threshold !== 272000) };
}

// Sum decimal prices before rounding once. A missing rate for a nonzero
// component leaves the full price unknown, including for cache writes.
export function tokenCharge(bill, rates, discount = 1, premium = 0) {
    let sum = 0n, scale = 0;
    for (const [tokens, unit] of bill) {
        if (!count(tokens)) return null;
        if (!tokens) continue;
        const price = rates?.[unit];
        if (!Number.isFinite(price) || price < 0) return null;
        if (!price) continue;
        const [digits, exp = '0'] = String(price).split('e');
        const places = (digits.split('.')[1]?.length ?? 0) - Number(exp) + 6;
        if (places > scale) { sum *= 10n ** BigInt(places - scale); scale = places; }
        const value = BigInt(tokens) * BigInt(digits.replace('.', ''));
        if (!Number(String(value)+'e'+(-places))) return NaN;
        sum += value * 10n ** BigInt(scale - places);
    }
    if (![0,10,40].includes(premium)) return null;
    return Number(String(sum*BigInt(Math.round(discount*10))*BigInt(100+premium))+'e-'+(scale+3));
}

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
