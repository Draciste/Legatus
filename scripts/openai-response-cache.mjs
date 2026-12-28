import {responseUsageIssue} from './openai-response-usage.mjs';
export const baselineId=value=>typeof value==='string' && /^resp_[a-zA-Z0-9_-]{1,251}$/.test(value)?value:undefined;
const tag=value=>typeof value==='string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(value)?value:undefined;
const count=v=>Number.isSafeInteger(v)&&v>=0?v:undefined;
const reasons=new Set(('model_changed prompt_cache_key_changed tools_changed text_format_changed reasoning_effort_changed '+
    'verbosity_changed context_compacted input_changed service_tier_changed').split(' '));
const kinds=new Set(['cache_hit','cache_miss','comparison_response_not_found','unavailable']);

// The diagnostic compares two prefixes. The usage counters describe one
// response. In particular a hit in the comparison is not a billed cache read.
export function cacheEvidence(result,requested,provenance='request'){
    const d=result?.prompt_cache_diagnostics, raw=result?.prompt_cache_options?.comparison_response_id;
    if(requested==null && d==null && raw==null)return;
    const expected=baselineId(requested),reported=baselineId(raw);
    const type=tag(d?.type),reason=tag(d?.reason);
    const missed=count(d?.cache_missed_tokens),reusable=count(d?.comparison_reusable_tokens);
    const issues=[];
    const binding=requested!=null && !expected || raw!=null && !reported?'invalid':
        expected && reported?expected===reported?'matched':'mismatch':
        reported?'reported-only':expected?'expected-only':'unknown';
    if(['invalid','mismatch','expected-only','unknown'].includes(binding))issues.push('baseline-'+binding);
    if([reported,expected].some(v=>v && result?.id===v))issues.push('baseline-is-result');
    if(d==null)issues.push('diagnostic-not-reported');
    else if(!kinds.has(type))issues.push('unrecognized-type');
    else if(type==='cache_miss'){
        if(!reasons.has(reason))issues.push(reason?'unrecognized-reason':'missing-or-invalid-reason');
        if(missed===undefined)issues.push('missing-or-invalid-missed-tokens');
        if(d.comparison_reusable_tokens!==undefined && reusable===undefined)issues.push('invalid-reusable-tokens');
        if(missed>reusable)issues.push('missed-exceeds-comparison');
    }else if(['reason','cache_missed_tokens','comparison_reusable_tokens'].some(k=>Object.hasOwn(d,k)))issues.push('unexpected-miss-fields');
    const usage=result?.usage;
    const usageVerified=!responseUsageIssue(usage,{required:true});
    const cached=usageVerified?count(usage?.input_tokens_details?.cached_tokens):undefined;
    return {
        comparisonResponseId:expected??reported,...(reported?{reportedComparisonResponseId:reported}:{}),
        baseline:{state:binding,origin:expected?provenance:reported?'response':'unknown'},
        state:binding==='mismatch'?'baseline-mismatch':type??'not-reported',reason,
        comparison:{state:issues.length?'review':'complete',issues,independentlyBound:binding==='matched',
            verifiedForComparison:!issues.length&&binding==='matched'&&['cache_hit','cache_miss'].includes(type)},
        inputTokens:usageVerified?count(usage.input_tokens):undefined,cachedInputTokens:cached,
        usageEvidence:cached===undefined?'unconfirmed':'observed',savingsUSD:null,
        estimatedMissedTokens:missed,comparisonReusableTokens:reusable
    };
}
