import {sourceEvidence} from './public-contract.mjs';
import { assessDailyRequest,termIssues,previewBenefits,readBalanceSchema } from './openai-funding-contract.mjs';
import { billingFailure } from './openai-daybreak.mjs';
import { exactZonedTime, parseZonedTime } from './openai-json.mjs';
import { isDeepStrictEqual } from 'node:util';

const sources = new Map([
    ['platform-balance', { scope: 'organization', unit: 'USD', workloads: ['platform'] }],
    ['platform-grant', { scope: 'organization', unit: 'USD', workloads: ['platform'] }],
    ['daily-sharing', { scope: 'project', unit: 'tokens', workloads: ['platform'] }],
    ['defense-factory', { scope: 'workspace', unit: 'USD', workloads: ['defense-factory'] }],
    ['workspace-credits', { scope: 'workspace', unit: 'credits', workloads: ['workspace-agents', 'codex'] }],
    ['bedrock-credit', { scope: 'awsAccount', unit: 'USD', workloads: ['bedrock'] }],
]);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const optionalAmount = value => value == null || typeof value === 'number' && Number.isFinite(value) &&
    value >= 0 && value <= Number.MAX_SAFE_INTEGER;


// Accept only a labelled field supplied by the signed-in host. Never scrape
// an arbitrary page, attach to browser state or return the raw panel.
function panelObservation(panel,scope,now) {
    if (!object(panel) || panel.loaded !== true) return { reason:'panel-unavailable' };
    if (!identifier(scope.organization) || panel.organization !== scope.organization ||
        panel.organizationAfter !== scope.organization) return { reason:'organization-unconfirmed' };
    if (panel.fields !== undefined) {
        if (!Array.isArray(panel.fields) || panel.fields.length > 64 || panel.label != null || panel.value != null)
            return { reason:'ambiguous-panel' };
        const matches = panel.fields.filter(f => object(f) && typeof f.label === 'string' &&
            /^(remaining credit|zbývající kredit)$/iu.test(f.label.trim().normalize('NFC')));
        if (matches.length !== 1) return { reason:matches.length ? 'ambiguous-panel' : 'missing-field' };
        const {label,value,currency} = matches[0];
        panel = {...panel,label,value,currency};
    }
    if (typeof panel.label !== 'string' || typeof panel.value !== 'string' || panel.value.length > 64 ||
        panel.label.length > 64) return { reason:'missing-field' };
    const label = panel.label.trim().toLowerCase().normalize('NFC');
    const cs = label === 'zbývající kredit';
    if (!cs && label !== 'remaining credit') return { reason:'unexpected-field' };
    const text = panel.value.trim().replace(/[\u00A0\u202F]/g,' ').replace('−','-');
    const match = cs ? /^(-?)(\d{1,3}(?: \d{3})+|\d+)(?:,(\d{1,2}))? (?:US\$|USD)$/.exec(text)
        : /^(-?)(?:US\$|\$|USD )(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text);
    if (!match || panel.currency !== 'USD') return { reason:'ambiguous-currency-or-amount' };
    const cents = Number(match[1]+match[2].replace(/[, ]/g,'')+(match[3]??'').padEnd(2,'0'));
    if (!Number.isSafeInteger(cents) || Math.abs(cents)>1e14) return {reason:'amount-out-of-range'};
    const timestamp = exactZonedTime(panel.checkedAt);
    const clock = BigInt(now)*1000000n;
    if (timestamp === null || timestamp > clock || clock-timestamp >= 300000000000n)
        return {reason:'missing-or-stale-time'};
    if (panel.dataAsOf !== undefined) {
        const asOf = exactZonedTime(panel.dataAsOf);
        if (asOf === null || asOf > timestamp || clock-asOf >= 300000000000n) return {reason:'stale-data'};
    }
    const end = parseZonedTime(panel.dataAsOf ?? panel.checkedAt)+300000;
    return { row:{kind:'platform-balance', source:'developers-panel', scopeId:panel.organization,
        checkedAt:panel.checkedAt, ...(panel.dataAsOf ? {dataAsOf:panel.dataAsOf} : {}), validUntil:new Date(end).toISOString(), unit:'USD', remaining:cents/100,
        evidence:'observed', available:cents>0} };
}

