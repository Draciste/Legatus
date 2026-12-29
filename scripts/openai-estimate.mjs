// Shared pricing, capacity and context arithmetic. No dependency on a CLI entry point.
import { lifecycle } from './openai-observations.mjs';
import { rateBands, responseUsageIssue, tokenCharge } from './openai-response-usage.mjs';
import { exactZonedTime as zonedTime } from './openai-json.mjs';
import { operationCatalog } from './openai-agents.mjs';
import {decimalSum} from './openai-review.mjs';
import {planningReview} from './openai-source-watch.mjs';
import {planningDates} from './openai-watch.mjs';
import {assessPricing,normalizedTier,euFastDeadline} from './openai-routing.mjs';

export function validCount(value) { return Number.isSafeInteger(value) && value >= 0; }
export function validMoney(value) { return Number.isFinite(value) && value >= 0; }
function pricingDate(value) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return zonedTime(value + 'T00:00:00Z');
    return zonedTime(value);
}

function remaining(limit, used) {
    return validCount(limit) && validCount(used) ? limit - used : null;
}

function cacheWriteCharges(total, split, requireSplit = false) {
    if (split) {
        const [short, long] = split;
        if (![short, long, short + long].every(validCount) || (total !== undefined && total !== short + long)) return null;
        return [[short, 'cacheWrite30m'], [long, 'cacheWrite12h']];
    }
    if (!validCount(total) || (requireSplit && total !== 0)) return null;
    return [[total, 'cacheWrite']];
}

function estimateContext(context, forecast) {
    if (!context || !Number.isSafeInteger(context.windowTokens) || context.windowTokens <= 0) {
        return { state: 'unverified', reason: 'context-window-unavailable-or-invalid' };
    }
    const { windowTokens } = context;
    const multiRound = forecast.multiStep === true || forecast.singleRequest === false || context.usesTools === true;
    const defaultFraction = multiRound ? 0.15 : 0.08;
    const additionalInputTokens = context.additionalInputTokens ?? 0;
    const outputAllowance = context.outputAllowanceTokens ?? forecast.outputTokens;
    const headroomTokens = context.headroomTokens ?? Math.ceil(windowTokens * defaultFraction);
    const partitioning = context.partitioning ?? 'undecided';
    const overBudgetState = {
        'independent-parts': 'split-or-replan',
        'single-context': 'replan-single-context',
        undecided: 'replan-required',
    };
    if (![additionalInputTokens, outputAllowance, headroomTokens].every(validCount) ||
        typeof partitioning !== 'string' || !Object.hasOwn(overBudgetState, partitioning) ||
        (context.usesTools != null && typeof context.usesTools !== 'boolean') ||
        (forecast.multiStep !== undefined && typeof forecast.multiStep !== 'boolean')) {
        return { state: 'unverified', reason: 'invalid-context-forecast', windowTokens };
    }
    const plannedOutputTokens = Math.max(forecast.outputTokens, outputAllowance);
    const reservedTokens = plannedOutputTokens + additionalInputTokens + headroomTokens;
    const plannedTokens = forecast.inputTokens + reservedTokens;
    if (![reservedTokens, plannedTokens].every(validCount)) {
        return { state: 'unverified', reason: 'context-forecast-out-of-range', windowTokens };
    }
    const fitsEstimate = plannedTokens <= windowTokens;
    return { state: fitsEstimate ? 'within-estimate' : overBudgetState[partitioning], windowTokens, partitioning,
        inputTokens: forecast.inputTokens, additionalInputTokens, plannedOutputTokens, headroomTokens,
        headroomBasis: context.headroomTokens == null ?
            (multiRound ? 'tool-or-multi-round-default' : 'single-round-default') : 'caller-supplied',
        reservedTokens, plannedTokens, remainingTokens: windowTokens - plannedTokens,
        suggestedInitialInputTokens: Math.max(0, windowTokens - reservedTokens), fitsEstimate,
        advisoryOnly: true };
}

