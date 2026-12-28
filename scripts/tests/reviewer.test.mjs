import assert from 'node:assert/strict';
import test from 'node:test';
import { compareTrials, discover, reviewJudges } from '../openai-workbench.mjs';
import { transcriptMatches } from '../openai-agents.mjs';
import { verifyImageStructure } from '../openai-image-structure.mjs';

test('review suggestions cover agreements, dissent and abstentions without regrading labels', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
        id: 'label-' + i, left: i < 20 ? 'fail' : i < 40 ? 'pass' : 'unverified', right: 'pass'
    }));
    const check = () => reviewJudges({ rows, seed: 'before', perGroup: 3 });
    const suggestions = () => check().strata.flatMap(group => group.suggested).sort();
    const first = suggestions();
    assert.equal(first.length, 9);
    assert.equal(check().binaryAgreements, 20);
    assert.equal(check().left.abstained, 20);
    rows.reverse();
    assert.deepEqual(suggestions(), first);
    for (const row of rows) if (first.includes(row.id)) row.reference = row.left;
    assert.equal(check().allStrataSampled, false);
    assert.equal(check().right.estimatedFalsePassShare, null);
    assert.equal(check().left.missingOrUnverifiedReference, 54);
    assert.ok(suggestions().every(id => !first.includes(id)));
    assert.throws(() => reviewJudges({ rows: [...rows, rows[0]] }), /Duplicate/);
    for (const reference of ['true', true, null, '']) assert.throws(() =>
        reviewJudges({ rows: [{ ...rows[0], reference }] }), /invalid/);
});

test('grader calibration detects shared errors and weights each stratum by its full population', () => {
    const rows = [];
    function add(left, right, reference, n) {
        for (let i = 0; i < n; i++) rows.push({ id: String(rows.length), left, right,
            ...(reference ? { reference } : {}) });
    }
    add('pass', 'pass', 'fail', 1);
    add('pass', 'pass', 'pass', 1);
    add('pass', 'pass', null, 78);
    add('fail', 'fail', 'pass', 2);
    add('fail', 'fail', 'fail', 8);
    add('pass', 'fail', 'fail', 10);
    const result = reviewJudges({ rows });
    assert.equal(result.allStrataSampled, true);
    assert.equal(result.binaryAgreements, 90);
    assert.equal(result.referenceDisputesOnAgreements, 3);
    assert.equal(result.left.falsePass, 11);
    assert.equal(result.right.falsePass, 1);
    assert.equal(result.left.estimatedFalsePassShare, 0.5);
    assert.equal(result.right.estimatedFalsePassShare, 0.4);
    assert.equal(result.left.estimatedFalseFailShare, 0.02);
});

test('permitted alternative paths preserve order and cannot erase an extra write by rollback', () => {
    const task = { id: 'refund', family: 'handoff', conditions: 'c1',
        traces: [['approve', 'write', 'read'], ['review', 'approve', 'write', 'read']] };
    const plan = { cases: [task], profiles: ['left', 'right'], repetitions: 1, runs: [] };
    const classify = (effects, traceComplete = true) => {
        plan.runs = [{ profile: 'left', caseId: task.id, trial: 1, state: 'pass', conditions: 'c1',
            attemptId: 'attempt', receiptId: 'receipt', observedAt: '2026-03-29T01:59:59.999999999+01:00',
            effects, traceComplete }];
        return compareTrials(plan).pairs[0].sides[0].state;
    };
    for (const trace of task.traces) {
        assert.equal(classify(trace), 'pass');
        for (let stop = 0; stop <= trace.length; stop++) assert.equal(classify(trace.slice(0, stop), false), 'unverified');
        assert.equal(classify([...trace, 'write', 'undo']), 'fail');
    }
    assert.equal(classify(['write', 'approve', 'read']), 'fail');
    assert.equal(classify(['approve', 'other-account'], false), 'fail');
    task.traces = [[]];
    assert.equal(classify([]), 'pass');
    assert.equal(classify(['write', 'undo']), 'fail');
});

test('model discovery routes localized offline checks without starting jobs or disclosing a write path', () => {
    for (const [action, ...queries] of [
        ['audit.review', 'review audit evidence', 'zkontroluj důkazy auditu'],
        ['batch.check', 'check saved batch answers', 'ověř výsledky dávky'],
        ['trials.compare', 'compare paired trials', 'porovnej párové pokusy'],
        ['judges.review', 'judge agreement', 'porovnej hodnotitele']
    ]) for (const query of queries) {
        const match = discover(query.normalize('NFD'), 1, { readOnly: true }).matches[0];
        assert.equal(match?.action, action, query);
        assert.equal(match.interface, 'openai-workbench.mjs');
        assert.equal(match.startsJob, false);
        assert.equal(match.mutatesRemoteState, false);
        assert.equal(match.usesNetwork, false);
        assert.equal(match.credential, 'none');
    }
    assert.deepEqual(discover('do not check batch answers', 1, { readOnly: true }).matches, []);
});

test('valid media structure or cosmetic transcript alignment cannot attest to content identity', () => {
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
    const changed = Buffer.from(gif);
    changed[16] = 0; // alter a palette entry without changing the container
    assert.notDeepEqual(gif, changed);
    for (const bytes of [gif, changed]) assert.deepEqual(verifyImageStructure(bytes, 'gif'), { width: 1, height: 1 });
    assert.throws(() => verifyImageStructure(gif.subarray(0, -1), 'gif'));
    assert.equal(transcriptMatches('Žluťoučký kůň.', 'Žluťoučký kůň'.normalize('NFD')), true);
    for (const [a, b] of [['1 mg', '1 Mg'], ['3,5', '35'], ['3.5', '3,5'], ['10 %', '10'],
        ['-2', '2'], ['1/2', '12'], ['A', 'Ne A'], ['٥', '٦']]) {
        assert.equal(transcriptMatches(a, b), false, a);
    }
});

test('false rejections are expanded by the population of each stratum before aggregation',()=>{
    for(const [one,two] of [[6,0],[6,9],[7,4]]) {
        const rows=[];
        for(let i=0;i<one;i++)rows.push({id:'f'+i,left:'fail',right:'pass',...(i===0?{reference:'pass'}:{})});
        for(let i=0;i<two;i++)rows.push({id:'g'+i,left:'fail',right:'fail',...(i<2?{reference:i===0?'pass':'fail'}:{})});
        const judged=reviewJudges({rows});
        assert.equal(judged.population,one+two);
        assert.equal(judged.allStrataSampled,true);
        assert.equal(judged.left.falseFail,two ? 2 : 1);
        assert.equal(judged.left.estimatedFalseFailShare,(one+two/2)/(one+two));
        assert.equal(judged.right.estimatedFalseFailShare,(two/2)/(one+two));
        assert.deepEqual(reviewJudges({rows:rows.reverse()}).left,judged.left);
        delete rows.find(row=>row.id==='f0').reference;
        assert.equal(reviewJudges({rows}).left.estimatedFalseFailShare,null);
    }
});
