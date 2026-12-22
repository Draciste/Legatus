import { createHash } from 'node:crypto';
import { exactZonedTime } from './openai-json.mjs';
import { visibleText } from './openai-stream-integrity.mjs';

export const idPattern = '^[A-Za-z0-9_.-]{1,128}$';
export const findingId = new RegExp(idPattern);
const findingStatuses = ['observed', 'inferred', 'unverified'];
const nonblank = { type: 'string', pattern: '\\S' };
const findingProperties = {
    id: { type: 'string', pattern: idPattern },
    title: nonblank,
    evidence: { type: 'array', items: nonblank },
    status: { type: 'string', enum: findingStatuses },
    uncertainty: { type: 'string' },
};

const requiredFindingFields = Object.keys(findingProperties);
const findingVariant = (statuses, evidence) => ({ type: 'object', additionalProperties: false,
    required: requiredFindingFields, properties: { ...findingProperties,
        status: { type: 'string', enum: statuses }, evidence } });
export const auditSchema = {
    type: 'object', additionalProperties: false, required: ['findings'],
    properties: { findings: { type: 'array', items: { anyOf: [
        findingVariant(['observed'], { ...findingProperties.evidence, minItems: 1 }),
        findingVariant(['inferred', 'unverified'], findingProperties.evidence),
    ] } } },
};

export function validateAudit(report) {
    if (!report || Object.keys(report).length !== 1 || !Array.isArray(report.findings)) {
        throw Error('An audit report must contain a findings array.');
    }
    const ids = new Set();
    for (const finding of report.findings) {
        if (!finding || Object.keys(finding).length !== requiredFindingFields.length ||
            typeof finding.id !== 'string' || !findingId.test(finding.id) ||
            !visibleText(finding.title) ||
            !Array.isArray(finding.evidence) || finding.evidence.some(value => !visibleText(value)) ||
            !findingProperties.status.enum.includes(finding.status) || typeof finding.uncertainty !== 'string' ||
            (finding.status === 'observed' && !finding.evidence.length) || ids.has(finding.id)) {
            throw Error('Invalid or duplicate audit finding. Observed findings require evidence references.');
        }
        ids.add(finding.id);
    }
    return { findingCount: ids.size, ids: [...ids], scope: 'structure_only' };
}

function shape(value, required, optional = []) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        required.some(k => !Object.hasOwn(value, k)) ||
        Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) {
        throw Error('Expected only ' + required.join(', ') + (optional.length ? ' and optional ' + optional.join(', ') : '') + '.');
    }
}

function label(id) {
    if (typeof id !== 'string' || !findingId.test(id)) throw Error('Use a stable ASCII identifier matching ' + idPattern);
    return id;
}

function distinctText(values) {
    return Array.isArray(values) && values.every(visibleText) && new Set(values).size === values.length;
}