export function estimateWork(input) {
    if (Object.hasOwn(input,'requests')) {
        const {requests}=input;
        if (Object.keys(input).length!==1 || !Array.isArray(requests) || !requests.length || requests.length>10000 ||
            requests.some(r=>!r?.forecast || typeof r.forecast!=='object' || Array.isArray(r.forecast) ||
                ['multiStep','multi_step'].some(k=>Object.hasOwn(r.forecast,k)&&r.forecast[k]!==false) ||
                ['singleRequest','single_request'].some(k=>Object.hasOwn(r.forecast,k)&&r.forecast[k]!==true) ||
                Object.hasOwn(r,'requests')))
            throw Error('Supply only requests, each a complete single-request plan (1–10000).');
        const items=requests.map(r=>estimateWork({...r,forecast:{...r.forecast,singleRequest:true}}));
        const currency=items[0].currency;
        const total=items.every(i=>i.currency===currency && i.estimatedTokenCost!=null && i.planValidation==='valid')
            ? decimalSum(items.map(row=>row.estimatedTokenCost)):null;
        return {items,currency:items.every(i=>i.currency===currency)?currency:null,
            estimatedTokenCost:validMoney(total)?total:null,scope:'individual-requests',advisoryOnly:true};
    }
    return estimateOne(input,false);
}

// Only the work planner can review a route before a count is available.
// The estimate command (including its requests array) still needs actual counts.
export function assessWorkPlan(input) {
    return estimateOne(input,input.forecast===undefined);
}