// Discovery has no authority to execute a new tool. Match declared semantics
// and scope as well as the capability name, then require a separate live check.
export function balanceCapabilities(inventory = []) {
    if (!Array.isArray(inventory) || inventory.length>1000) throw Error('Supply up to 1000 capability descriptors.');
    const candidates = [], declarations = new Map();
    // Resolve duplicates before filtering. A revoked or malformed declaration
    // must not disappear behind a valid one for the very same reader.
    for (const entry of inventory) {
        if (!object(entry) || !identifier(entry.name) || !identifier(entry.version) || !identifier(entry.surface)) continue;
        const key = JSON.stringify([entry.surface,entry.name,entry.version]);
        if (!declarations.has(key)) declarations.set(key,entry);
        else if (!isDeepStrictEqual(declarations.get(key),entry)) declarations.set(key,null);
    }
    // Accept a reduced host tools/list schema or a normalized read contract.
    // Unknown shapes are discovery misses, never evidence of a balance.
    for (let entry of declarations.values()) {
        if (!object(entry) || (entry.readOnly !== undefined && entry.readOnly !== true) ||
            (entry.meaning !== undefined && entry.meaning !== 'remaining-api-credit') ||
            (entry.scope !== undefined && entry.scope !== 'organization') ||
            (entry.annotations !== undefined && (!object(entry.annotations) ||
                entry.annotations.readOnlyHint === false || entry.annotations.destructiveHint === true))) continue;
        let fieldGuarantee = 'declared-only';
        if (object(entry) && ['mcp','plugin'].includes(entry.surface) && entry.outputSchema !== undefined) {
            const checked=readBalanceSchema(entry.outputSchema,entry.outputSchema);
            if(!checked)continue;
            entry={...entry,outputSchema:checked};
            const props = checked.properties;
            if (entry.annotations?.readOnlyHint !== true || entry.annotations.destructiveHint === true ||
                entry.outputSchema?.type !== 'object' || !object(props) ||
                !/^(?:get|read|retrieve)_organization_api_credit_balance$/.test(entry.name) ||
                props.asOf?.format !== 'date-time' || props.asOf.type !== 'string' ||
                props.remaining?.type !== 'number' || props.currency?.type !== 'string' ||
                props.organization?.type !== 'string') continue;
            if (entry.outputSchema.required !== undefined && (!Array.isArray(entry.outputSchema.required) ||
                entry.outputSchema.required.some(k => typeof k !== 'string'))) continue;
            if (['asOf','remaining','currency','organization'].every(k => entry.outputSchema.required?.includes(k)))
                fieldGuarantee = 'schema-required';
            entry = {...entry, fields:Object.keys(props),scope:'organization',meaning:'remaining-api-credit',readOnly:true};
        }
        if (!object(entry) || !identifier(entry.name) || !identifier(entry.version) ||
            !['cli','api','sdk','plugin','mcp'].includes(entry.surface) ||
            entry.readOnly !== true || (entry.method !== undefined && entry.method !== 'GET')) continue;
        const fields = entry.fields;
        if (entry.meaning !== 'remaining-api-credit' || entry.scope !== 'organization' ||
            !Array.isArray(fields) || !['remaining','organization','currency','asOf'].every(f => fields.includes(f))) continue;
        candidates.push({name:entry.name,version:entry.version,surface:entry.surface,state:'requires-read-and-comparison',fieldGuarantee});
    }
    return {candidates, fallback:'signed-in-developers-panel-or-billing', automaticInvocation:false};
}