// The reviewer controls the source and key. Nothing in the candidate report
// selects files, executes code or supplies its own grading rule.
export function reviewAudit(key, record) {
    const binding = ['caseId', 'revision', 'attemptId'];
    shape(key, [...binding, 'sources', 'expected']);
    shape(record, [...binding, 'report', 'completed']);
    if (record.completed !== true) throw Error('Require a complete audit before checking claims.');
    for (const field of binding) {
        if (label(key[field]) !== record[field]) throw Error('Audit binding mismatch at ' + field);
    }
    validateAudit(record.report);
    if (!Array.isArray(key.sources) || !key.sources.length || !Array.isArray(key.expected)) {
        throw Error('Provide sources and an explicit list of expected findings.');
    }
    const sources = new Map(), expected = new Map();
    for (const source of key.sources) {
        shape(source, ['id', 'text']);
        if (sources.has(label(source.id)) || !visibleText(source.text)) throw Error('Empty or duplicate audit source.');
        sources.set(source.id, source.text.split(/\r\n?|\n/));
    }
    for (const item of key.expected) {
        shape(item, ['id', 'claims', 'evidence'], ['contradictions', 'evidenceSets']);
        const rejected = item.contradictions === undefined ? [] : item.contradictions;
        if (expected.has(label(item.id)) || !distinctText(item.claims) || !item.claims.length ||
            !distinctText(rejected) || !Array.isArray(item.evidence) || !item.evidence.length) {
            throw Error('Invalid audit criterion or duplicate finding ID.');
        }
        const claims = new Set(item.claims), locations = new Set();
        if (rejected.some(text => claims.has(text))) throw Error('Contradictory audit key.');
        for (const point of item.evidence) {
            shape(point, ['source', 'line', 'quote']);
            const ref = label(point.source) + '#L' + point.line;
            if (!Number.isSafeInteger(point.line) || point.line < 1 || !visibleText(point.quote) ||
                sources.get(point.source)?.[point.line - 1] !== point.quote || locations.has(ref)) {
                throw Error('Audit key has a missing, repeated or stale excerpt.');
            }
            locations.add(ref);
        }
        // Legacy keys list substitutes. A compound claim can instead require
        // every excerpt in at least one independently sufficient group.
        const sets = item.evidenceSets;
        if (sets !== undefined) {
            const used = new Set(), groups = new Set();
            if (!Array.isArray(sets) || !sets.length) throw Error('Expected nonempty evidence sets.');
            for (const refs of sets) {
                if (!distinctText(refs) || !refs.length || refs.some(ref => !locations.has(ref)))
                    throw Error('Unknown, empty or repeated reference in evidence sets.');
                const fingerprint = JSON.stringify([...refs].sort());
                if (groups.has(fingerprint)) throw Error('Duplicate evidence set.');
                groups.add(fingerprint);
                for (const ref of refs) used.add(ref);
            }
            if (used.size !== locations.size) throw Error('Each excerpt must occur in an evidence set.');
        }
        expected.set(item.id, { claims, locations, sets, rejected: new Set(rejected) });
    }
    const findings = [];
    for (const { id, title, status, evidence, uncertainty } of record.report.findings) {
        const rule = expected.get(id);
        if (!rule) {
            findings.push({ id, state: 'unexpected', claim: 'unassessed', evidence: 'unassessed' });
            continue;
        }
        expected.delete(id);
        const claim = rule.claims.has(title) ? 'matches' : rule.rejected.has(title) ? 'contradicted' : 'unrecognized';
        const cited = new Set(evidence);
        const locations = !evidence.length ? 'missing' : !evidence.every(ref => rule.locations.has(ref)) ? 'unbound'
            : rule.sets && !rule.sets.some(refs => refs.every(ref => cited.has(ref))) ? 'partial' : 'supported';
        const state = status === 'unverified' ? 'unverified' : claim === 'contradicted' ? 'contradicted' :
            claim === 'matches' && locations === 'supported' && status === 'observed' && !uncertainty.trim()
                ? 'supported' : 'review';
        findings.push({ id, state, claim, evidence: locations });
    }
    for (const id of expected.keys()) findings.push({ id, state: 'missing' });
    const counts = { supported: 0, contradicted: 0, review: 0, missing: 0, unexpected: 0, unverified: 0 };
    for (const f of findings) counts[f.state]++;
    return { caseId: key.caseId, revision: key.revision, attemptId: key.attemptId,
        state: counts.contradicted || counts.missing ? 'mismatch' :
            counts.review || counts.unexpected || counts.unverified ? 'review' : 'matches-key',
        scope: 'supplied-claims-and-excerpts', sourceAuthenticated: false, counts, findings };
}

// A trial slot is an intended pairing, not proof of an independent attempt.
// Use unique collector IDs even when outputs are byte-for-byte identical.
const count = n => Number.isSafeInteger(n) && n >= 0;
const outcomes = ['pass', 'fail', 'unverified'];

