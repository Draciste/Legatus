import { exactZonedTime, parseZonedTime } from './openai-json.mjs';

const sources = new Map([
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

export function fundingReview({ workload, scope, observations, estimatedAmount, unit, modelGroup, sharingEligible }, now = Date.now()) {
    if (![...sources.values()].some(source => source.workloads.includes(workload)) || !object(scope) ||
        !Array.isArray(observations) || observations.length > 100 || !optionalAmount(estimatedAmount) ||
        (estimatedAmount != null && !['USD', 'tokens', 'credits'].includes(unit))) {
        throw Error('Supply a known workload, its scope, an optional estimate with units and up to 100 observations.');
    }
    if (unit === 'tokens' && estimatedAmount != null && !Number.isSafeInteger(estimatedAmount)) {
        throw Error('Token estimates must be whole numbers. Supply a nonnegative integer.');
    }
    const nowNs = BigInt(now) * 1000000n;
    const records = observations.map(row => {
        if (!object(row) || !sources.has(row.kind)) throw Error('Unknown funding observation kind.');
        const source = sources.get(row.kind);
        const checkedAt = exactZonedTime(row.checkedAt);
        const validUntil = exactZonedTime(row.validUntil);
        const expiresAt = row.expiresAt == null ? null : exactZonedTime(row.expiresAt);
        const signedBalance = row.unit === 'USD' && typeof row.remaining === 'number' && row.remaining < 0 &&
            row.remaining >= -Number.MAX_SAFE_INTEGER;
        if (!identifier(row.scopeId) || !identifier(row.source) || (!optionalAmount(row.remaining) && !signedBalance) ||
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
        const dailyWindowChanged = row.kind === 'daily-sharing' &&
            Math.floor(parseZonedTime(row.checkedAt) / 86400000) !== Math.floor(now / 86400000);
        const fresh = checkedAt <= nowNs && nowNs <= validUntil && !dailyWindowChanged;
        const expired = expiresAt !== null && expiresAt <= nowNs;
        const negative = ['credits_exhausted', 'insufficient_quota', 'billing_hard_limit_reached',
            'billing_not_active', 'permission_denied', 'insufficient_permissions', 'access_denied']
            .includes(row.outcome?.trim().toLowerCase());
        const unavailable = row.available === false || negative || signedBalance;
        const contradictory = (unavailable && row.remaining > 0) ||
            (row.available === true && (negative || signedBalance));
        const eligible = row.kind !== 'daily-sharing' || (sharingEligible === true && row.modelGroup === modelGroup);
        const estimateFits = !applicable || !fresh || expired || unavailable || !eligible || unit !== row.unit ||
            estimatedAmount == null || row.remaining == null ? null : estimatedAmount <= row.remaining;
        return { kind: row.kind, scopeId: row.scopeId, source: row.source, checkedAt: row.checkedAt,
            validUntil: row.validUntil, expiresAt: row.expiresAt ?? null, unit: row.unit, remaining: row.remaining ?? null,
            availability: contradictory ? 'conflicting' : unavailable ? 'blocked' : row.available === true ? 'available' : 'unknown',
            outcome: row.outcome ?? null, applicable, fresh, expired, eligible, estimateFits,
            ...(dailyWindowChanged ? { freshnessReason: 'daily-utc-window-changed' } : {}) };
    });
    return { workload, observations: records, advisoryOnly: true,
        note: 'Observations are independent. Compare the intended route with current provider evidence before dispatch.' };
}