export function fundingReview(input, now = Date.now()) {
    const {workload,scope,observations=[],panel,capabilities,comparison,freeOnly=false}=input;
    let {estimatedAmount,unit,modelGroup,sharingEligible}=input;
    if(typeof freeOnly!=='boolean'||input.free_only!==undefined)throw Error('Use freeOnly with a boolean value.');
    const check=workload==='platform'?assessDailyRequest(input,now):null;
    // Historical caller declarations describe arithmetic at that time. A host
    // decision also considers its own current public evidence.
    const termWarnings=!check && input[sourceEvidence] && workload==='platform'&&sharingEligible===true?termIssues(input,now):[];
    if(termWarnings.length)sharingEligible=false;
    const benefits=workload==='platform'?previewBenefits(input.preview??(panel?.offer||panel?.benefit?panel:undefined),scope,now):null;
    if(check){
        if(check.estimatedTokens!=null){estimatedAmount??=check.estimatedTokens;unit??='tokens';}
        modelGroup??=check.group;
        sharingEligible=check.qualified;
    }
    if (![...sources.values()].some(source => source.workloads.includes(workload)) || !object(scope) ||
        !Array.isArray(observations) || observations.length > 100 || !optionalAmount(estimatedAmount) ||
        (estimatedAmount != null && !['USD', 'tokens', 'credits'].includes(unit))) {
        throw Error('Supply a known workload, its scope, an optional estimate with units and up to 100 observations.');
    }
    if (unit === 'tokens' && estimatedAmount != null && !Number.isSafeInteger(estimatedAmount)) {
        throw Error('Token estimates must be whole numbers. Supply a nonnegative integer.');
    }
    const nowNs = BigInt(now) * 1000000n;
    const dashboard = panel !== undefined && workload === 'platform' ? panelObservation(panel,scope,now) : null;
    const records = (dashboard?.row ? [...observations,dashboard.row] : observations).map(row => {
        if (!object(row) || !sources.has(row.kind)) throw Error('Unknown funding observation kind.');
        const source = sources.get(row.kind);
        const checkedAt = exactZonedTime(row.checkedAt);
        const validUntil = exactZonedTime(row.validUntil);
        const expiresAt = row.expiresAt == null ? null : exactZonedTime(row.expiresAt);
        const signedBalance = row.unit === 'USD' && typeof row.remaining === 'number' && row.remaining < 0 &&
            row.remaining >= -Number.MAX_SAFE_INTEGER;
        if ((row.evidence !== undefined && !['observed','estimated','unknown'].includes(row.evidence)) ||
            (row.grantId !== undefined && !identifier(row.grantId)) || !identifier(row.scopeId) || !identifier(row.source) || (!optionalAmount(row.remaining) && !signedBalance) ||
            row.unit !== source.unit || checkedAt === null || validUntil === null || validUntil < checkedAt ||
            (row.expiresAt != null && expiresAt === null) ||
            (row.available != null && typeof row.available !== 'boolean') ||
            (row.outcome != null && !identifier(row.outcome)) ||
            (row.kind === 'daily-sharing' && (!identifier(row.modelGroup) ||
                (row.remaining != null && !Number.isSafeInteger(row.remaining))))) {
            throw Error('Invalid funding observation identity, time, unit, amount or availability.');
        }
        const scopeMatches = identifier(scope[source.scope]) && scope[source.scope] === row.scopeId;
        const applicable = source.workloads.includes(workload) && scopeMatches;
        const asOf = row.dataAsOf === undefined ? checkedAt : exactZonedTime(row.dataAsOf);
        const invalidAsOf = asOf === null || asOf > checkedAt;
        const dailyWindowChanged = row.kind === 'daily-sharing' &&
            Math.floor(parseZonedTime(invalidAsOf ? row.checkedAt : row.dataAsOf ?? row.checkedAt) / 86400000) !== Math.floor(now / 86400000);
        const fresh = !invalidAsOf && checkedAt <= nowNs && nowNs <= validUntil && !dailyWindowChanged;
        const expired = expiresAt !== null && expiresAt <= nowNs;
        const failure = billingFailure(row.outcome?.toLowerCase());
        if (failure?.reason === 'credit-balance' && failure.scope !== source.scope)
            throw Error('Credit failure belongs to a different account scope.');
        const negative = Boolean(failure) || ['credits_exhausted', 'insufficient_quota', 'billing_hard_limit_reached',
            'billing_not_active', 'permission_denied', 'insufficient_permissions', 'access_denied']
            .includes(row.outcome?.trim().toLowerCase());
        const unavailable = row.remaining === 0 || row.available === false || negative || signedBalance;
        const contradictory = (unavailable && row.remaining > 0) ||
            (row.available === true && (negative || signedBalance));
        const eligible = row.kind !== 'daily-sharing' || (sharingEligible === true && row.modelGroup === modelGroup);
        const balanceState = !applicable || !fresh || expired || row.remaining == null || row.evidence === 'unknown' ? 'unknown' :
            row.evidence === 'estimated' || /^(?:estimated?|projection|forecast)$/i.test(row.source) ? 'estimated' :
            row.evidence === 'observed' ? 'observed' : 'reported';
        // Legacy records retain an arithmetic comparison, never a verified observation.
        const estimateFits = ['estimated','unknown'].includes(balanceState) || !applicable || !fresh || expired || unavailable || !eligible || unit !== row.unit ||
            estimatedAmount == null || row.remaining == null ? null : estimatedAmount <= row.remaining;
        return { kind: row.kind, balanceState, balanceEvidence:row.evidence ?? 'reported', ...(row.grantId && row.kind === 'platform-grant' ? {grantId:row.grantId} : {}),
            ...(row.grantId && row.kind !== 'platform-grant' ? {ignoredGrantId:true} : {}),
            ...(!invalidAsOf && row.dataAsOf ? {dataAsOf:row.dataAsOf} : {}),
            ...(row.kind === 'daily-sharing' ? {modelGroup:row.modelGroup} : {}),
            ...(failure ? {billingFailure:failure} : {}), scopeId: row.scopeId, source: row.source, checkedAt: row.checkedAt,
            validUntil: row.validUntil, expiresAt: row.expiresAt ?? null, unit: row.unit, remaining: row.remaining ?? null,
            availability: !applicable || !eligible || expired || !fresh ? 'unknown' : contradictory ? 'conflicting' : unavailable ? 'blocked' : balanceState === 'estimated' || row.evidence === 'unknown' ? 'unknown' : row.available === true ? 'available' : 'unknown',
            outcome: row.outcome ?? null, applicable, fresh, expired, eligible, estimateFits, unavailable,
            ...(invalidAsOf ? {freshnessReason:'invalid-data-as-of'} : dailyWindowChanged ? { freshnessReason: 'daily-utc-window-changed' } : {}) };
    });
    const warnings = new Set();
    const active = records.filter(r => r.fresh && r.applicable && r.eligible && !r.expired);
    const moment = r => exactZonedTime(r.dataAsOf ?? r.checkedAt);
    // A freshness deadline limits use of an amount. It cannot undo later
    // knowledge about the same balance. Order observations by effective time.
    const history=records.filter(r=>r.applicable && r.eligible && !r.freshnessReason &&
        exactZonedTime(r.checkedAt)<=nowNs && !['estimated','unknown'].includes(r.balanceEvidence) &&
        !/^(?:estimated?|projection|forecast)$/i.test(r.source));
    const expiredGrants=history.filter(r=>r.kind==='platform-grant' && r.grantId && r.expired);
    const pastBalances=history.filter(r=>!r.fresh && (r.kind==='platform-balance' ||
        r.kind==='platform-grant' && r.grantId) && r.balanceEvidence==='observed' &&
        (r.remaining!=null || r.unavailable));
    const blocks = new Set(active.filter(r => ['blocked','conflicting'].includes(r.availability)));
    const same = (p,r) => p.kind === r.kind && p.scopeId === r.scopeId && p.modelGroup === r.modelGroup &&
        (p === r || r.kind !== 'platform-grant' || p.grantId === r.grantId || (!p.grantId && blocks.has(p)));
    // Compare immutable evidence. Mark history separately from a decision about the present.
    for (const r of active) {
        if (r.ignoredGrantId) warnings.add('irrelevant-grant-id');
        const peers = active.filter(p => same(p,r));
        const strong = p => blocks.has(p) || p.balanceState === 'observed';
        const applicable = p => strong(p) || (!strong(r) && p.balanceState !== 'unknown');
        const newer = peers.some(p => applicable(p) && moment(p) > moment(r));
        const conflict = peers.some(p => p !== r && p.balanceState === r.balanceState &&
            ['observed','estimated','reported'].includes(r.balanceState) &&
            p.remaining !== r.remaining && moment(p) === moment(r));
        const blocked = peers.some(p => blocks.has(p) && moment(p) >= moment(r));
        const lapsed = expiredGrants.some(p => same(p,r) && moment(p)>=moment(r));
        if (lapsed) warnings.add('superseded-by-expired-grant');
        const obsolete=pastBalances.some(p=>same(p,r) && (moment(p)>moment(r) ||
            moment(p)===moment(r) && (p.remaining!==r.remaining || p.unavailable)));
        if (obsolete) warnings.add('newer-balance-needs-refresh');
        if (lapsed || obsolete || newer || (!strong(r) && peers.some(strong))) {
            r.superseded = true;
            r.estimateFits = null;
        }
        if (conflict || blocked && r.remaining > 0) {
            r.availability = 'conflicting';
            r.estimateFits = null;
            if (!newer) warnings.add('recheck-conflicting-credit-evidence');
        }
    }
    const currentRows = active.filter(r => !r.superseded);
    const blockedTotal = currentRows.some(p => p.kind === 'platform-balance' &&
        ['blocked','conflicting'].includes(p.availability));
    for (const r of currentRows) {
        if (r.kind === 'daily-sharing' && r.estimateFits === true && currentRows.some(p =>
            p.kind.startsWith('platform-') && (blocks.has(p) || p.availability === 'conflicting')))
            warnings.add('daily-fit-with-billing-block');
        if (blockedTotal && r.kind === 'platform-grant' && r.estimateFits === true) {
            warnings.add('grant-fit-with-billing-block');
            r.estimateFits = null;
        }
    }
    // At equal observation times, a missing availability flag cannot cancel
    // an explicit one. A blocked or conflicting peer already vetoes a fit.
    const rank = {conflicting:3,blocked:2,available:1,unknown:0};
    const totals = currentRows.filter(r => r.kind === 'platform-balance').sort((a,b) =>
        Number(moment(b)-moment(a)) || rank[b.availability]-rank[a.availability] || Number(exactZonedTime(b.checkedAt)-exactZonedTime(a.checkedAt)) ||
        (a.source < b.source ? -1 : a.source > b.source ? 1 : Number(Boolean(b.dataAsOf))-Number(Boolean(a.dataAsOf))));
    const latest = totals.find(r => r.balanceState === 'observed') ?? totals.find(r => r.balanceState === 'estimated');
    let current = latest && latest.availability !== 'conflicting' ? latest : undefined;
    for (const row of records) {
        delete row.balanceEvidence;
        delete row.unavailable;
        row.eligibleEstimateFits = row.balanceState==='observed' && row.availability==='available' &&
            !row.superseded && (row.kind!=='platform-grant'||row.grantId) ? row.estimateFits : null;
        if(row.kind==='daily-sharing' && currentRows.some(p=>p.kind.startsWith('platform-') &&
            (blocks.has(p)||p.availability==='conflicting'))) {
            row.eligibleEstimateFits=null;
            row.eligibilityIssue='billing-block-or-conflict';
        }
        if (row.superseded) row.availability='unknown';
        if (current && row.kind==='platform-grant' && currentRows.includes(row) && row.unit===current.unit &&
            current.remaining != null && row.remaining>current.remaining && moment(current)>=moment(row)) {
            warnings.add('grant-exceeds-organization-balance');
            row.eligibleEstimateFits=null;
        }
        if (row.balanceState==='reported' && current && row.kind==='platform-balance' && row.remaining!==current.remaining)
            warnings.add('legacy-balance-disagrees');
    }
    const daily=currentRows.filter(r=>r.kind==='daily-sharing' && r.modelGroup===modelGroup && r.applicable);
    const missing=[...(check?.issues??[]),...termWarnings];
    if(check && daily.some(r=>r.remaining>check.ceiling)) missing.push('allowance-above-group-ceiling');
    if(check && input.expectedFinish!=null){
        const edge=exactZonedTime(input.expectedFinish);
        // A panel reading expires exactly five minutes after the observed data.
        if(edge!=null && [current,...daily].some(r=>r && (
            edge>exactZonedTime(r.validUntil) ||
            r.source==='developers-panel' && edge===exactZonedTime(r.validUntil) ||
            r.expiresAt!=null && edge>=exactZonedTime(r.expiresAt)
        ))) missing.push('observation-expires-before-finish');
    }
    if(sharingEligible!==true) missing.push('project-and-model-eligibility');
    if(unit!=='tokens'||estimatedAmount==null) missing.push('request-token-estimate');
    if(!current || current.balanceState!=='observed' || current.availability!=='available' || !(current.remaining>0))
        missing.push('observed-positive-organization-balance');
    if(!daily.length || daily.some(r=>r.eligibleEstimateFits==null)) missing.push('current-daily-allowance');
    const dailyCoverage={state:missing.length?'unknown':daily.every(r=>r.eligibleEstimateFits)?'estimated-fit':'exceeds-allowance',
        missing,reset:'00:00 UTC',guaranteed:false,
        basis:check?'prepared-request':'caller-declaration',
        ...(check?{qualification:check,observedTokens:daily.length===1?daily[0].remaining:null}:{}),
        risk:'whole-request-may-be-billed',serverReservation:false};
    const comparisonTime=exactZonedTime(comparison?.asOf);
    const panelTime=exactZonedTime(dashboard?.row?.dataAsOf??dashboard?.row?.checkedAt);
    const readers=workload==='platform'?balanceCapabilities(capabilities):null;
    const checked=workload==='platform'&&comparison&&comparisonTime!=null&&panelTime!=null &&
        comparison.organization===scope.organization && comparison.currency==='USD' &&
        comparisonTime<=nowNs && nowNs-comparisonTime<300000000000n &&
        (panelTime>comparisonTime?panelTime-comparisonTime:comparisonTime-panelTime)<=60000000000n &&
        comparison.authorized===true && Number.isFinite(comparison.remaining) && Math.abs(comparison.remaining)<=Number.MAX_SAFE_INTEGER &&
        readers.candidates.some(c=>c.name===comparison.name && c.version===comparison.version &&
            c.surface===comparison.surface);
    const comparisonState=!checked?'unverified':comparison.remaining===dashboard.row.remaining?'matched':'conflict';
    if(comparisonState==='conflict'){
        warnings.add('balance-reader-conflict');
        dailyCoverage.state='unknown';
        missing.push('resolve-balance-conflict');
        current=undefined;
        for(const row of currentRows){
            row.eligibleEstimateFits=null;
            row.eligibilityIssue='balance-reader-conflict';
            if(row.kind!=='daily-sharing'&&row.availability==='available')row.availability='conflicting';
        }
    }
    if(missing.length && check)for(const row of daily)row.eligibleEstimateFits=null;
    return { workload, observations: records, advisoryOnly: true, warnings:[...warnings].sort(),
        ...(benefits?{promotion:benefits}:{}),
        ...(freeOnly?{freeOnly:{state:dailyCoverage.state==='estimated-fit'?'review-required':'blocked',
            dispatchAuthorized:false,reason:dailyCoverage.state==='estimated-fit'?'no-reservation':'coverage-not-established'}}:{}),
        ...(workload === 'platform' ? { dailyCoverage, organizationBalance: {
            state:current?.balanceState ?? 'unknown', remaining:current?.remaining ?? null, unit:'USD',
            checkedAt:current?.checkedAt ?? null, source:current?.source ?? null,
            freePortion:null,
            ...(current?.dataAsOf ? {dataAsOf:current.dataAsOf} : {}), ...(dashboard?.reason ? {panelIssue:dashboard.reason} : {}) },
            ...(comparison?{comparison:{state:comparisonState,automaticPromotion:false}}:{}),
            capabilities:readers } : {}),
        note: 'Arithmetic estimates do not authorize dispatch. Confirm current account access and eligible grants separately.' };
}