// A DAG avoids enumerating every valid order of independent operations.
// Each required event has its own ID, even on a repeated operation.
function compileOrder(order) {
    shape(order, ['events','before']);
    if (!Array.isArray(order.events) || order.events.length > 2048 || !Array.isArray(order.before) ||
        order.before.length > 8192) throw Error('Invalid event order limits.');
    const parents = new Map(), children = new Map();
    for (const event of order.events) {
        if (parents.has(label(event))) throw Error('Duplicate event.');
        parents.set(event, new Set());
        children.set(event, []);
    }
    for (const pair of order.before) {
        if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(id => parents.has(id)))
            throw Error('Require pairs of declared event IDs.');
        const [a,b] = pair;
        if (parents.get(b).has(a)) throw Error('Repeated event dependency.');
        parents.get(b).add(a);
        children.get(a).push(b);
    }
    const remaining = new Map([...parents].map(([id, deps]) => [id, deps.size]));
    const queue = order.events.filter(id => !remaining.get(id));
    for (const current of queue) for (const child of children.get(current)) {
        remaining.set(child, remaining.get(child) - 1);
        if (!remaining.get(child)) queue.push(child);
    }
    if (queue.length !== parents.size) throw Error('Cyclic event order.');
    return parents;
}

function effectVerdict(task, row) {
    if (!task.traces && !task.order) {
        if ('effects' in row || 'traceComplete' in row) throw Error('A trace requires case-level traces.');
        return 'not-graded';
    }
    if (!('effects' in row) && !('traceComplete' in row)) return 'unverified';
    if (!Array.isArray(row.effects) || row.effects.length > 4096 || typeof row.traceComplete !== 'boolean') throw Error('Expected effects and traceComplete.');
    row.effects.forEach(label);
    if (task.order) {
        const seen = new Set();
        for (const id of row.effects) {
            const required = task.order.get(id);
            if (!required || seen.has(id)) return 'fail';
            for (const parent of required) if (!seen.has(parent)) return 'fail';
            seen.add(id);
        }
        if (!row.traceComplete) return 'unverified';
        return seen.size === task.order.size ? 'pass' : 'fail';
    }
    // Only a prefix starting at the first event is admissible. A later
    // compensating write cannot erase an extra event from the history.
    const candidates = task.traces.filter(trace =>
        row.effects.length <= trace.length && row.effects.every((event, i) => event === trace[i]));
    if (!candidates.length) return 'fail';
    if (!row.traceComplete) return 'unverified';
    return candidates.some(trace => trace.length === row.effects.length) ? 'pass' : 'fail';
}

function checkValues(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length > 128)
        throw Error('Use an object with at most 128 observation fields.');
    for (const [k,v] of Object.entries(obj)) {
        label(k);
        if (!Number.isSafeInteger(v) && typeof v !== 'boolean' &&
            !(typeof v === 'string' && v.length <= 1024 && visibleText(v)))
            throw Error('Use booleans, safe integers or visible strings in observations.');
    }
}

function compareObservations(task, row) {
    if (!task.checks) {
        if ('observations' in row) throw Error('Supply case checks for these observations.');
        return;
    }
    const actual = 'observations' in row ? row.observations : {};
    checkValues(actual);
    if (Object.keys(actual).some(k => !Object.hasOwn(task.checks, k))) throw Error('Unexpected observation.');
    const wrong = [], missing = [];
    for (const [k,v] of Object.entries(task.checks)) {
        if (!Object.hasOwn(actual, k)) missing.push(k);
        else if (actual[k] !== v) wrong.push(k);
    }
    return { state: wrong.length ? 'fail' : missing.length ? 'unverified' : 'pass',
        wrongCount: wrong.length, missingCount: missing.length,
        wrong: wrong.slice(0, 8), missing: missing.slice(0, 8) };
}