function estimateOne(input,routeOnly) {
    const {model,mode,pricing,background,background_options,service_tier,stream}=input;
    let {scope,capacity={},forecast,usage,context}=input;
    const unusedFields=[];
    function normalize(section,obj,fields) {
        if (!obj || typeof obj!=='object' || Array.isArray(obj)) return obj;
        const out=Object.create(null), allowed=fields.split(' ');
        for(const [key,value] of Object.entries(obj)){
            const camel=key.replace(/_([a-z])/g,(_,ch)=>ch.toUpperCase());
            const dest=allowed.includes(camel)?camel:key;
            if(!allowed.includes(dest)) unusedFields.push(section+'.'+key);
            if(Object.hasOwn(out,dest) && JSON.stringify(value)!==JSON.stringify(out[dest]))
                throw Error('Conflicting planning aliases for '+section+'.'+dest);
            out[dest]=value;
        }
        return out;
    }
    forecast=normalize('forecast',forecast,'inputTokens outputTokens rpm tpm minuteWindows minuteWindowsCoverPeak multiStep singleRequest queueScope queuedInputTokens tpmHeadroomTokens sameMinuteAdditionalInputTokens cachedInputTokens cacheWriteTokens cacheWriteTokensDetails');
    if(Array.isArray(forecast?.minuteWindows)) forecast.minuteWindows=forecast.minuteWindows.map((v,i)=>normalize('forecast.minuteWindows['+i+']',v,'modelInputTokens modelOutputTokens'));
    capacity=normalize('capacity',capacity,'tpm rpm tpmUsed rpmUsed sharedQueueInputTokens sharedQueueUsed source sourceAction sourceMethod checkedAt validUntil organization project model limitGroup mode scopeConfirmed');
    scope=normalize('scope',scope,'organization project limitGroup');
    context=normalize('context',context,'windowTokens partitioning additionalInputTokens outputAllowanceTokens headroomTokens usesTools');
    const evidence=planningDates(input);
    const observation=input.modelObservation??(evidence.effectiveDate?{id:model,shutdown_date:evidence.effectiveDate}:undefined);
    const lifetime=observation?.id===model && typeof model==='string' ? lifecycle(observation) :
        {model,state:observation==null?'unknown':'different-model'};
    const horizon=zonedTime(input.expectedFinish);
    if(lifetime.shutdownDate && horizon!=null)
        lifetime.overlapsShutdownDate=horizon >= zonedTime(lifetime.shutdownDate+'T00:00:00Z');
    if(evidence.publicDate||evidence.bundledDate||evidence.familyRisk||evidence.withdrawn){
        const conflict=Boolean(evidence.effectiveDate&&
            (lifetime.state==='no-date-announced'||lifetime.shutdownDate&&lifetime.shutdownDate!==evidence.effectiveDate));
        lifetime.retirementEvidence={...evidence,observationConflict:conflict};
        if(evidence.warningDate && horizon!=null){
            lifetime.overlapsWarningDate=horizon>=zonedTime(evidence.warningDate+'T00:00:00Z');
        }
    }
    const window=background_options?.completion_window;
    const deferred=window==='2h' || window==='8h';
    const queued=deferred || mode==='batch';
    const inherited=service_tier==null || service_tier==='auto';
    const tier=t=>normalizedTier(t,model);
    const routing=assessPricing(input);
    const publicWarnings=planningReview(input);
    if(evidence.unreadable)publicWarnings.push('unverified-public-cache');
    if(evidence.uncertainScope)publicWarnings.push('review-public-scope');
    const scopes=evidence.scopes;
    for(const entry of scopes){
        if(entry.conflict||entry.omitted||entry.timing==='unknown')publicWarnings.push('review-'+entry.code+'-date');
        if(entry.code==='endpoint'){
            const edge=zonedTime(entry.warningDate+'T00:00:00Z');
            if(BigInt(Date.now())*1000000n>=edge || horizon!=null&&horizon>=edge)
                publicWarnings.push('endpoint-retired');
        }
    }
    const euEnd=tier(mode)==='fast' && routing.region==='eu' &&
        (scopes.find(row=>row.code==='eu-fast')?.warningDate??euFastDeadline(model));
    if(euEnd){
        const edge=zonedTime(euEnd+'T00:00:00Z');
        routing.euFastEnd=euEnd;
        if(BigInt(Date.now())*1000000n>=edge || horizon!=null && horizon>=edge){
            routing.issues.push('eu-fast-retired');
            routing.scope='unverified';
            routing.premiumPercent=null;
        }
    }
    const inconsistentTier=!inherited && tier(service_tier)!==tier(mode);
    const {threshold,splitRate,invalid:invalidBands}=rateBands(model,pricing);
    const multiple=forecast?.multiStep===true || forecast?.singleRequest===false;
    const ambiguous=multiple || mode==='batch' && forecast?.singleRequest!==true;
    const promoEnd=zonedTime('2027-03-01T00:00:00-08:00');
    const transition=mode==='ultrafast' && /^gpt-6\.2-(astra|sol)(-|$)/.test(model) &&
        (zonedTime(pricing?.checkedAt)??0n)<promoEnd && (BigInt(Date.now())*1000000n>=promoEnd || horizon!=null && horizon>=promoEnd);
    const cardInvalid=invalidBands ||
        pricing?.discountIncluded!=null && typeof pricing.discountIncluded!=='boolean';
    const discountKnown=/^gpt-(?:6\.3-astra|6\.2-(?:astra|sol)|6\.1-terra|6-luna)(?:-\d{4}-\d\d-\d\d)?$/.test(model);
    const windowValid=background_options===undefined || background===true && mode!=='batch' &&
        (window==='soonest' || deferred && discountKnown && ['standard','default','background'].includes(mode) &&
            (inherited || service_tier==='default') && (stream==null || stream===false));
    const astra63=/^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$/.test(model);
    const discount=windowValid && deferred && !inherited && !pricing?.discountIncluded ?
        ({'2h':0.7,'8h':0.6}[window]??1):1;

    // Preserve extension metadata. Misspelt planning fields must not produce a positive fit.
    for (const [section,data,known] of [
        ['forecast',forecast,'inputTokens outputTokens rpm tpm minuteWindows minuteWindowsCoverPeak multiStep queueScope queuedInputTokens tpmHeadroomTokens sameMinuteAdditionalInputTokens singleRequest'],
        ['capacity',capacity,'tpm rpm tpmUsed rpmUsed sharedQueueInputTokens sharedQueueUsed'],
        ['context',context,'windowTokens partitioning additionalInputTokens outputAllowanceTokens headroomTokens usesTools']
    ]) {
        const fields = known.split(' ');
        for (const key of Object.keys(data ?? {})) {
            if (fields.includes(key) || /^cache/i.test(key)) continue;
            const candidate = fields.find(f => {
                const a=f.toLowerCase(), b=key.toLowerCase();
                if (Math.abs(a.length-b.length)>1 || b.length<3) return false;
                for(let i=0;i<Math.max(a.length,b.length);i++)
                    if (a[i]!==b[i]) return a.slice(i+Number(a.length>=b.length))===b.slice(i+Number(b.length>=a.length)) ||
                        a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2);
                return true;
            });
            if (candidate) throw Error('Unknown planning field '+section+'.'+key+'. Check '+section+'.'+candidate+'.');
        }
    }
    const routeWarnings=partialRequest=>[
        ...publicWarnings,...routing.issues,
        ...(evidence.familyRisk?['family-risk']:[]),
        ...(evidence.omitted?['retirement-record-omitted']:[]),
        ...(evidence.withdrawn?['retirement-withdrawn']:[]),
        ...(euEnd?['eu-fast-transition']:[]),
        ...(partialRequest?['partition-smaller-than-request']:[]),
        ...(['invalid-date','different-model','date-reached'].includes(lifetime.state) || lifetime.overlapsShutdownDate || lifetime.overlapsWarningDate ||
            evidence.conflict || lifetime.retirementEvidence?.observationConflict
            ? ['review-model-lifecycle']:[]),
        ...(input.expectedFinish!=null && horizon==null ? ['invalid-finish-time']:[]),
        ...(!windowValid?['unsupported-background-window']:[]),
        ...(deferred && inherited?['confirm-actual-tier']:[]),
        ...(inconsistentTier?['service-tier-conflict']:[]),
        ...(cardInvalid?['invalid-price-card']:[]),
        ...(transition?['ultrafast-price-transition']:[]),
        ...(unusedFields.length?['unused-planning-fields']:[]),
    ];
    // Keep lifecycle, tier and window evidence. A zero-token request would
    // manufacture positive budget, capacity and context decisions.
    if (routeOnly) return {
        modelLifecycle:lifetime, referenceWarnings:publicWarnings,
        planningWarnings:routeWarnings(false), planValidation:'missing-forecast',
        context:{state:'unverified',reason:'missing-forecast'}, checks:[], currency:null
    };
    const usageIssue = responseUsageIssue(usage, { partial: true });
    if (usageIssue) usage = undefined;
    if (typeof model !== 'string' || !model.trim() || typeof mode !== 'string' || !mode.trim() || !forecast ||
        !validCount(forecast.inputTokens) || !validCount(forecast.outputTokens)) {
        throw Error('Supply model, mode and estimated input/output token counts. Include reasoning in output.');
    }
    const matchingPrice = pricing?.model === model && tier(pricing?.mode) === tier(mode) && typeof pricing.currency === 'string' &&
        /^[A-Z]{3}$/.test(pricing.currency) && typeof pricing.source === 'string' && Boolean(pricing.source.trim()) &&
        pricingDate(pricing.checkedAt) !== null;
    const modeKnown = ['standard','default','fast','priority','flex','ultrafast','batch','background'].includes(mode) &&
        !(astra63 && mode==='ultrafast' || /^gpt-6\.[23]-/.test(model) && mode==='flex');
    function tokenCost(input, output, cached, writes, baseOnly=false) {
        if (!writes || ![input, output, cached].every(validCount)) return null;
        const ordinary = input - cached - writes.reduce((sum, [count]) => sum + count, 0);
        if (ordinary < 0) return null;
        const bill = [[ordinary, 'input'], [cached, 'cachedInput'], ...writes, [output, 'output']];
        if (!matchingPrice || !windowValid || !modeKnown || deferred && inherited || inconsistentTier || transition || cardInvalid) return null;
        let rates=pricing.perMillion;
        if (splitRate && input>threshold) {
            if (ambiguous) return null;
            rates=pricing.longPerMillion;
        }
        if (!baseOnly && routing.issues.length) return null;
        return tokenCharge(bill,rates,discount,baseOnly?0:routing.premiumPercent);
    }
    const badCapacity = !capacity || typeof capacity !== 'object' || Array.isArray(capacity) ||
        ['tpm','rpm','tpmUsed','rpmUsed','sharedQueueInputTokens','sharedQueueUsed'].some(k =>
            capacity[k] != null && !validCount(capacity[k]));
    if (badCapacity) capacity = {};
    const forecastSplit = forecast.cacheWriteTokensDetails;
    const cacheIssues = Object.keys(forecast).filter(key => /cache/i.test(key) &&
        !['cachedInputTokens','cacheWriteTokens','cacheWriteTokensDetails'].includes(key));
    for (const key of ['cachedInputTokens','cacheWriteTokens']) {
        if (key in forecast && !validCount(forecast[key])) cacheIssues.push(key);
    }
    if (forecastSplit !== undefined && (!forecastSplit ||
        Object.keys(forecastSplit).some(k => !['ttl30mTokens','ttl12hTokens'].includes(k))))
        cacheIssues.push('cacheWriteTokensDetails');
    const forecastWrites = forecastSplit == null ? cacheWriteCharges(forecast.cacheWriteTokens ?? 0) :
        cacheWriteCharges(forecast.cacheWriteTokens, [forecastSplit.ttl30mTokens, forecastSplit.ttl12hTokens]);
    if (!forecastWrites) cacheIssues.push('cacheWriteTokensDetails');
    else if (!cacheIssues.length && (forecast.cachedInputTokens ?? 0) +
        forecastWrites.reduce((sum,[n]) => sum+n,0) > forecast.inputTokens) cacheIssues.push('cache-total');
    const estimatedAmount = cacheIssues.length ? null : tokenCost(forecast.inputTokens, forecast.outputTokens,
        forecast.cachedInputTokens ?? 0, forecastWrites);
    const baseCost=cacheIssues.length?null:tokenCost(forecast.inputTokens,forecast.outputTokens,
        forecast.cachedInputTokens??0,forecastWrites,true);
    const usageDetails = usage?.input_tokens_details;
    const nativeWrites = usageDetails?.cache_write_tokens;
    const nativeSplit = usageDetails?.cache_write_tokens_details;
    const observedWrites = nativeWrites !== undefined || nativeSplit != null
        ? cacheWriteCharges(nativeWrites, nativeSplit == null ? undefined : [nativeSplit.ttl_30m_tokens, nativeSplit.ttl_12h_tokens], true)
        : cacheWriteCharges(usage?.cacheWriteTokens ?? 0);
    const observedAmount = usage ? tokenCost(usage.input_tokens, usage.output_tokens,
        usageDetails?.cached_tokens ?? usage.cachedInputTokens, observedWrites) : null;
    const estimate = validMoney(estimatedAmount) ? estimatedAmount : null;
    const observed = validMoney(observedAmount) ? observedAmount : null;
    const outOfRange = [estimatedAmount !== null && estimate === null && 'estimatedTokenCost',
        observedAmount !== null && observed === null && 'observedTokenCostAtGivenRates'].filter(Boolean);
    const windows = forecast.minuteWindows;
    const validWindows = Array.isArray(windows) && windows.length > 0 && windows.every(window =>
        validCount(window?.modelInputTokens) && validCount(window.modelOutputTokens) &&
        validCount(window.modelInputTokens + window.modelOutputTokens));
    const windowPeak = validWindows ? windows.reduce(
        (peak, window) => Math.max(peak, window.modelInputTokens + window.modelOutputTokens), 0) : null;
    const explicit = validCount(forecast.tpm) ? forecast.tpm : null;

    const hasWork = forecast.inputTokens > 0 || forecast.outputTokens > 0;
    const partialRequest=queued && forecast.singleRequest===true && forecast.queueScope==='partition' &&
        forecast.queuedInputTokens<forecast.inputTokens;
    const validMeasures = !partialRequest && ['rpm','tpm','queuedInputTokens','tpmHeadroomTokens'].every(key =>
        forecast[key] === undefined || validCount(forecast[key])) &&
        (windows === undefined || validWindows) && (!forecast.minuteWindowsCoverPeak || validWindows) &&
        (!hasWork || forecast.rpm !== 0 && forecast.tpm !== 0 &&
            !(queued && forecast.inputTokens > 0 && forecast.queuedInputTokens === 0) &&
            !(forecast.minuteWindowsCoverPeak && windowPeak === 0)) &&
        (forecast.queueScope === undefined || queued && forecast.queueScope === 'partition' &&
            validCount(forecast.queuedInputTokens) && forecast.queuedInputTokens > 0);
    const validPlan = windowValid && !inconsistentTier && !cardInvalid &&
        (forecast.singleRequest===undefined || typeof forecast.singleRequest==='boolean' && !(forecast.singleRequest && forecast.multiStep)) && !unusedFields.length && !cacheIssues.length && !badCapacity && modeKnown && validMeasures && (forecast.multiStep === undefined || typeof forecast.multiStep === 'boolean') &&
        (forecast.minuteWindowsCoverPeak === undefined || typeof forecast.minuteWindowsCoverPeak === 'boolean') &&
        (forecast.sameMinuteAdditionalInputTokens === undefined || validCount(forecast.sameMinuteAdditionalInputTokens));
    const singleRequest = !queued && !multiple
        ? forecast.inputTokens + forecast.outputTokens : 0;
    let baseTpm = null;
    if ((forecast.tpm == null || explicit !== null) && (windows === undefined || validWindows)) {
        if (explicit !== null || windowPeak !== null || singleRequest) {
            baseTpm = Math.max(explicit ?? 0, windowPeak ?? 0, singleRequest);
        }
    }
    const peakScope = !validCount(baseTpm) ? 'unknown' :
        windowPeak !== null && windowPeak > Math.max(explicit ?? 0, singleRequest) &&
            forecast.minuteWindowsCoverPeak !== true ? 'window-sample' : singleRequest ? 'single-request' :
        explicit !== null && (windowPeak ?? 0) <= explicit ? 'explicit-estimate' :
            validWindows && forecast.minuteWindowsCoverPeak === true ? 'asserted-window-coverage' : 'window-sample';
    const tpmHeadroom = forecast.tpmHeadroomTokens ?? 0;
    // Context growth may span minutes. Count only additions outside the supplied peak estimate.
    const extra = forecast.sameMinuteAdditionalInputTokens ?? 0;
    const tpmNeeded = validCount(baseTpm) && validCount(tpmHeadroom) && validCount(extra)
        ? baseTpm + tpmHeadroom + extra : null;
    const label = value => typeof value === 'string' && Boolean(value.trim());
    const projectMatches = (scope?.project === null || label(scope?.project)) && capacity.project === scope.project;
    const modelMatches = scope?.limitGroup == null ? capacity.limitGroup == null && capacity.model === model :
        label(scope.limitGroup) && scope.limitGroup === capacity.limitGroup;
    const scopeMatches = label(scope?.organization) && scope.organization === capacity.organization &&
        projectMatches && modelMatches && tier(mode) === tier(capacity.mode);
    const now = BigInt(Date.now()) * 1000000n;
    const checkedAt = zonedTime(capacity.checkedAt);
    const validUntil = zonedTime(capacity.validUntil);
    const capacityExpired = validUntil !== null && validUntil < now;
    const method = typeof capacity.sourceMethod === 'string' ? capacity.sourceMethod.trim().toUpperCase() : undefined;
    const sourceAction = typeof capacity.sourceAction === 'string' ? capacity.sourceAction.trim().toLowerCase() : '';
    const actions = operationCatalog();
    const sourceMetadata = Object.hasOwn(actions, sourceAction) ? actions[sourceAction] : undefined;
    const unknownSource = capacity.sourceAction != null && !sourceMetadata &&
        !['retrieveresponse', 'inputtokens', 'models', 'responses', 'batch', 'security'].includes(sourceAction);
    const billingRead = sourceMetadata?.credential === 'openai-admin-api-key';
    const direct = (capacity.sourceAction == null && capacity.sourceMethod == null) ||
        (['responses', 'responses.create'].includes(sourceAction) && mode !== 'batch' &&
            (capacity.sourceMethod == null || method === 'POST'));
    // Check internal consistency separately from shared model or project scope.
    const expectedMethod = ({ responses:'POST',retrieveresponse:'GET',models:'GET',inputtokens:'POST',
        'responses.inputtokens':'POST','responses.multiagent.inputtokens':'POST','vectorstores.search':'POST' })[sourceAction] ??
        (sourceAction.endsWith('.delete') ? 'DELETE' :
        ['read','wait','watch','download'].includes(sourceMetadata?.kind) ? 'GET' :
        ['write','transfer','render','voice'].includes(sourceMetadata?.kind) ? 'POST' : undefined);
    const methodConflict = Boolean(capacity.sourceMethod != null && (!sourceAction || !method || method !== expectedMethod));
    const sourceApplies = !['batch','security'].includes(sourceAction) && !billingRead && !unknownSource && !methodConflict &&
        (capacity.sourceMethod == null || ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) &&
        (direct || capacity.scopeConfirmed === true);
    const fresh = Boolean(sourceApplies && label(capacity.source) && checkedAt !== null && validUntil !== null &&
        checkedAt <= now && validUntil >= now && validUntil >= checkedAt);
    const priceCheckedAt = zonedTime(pricing?.checkedAt);
    const priceValidUntil = zonedTime(pricing?.validUntil);
    const priceFresh=priceCheckedAt!==null && priceValidUntil!==null && priceCheckedAt<=now &&
        priceValidUntil>=now && (input.expectedFinish==null || horizon!=null && priceValidUntil>=horizon);
    const againstBudget=!publicWarnings.length && priceFresh && validPlan && !routing.issues.length && estimate!==null &&
        !(inherited && mode!=='batch') && forecast.singleRequest===true && !unusedFields.length &&
        !lifetime.overlapsShutdownDate && !lifetime.overlapsWarningDate && lifetime.state!=='date-reached' &&
        !evidence.conflict && !evidence.familyRisk && !evidence.omitted && !lifetime.retirementEvidence?.observationConflict;
    const queueNeed = queued && (forecast.queueScope !== 'partition' || partialRequest)
        ? Math.max(forecast.inputTokens, forecast.queuedInputTokens ?? 0) : forecast.queuedInputTokens;
    const checks = [
        ['tpm', remaining(capacity.tpm, capacity.tpmUsed), tpmNeeded],
        ['rpm', remaining(capacity.rpm, capacity.rpmUsed), forecast.rpm],
        ['sharedQueueInputTokens', remaining(capacity.sharedQueueInputTokens, capacity.sharedQueueUsed), queueNeed],
    ].map(([kind, free, need]) => {
        const numericalFit = free !== null && validCount(need) ? need <= free : null;
        const canConfirmFit = !publicWarnings.some(s=>s.endsWith('rate-limits')||s.endsWith('public-cache')) && validPlan && (!deferred || kind==='sharedQueueInputTokens') && (kind !== 'tpm' || peakScope !== 'window-sample' || numericalFit === false);
        return { kind, free, need: validCount(need) ? need : null, numericalFit,
            fitsEstimate: scopeMatches && fresh && canConfirmFit ? numericalFit : null };
    });
    return { model, mode, modelLifecycle:lifetime,
        ...(scopes.length?{scopeDates:scopes}:{}),
        ...(publicWarnings.length?{referenceWarnings:publicWarnings}:{}), ...(cacheIssues.length ? { invalidCacheFields:cacheIssues } : {}),
        ...(badCapacity ? { capacityIssue:'invalid-capacity' } : {}),
        planValidation: badCapacity ? 'invalid-capacity' : validPlan ? routing.issues.length?'unverified-route':'valid' : modeKnown ? 'invalid-forecast' : 'unknown-mode',
        sameMinuteAdditionalInputTokens: validCount(extra) ? extra : null,
        currency: matchingPrice ? pricing.currency : null,
        routing, globalBaseTokenCost:validMoney(baseCost)?baseCost:null,
        tokenBudget:{state:againstBudget?'estimate-only':'unconfirmed',amount:againstBudget?estimate:null,
            includesNonTokenCosts:false,dispatchAuthorized:false},
        estimatedTokenCost: estimate, observedTokenCostAtGivenRates: observed,
        estimateDelta: estimate !== null && observed !== null ? observed - estimate : null,
        ...(outOfRange.length ? { outOfRange } : {}),
        ...(usageIssue ? { observedUsageVerification: { state: 'unverified', reason: usageIssue } } : {}),
        observedTokens: usage ? { input: usage.input_tokens, output: usage.output_tokens,
            reasoning: usage.output_tokens_details?.reasoning_tokens } : null,
        ...(unusedFields.length?{unusedFields}:{}),
        ...(window?{completionWindow:window,tokenDiscountFactor:windowValid && !(deferred && inherited) && !inconsistentTier ? discount:null}:{}),
        planningWarnings: [
            ...routeWarnings(partialRequest),
            ...(splitRate && forecast.inputTokens>threshold && estimate==null?[ambiguous?'price-per-request-required':'long-context-rate-required']:[]),
            ...(['batch','security'].includes(sourceAction)?['specify-source-operation']:[]),
            ...(!matchingPrice || !priceFresh ? ['price-unconfirmed'] : []),
            ...(badCapacity || !scopeMatches || !fresh ? ['capacity-unconfirmed'] : []),
            ...(methodConflict ? ['source-method-conflict'] : [])
        ],
        pricingEvidence: matchingPrice ? { source: pricing.source, checkedAt: pricing.checkedAt, validUntil: pricing.validUntil,
            scope:routing.scope, base:'global-only', fresh:priceFresh } : null,
        peakTpm: { explicit, windowPeak, base: validCount(baseTpm) ? baseTpm : null, scope: peakScope,
            inputsDisagree: explicit !== null && windowPeak !== null && explicit !== windowPeak ||
                 (explicit !== null || windowPeak !== null) && singleRequest > Math.max(explicit ?? 0, windowPeak ?? 0),
            headroom: validCount(tpmHeadroom) ? tpmHeadroom : null },
        capacityEvidence: Object.keys(capacity).length ? { source: capacity.source, sourceAction: capacity.sourceAction,
            sourceMethod: capacity.sourceMethod, ...(methodConflict ? { methodConflict, expectedMethod } : {}),
            checkedAt: capacity.checkedAt, validUntil: capacity.validUntil, organization: capacity.organization,
            project: capacity.project, model: capacity.model, limitGroup: capacity.limitGroup, mode: capacity.mode,
            scopeMatches, fresh, expired: capacityExpired,
            ...(billingRead ? { sourceApplicability: 'billing-only' } :
                unknownSource ? { sourceApplicability: 'unknown-action' } : {}) } : null,
        checks, ...(context !== undefined ? { context: estimateContext(context, forecast) } : {}), advisoryOnly: true,
        note: 'Plan for later model rounds and shared capacity. Scoped fit uses the supplied source and its validity window. Both comparisons are advisory. Token cost excludes separate tool charges.' };
}