// A high-resolution host clock can lead Date.now() by a Windows timer tick.
// Wait once for that tick, without treating any future evidence as current.
export async function reviewAtHostTime(input) {
    const checked = parseZonedTime(input?.panel?.checkedAt);
    const delta = checked - Date.now();
    if (delta >= 0 && delta <= 25) await new Promise(resolve => setTimeout(resolve, delta+20));
    if(input?.workload==='platform'&&(input.capabilities===undefined||input.comparison)){
        // Re-read local contracts so a removed grant or descriptor is never revived by an old cache.
        try{
            const {context}=await import('./update/core.mjs');
            const {localCapabilities}=await import('./openai-watch.mjs');
            const local=await localCapabilities((await context()).stateDir);
            const explicit=input.capabilities===undefined?null:balanceCapabilities(input.capabilities).candidates;
            input={...input,capabilities:explicit?local.filter(t=>explicit.some(e=>
                e.name===t.name&&e.version===t.version&&e.surface===t.surface)):local};
        }catch{input={...input,capabilities:[]};}
    }
    if(input?.workload==='platform'){
        const {withLifecycle,fundingEvidence}=await import('./openai-watch.mjs');
        const model=input.request?.model??input.model;
        const prepared=await withLifecycle({model});
        input={...input,...fundingEvidence(prepared,model)};
    }
    return fundingReview(input);
}