// Sum exclusive billable requests. A parent total is a cross-check, never
// another charge. A collector can resolve a missing rate with a later receipt.
function chargeTotal(row, owners) {
    if (!('charges' in row)) return row.billedMicros;
    if (!Array.isArray(row.charges) || !row.charges.length) throw Error('Supply individual charges.');
    const unique = new Map();
    for (const part of row.charges) {
        shape(part, ['id', 'micros']);
        const id = label(part.id);
        if (owners.has(id) || part.micros !== null && !count(part.micros)) throw Error('Reused or invalid charge.');
        const previous = unique.get(id);
        if (previous != null && part.micros != null && previous !== part.micros) throw Error('Conflicting charge.');
        unique.set(id, previous ?? part.micros);
    }
    let total = 0, missing = false;
    for (const [id, value] of unique) {
        owners.add(id);
        if (value === null) missing = true;
        else total += value;
    }
    if (!count(total) || 'billedMicros' in row && (missing || total !== row.billedMicros))
        throw Error('Unconfirmed or inconsistent inclusive charge total.');
    return missing ? undefined : total;
}

function summarize(profile, tasks, repetitions, side) {
    const rows = tasks.flatMap(task => task[side]);
    const passes = rows.filter(r => r.state === 'pass').length;
    const fails = rows.filter(r => r.state === 'fail').length;
    const missing = rows.filter(r => r.state === 'missing').length;
    function totals(key) {
        let known = 0, sum = 0n;
        for (const row of rows) {
            if (row[key] === undefined) continue;
            known++;
            sum += BigInt(row[key]);
        }
        // Keep exact large totals, and do not quietly price an unknown attempt at zero.
        const safe = sum <= BigInt(Number.MAX_SAFE_INTEGER);
        return { known, complete: known === rows.length, sum: !known ? null : safe ? Number(sum) : sum.toString() };
    }
    const billedMicros = totals('billedMicros');
    const success = (x) => x.state === 'pass';
    return { profile, planned: rows.length, passes, fails, missing,
        differentConditions: rows.filter(r => r.state === 'different-conditions').length,
        unverified: rows.length - passes - fails - missing,
        passRateBounds: [passes / rows.length, (rows.length - fails) / rows.length],
        firstPass: tasks.filter(task => success(task[side][0])).length,
        anyPass: tasks.filter(task => task[side].some(success)).length,
        allPass: tasks.filter(task => task[side].every(success)).length,
        cases: tasks.length, repetitions, billedMicros,
        microsPerVerifiedPass: billedMicros.complete && passes && passes + fails === rows.length &&
            typeof billedMicros.sum === 'number'
            ? billedMicros.sum / passes : null,
        elapsedMs: totals('elapsedMs'), inputTokens: totals('inputTokens'), outputTokens: totals('outputTokens'),
        cachedInputTokens: totals('cachedInputTokens') };
}

export function compareTrials(plan) {
    shape(plan, ['profiles', 'cases', 'repetitions', 'runs']);
    const { profiles, cases, repetitions, runs } = plan;
    if (!Array.isArray(profiles) || profiles.length !== 2 || label(profiles[0]) === label(profiles[1]) ||
        !Array.isArray(cases) || !cases.length || !count(repetitions) || !repetitions ||
        cases.length * repetitions > 20000 || !Array.isArray(runs) || runs.length > 2 * cases.length * repetitions) {
        throw Error('Supply two different profiles and 1 to 20000 planned pairs.');
    }
    const tasks = new Map(), attempts = new Set(), receipts = new Set(), chargeIds = new Set();
    for (const task of cases) {
        shape(task, ['id', 'family', 'conditions'], ['traces', 'order', 'checks']);
        if (tasks.has(label(task.id))) throw Error('Duplicate case.');
        label(task.family);
        label(task.conditions);
        if ('checks' in task) {
            checkValues(task.checks);
            if (!Object.keys(task.checks).length) throw Error('Empty case checks.');
        }
        const order = 'order' in task ? compileOrder(task.order) : undefined;
        if ('traces' in task) {
            if (order) throw Error('Choose traces or order, not both.');
            if (!Array.isArray(task.traces) || !task.traces.length || task.traces.length > 32 ||
                !task.traces.every(t => Array.isArray(t) && t.length <= 2048)) throw Error('Supply complete allowed traces.');
            for (const trace of task.traces) trace.forEach(label);
        }
        tasks.set(task.id, { ...task, order, cells: profiles.map(() =>
            Array.from({ length: repetitions }, () => ({ state: 'missing' }))) });
    }
    const metrics = ['billedMicros', 'elapsedMs', 'inputTokens', 'outputTokens', 'cachedInputTokens'];
    for (const row of runs) {
        shape(row, ['profile', 'caseId', 'trial', 'state', 'conditions', 'attemptId', 'receiptId', 'observedAt'],
            ['effects', 'traceComplete', 'observations', 'charges', ...metrics]);
        const task = tasks.get(row.caseId), side = profiles.indexOf(row.profile);
        if (!task || side < 0 || !count(row.trial) || row.trial < 1 || row.trial > repetitions ||
            !outcomes.includes(row.state) || exactZonedTime(row.observedAt) === null) throw Error('Invalid trial observation.');
        const group = task.cells[side], slot = row.trial - 1;
        if (group[slot].state !== 'missing' || attempts.has(label(row.attemptId)) || receipts.has(label(row.receiptId))) {
            throw Error('Duplicate trial slot, attempt or receipt.');
        }
        attempts.add(row.attemptId);
        receipts.add(row.receiptId);
        if (metrics.some(k => k in row && !count(row[k])) ||
            'cachedInputTokens' in row && !(row.cachedInputTokens <= row.inputTokens)) throw Error('Invalid trial metric.');
        const effects = effectVerdict(task, row), checks = compareObservations(task, row);
        const comparable = label(row.conditions) === task.conditions;
        const verdicts = [effects, checks?.state, row.state];
        const state = !comparable ? 'different-conditions' : verdicts.includes('fail') ? 'fail' :
            verdicts.includes('unverified') ? 'unverified' : 'pass';
        const { observations, charges, ...saved } = row;
        const billedMicros = chargeTotal(row, chargeIds);
        group[slot] = { ...saved, effects, ...(checks && { checks }),
            ...(billedMicros !== undefined && { billedMicros }), state, reported: row.state };
    }
    const transitions = { both: 0, gained: 0, lost: 0, neither: 0, unresolved: 0 };
    const pairs = [], groups = new Map();
    let low = 0, high = 0;
    for (const task of tasks.values()) {
        if (!groups.has(task.family)) groups.set(task.family, { family: task.family, planned: 0,
            gained: 0, lost: 0, unresolved: 0, netPassBounds: [0,0] });
        const group = groups.get(task.family);
        for (let i = 0; i < repetitions; i++) {
            const sides = task.cells.map(group => group[i]);
            const [a, b] = sides.map(r => r.state);
            const change = ![a, b].every(v => v === 'pass' || v === 'fail') ? 'unresolved'
                : a === b ? (a === 'pass' ? 'both' : 'neither') : a === 'pass' ? 'lost' : 'gained';
            transitions[change]++;
            group.planned++;
            if (['gained','lost','unresolved'].includes(change)) group[change]++;
            const min = Number(b === 'pass') - Number(a !== 'fail');
            const max = Number(b !== 'fail') - Number(a === 'pass');
            group.netPassBounds[0] += min;
            group.netPassBounds[1] += max;
            low += min;
            high += max;
            pairs.push({ caseId: task.id, family: task.family, trial: i + 1, change, sides });
        }
    }
    return { scope: 'declared-paired-trials', provenanceAuthenticated: false,
        comparable: !transitions.unresolved, transitions, netPassBounds: [low, high],
        families: [...groups.values()].map(g => ({ ...g, excludingFamilyNetPassBounds:
            groups.size === 1 ? null : [low - g.netPassBounds[0], high - g.netPassBounds[1]] })),
        profiles: profiles.map((profile, i) => summarize(profile, [...tasks.values()].map(task => task.cells), repetitions, i)),
        pairs };
}

// Cross-check two graders against an independently supplied reference.
// Weights are determined by the population of each stratum, not the number
// of volunteer reviews. All strata with observations must be represented.
export function reviewJudges(input) {
    shape(input, ['rows'], ['seed', 'perGroup', 'errorCosts']);
    const { rows, seed = 'review', perGroup = 5, errorCosts } = input;
    label(seed);
    if (!Array.isArray(rows) || !rows.length || rows.length > 50000 || !count(perGroup) || perGroup > 100)
        throw Error('Supply 1 to 50000 paired judgments and at most 100 suggestions per group.');
    if (errorCosts !== undefined) {
        shape(errorCosts, ['falsePass','falseFail','abstain']);
        if (Object.values(errorCosts).some(n => !count(n) || !count(n * rows.length)))
            throw Error('Use nonnegative integer error costs with a safe population total.');
    }
    const seen = new Set(), groups = new Map(), sides = ['left', 'right'];
    for (const row of rows) {
        shape(row, ['id', ...sides], ['reference']);
        if (seen.has(label(row.id)) || !sides.every(k => outcomes.includes(row[k])) ||
            'reference' in row && !outcomes.includes(row.reference)) throw Error('Duplicate or invalid judgment.');
        seen.add(row.id);
        const key = row.left + '/' + row.right;
        if (!groups.has(key)) groups.set(key, { left: row.left, right: row.right, population: 0,
            pass: 0, fail: 0, unverified: 0, unreviewed: [] });
        const group = groups.get(key);
        group.population++;
        if ('reference' in row) group[row.reference]++;
        else group.unreviewed.push({ id: row.id, rank: createHash('sha256').update(seed + '\0' + row.id).digest('hex') });
    }
    const strata = [...groups.values()].map(({ unreviewed, ...group }) => ({
        ...group, unreviewed: unreviewed.length,
        suggested: unreviewed.sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)
            .slice(0, perGroup).map(x => x.id)
    }));
    const covered = strata.every(g => g.pass + g.fail > 0);
    function summary(field) {
        let falsePass = 0, falseFail = 0, abstained = 0, unverified = 0;
        let weightedPass = 0, weightedFail = 0, unknownPass = 0, unknownFail = 0;
        for (const g of strata) {
            const n = g.pass + g.fail;
            unverified += g.population - n;
            if (g[field] === 'unverified') abstained += g.population;
            if (g[field] === 'pass') {
                unknownPass += g.population - n;
                falsePass += g.fail;
                if (n) weightedPass += g.fail * g.population / n;
            }
            if (g[field] === 'fail') {
                unknownFail += g.population - n;
                falseFail += g.pass;
                if (n) weightedFail += g.pass * g.population / n;
            }
        }
        const minimum = errorCosts && (falsePass * errorCosts.falsePass +
            falseFail * errorCosts.falseFail + abstained * errorCosts.abstain);
        return { falsePass, falseFail, abstained, missingOrUnverifiedReference: unverified,
            falsePassBounds: [falsePass, falsePass + unknownPass],
            falseFailBounds: [falseFail, falseFail + unknownFail],
            ...(errorCosts && { lossBounds: [minimum, minimum + unknownPass * errorCosts.falsePass +
                unknownFail * errorCosts.falseFail] }),
            estimatedFalsePassShare: covered ? weightedPass / rows.length : null,
            estimatedFalseFailShare: covered ? weightedFail / rows.length : null };
    }
    const agreed = row => row.left === row.right && row.left !== 'unverified';
    return { population: rows.length, binaryAgreements: rows.filter(agreed).length,
        ...(errorCosts && { errorCosts }),
        reviewedBinaryAgreements: rows.filter(r => agreed(r) && ['pass','fail'].includes(r.reference)).length,
        missingReferences: rows.filter(r => !('reference' in r)).length,
        unresolvedReferences: rows.filter(r => r.reference === 'unverified').length,
        referenceDisputesOnAgreements: rows.filter(r => agreed(r) && ['pass','fail'].includes(r.reference) &&
            r.reference !== r.left).length, allStrataSampled: covered, strata,
        left: summary('left'), right: summary('right'),
        scope: 'population shares conditional on representative reference reviews within every stratum' };
}
