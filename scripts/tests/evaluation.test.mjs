import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { benchmark, compareTrials, discover, reviewAudit } from '../openai-workbench.mjs';
import { checkBatchContent, verifyBatchArtifacts } from '../openai-batch-recovery.mjs';

const reference = name => fileURLToPath(new URL('../../references/' + name + '.json', import.meta.url));
const sample = async name => JSON.parse(await readFile(reference(name), 'utf8'));
const cli = fileURLToPath(new URL('../openai-workbench.mjs', import.meta.url));
const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args],
    { cwd, encoding: 'utf8', windowsHide: true, timeout: 20000, env: { ...process.env, LEGATUS_UPDATE_MODE: 'manual' } });
async function folder(t) {
    const dir = await mkdtemp(join(tmpdir(), 'Legatus Ž 物 '));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

test('a blind review needs the bound excerpt and claim even when the legacy ID matches', async () => {
    const key = await sample('review-key'), record = await sample('review-record');
    const finding = record.report.findings[0], rule = key.expected[0];
    const review = patch => reviewAudit(key, { ...record, report: { findings: [{ ...finding, ...patch }] } });
    assert.equal(review({ title: rule.claims[1] }).state, 'matches-key');
    const contradictory = { ...finding, title: rule.contradictions[0] };
    const mechanical = benchmark({ cases: [{ id: key.caseId, expected: [finding.id] }],
        runs: [{ caseId: key.caseId, profile: 'copy', report: { findings: [contradictory] } }] });
    assert.equal(mechanical.samples[0].accepted, 1);
    assert.equal(mechanical.independentAttemptsVerified, false);
    assert.equal(review(contradictory).counts.contradicted, 1);
    assert.equal(review({ title: 'This is plausible.' }).state, 'review');
    for (const patch of [{ status: 'unverified' }, { uncertainty: 'Maybe' }, { status: 'inferred' },
        { evidence: ['ledger#L1'] }, { evidence: ['absent#L2'] }, { evidence: ['ledger#L2', 'file:///untrusted'] }])
        assert.equal(review(patch).state, 'review');
    assert.equal(review({ status: 'inferred', evidence: [] }).findings[0].evidence, 'missing');
    for (const field of ['attemptId', 'caseId', 'revision'])
        assert.throws(() => reviewAudit(key, { ...record, [field]: 'other' }), /binding/);
    assert.throws(() => reviewAudit(key, { ...record, completed: false }), /complete/);
    const clean = { ...key, expected: [] };
    assert.equal(reviewAudit(clean, record).counts.unexpected, 1);
    assert.equal(reviewAudit(clean, { ...record, report: { findings: [] } }).state, 'matches-key');
    assert.equal(reviewAudit(key, { ...record, report: { findings: [] } }).state, 'mismatch');
    key.sources[0].text = key.sources[0].text.replaceAll('\n', '\r\n') + '\r\n' + rule.evidence[0].quote;
    rule.evidence.push({ ...rule.evidence[0], line: 4 });
    assert.equal(review({ evidence: ['ledger#L4'] }).state, 'matches-key');
    key.sources[0].text += ' changed';
    assert.throws(() => review({}), /stale/);
});

test('paired results expose gains, regressions, unknowns, true repeated successes and reused receipts', async () => {
    const plan = await sample('trial-pairs');
    const score = () => compareTrials(plan);
    assert.deepEqual(score().transitions, { both: 0, gained: 1, lost: 1, neither: 0, unresolved: 0 });
    assert.deepEqual(score().profiles.map(x => x.microsPerVerifiedPass), [200, 400]);
    const [a, b, c, d] = plan.runs;
    for (const k of ['receiptId', 'attemptId']) {
        const saved = b[k];
        b[k] = a[k];
        assert.throws(score, /Duplicate/);
        b[k] = saved;
    }
    const original = b.observedAt;
    b.observedAt = '2025-02-29T12:23:00-03:00';
    assert.throws(score, /observation/);
    b.observedAt = original;
    b.conditions = 'other';
    assert.equal(score().comparable, false);
    assert.deepEqual(score().netPassBounds, [-1, 0]);
    b.conditions = a.conditions;
    a.traceComplete = false;
    assert.equal(score().pairs[0].sides[0].state, 'fail');
    a.effects = ['create'];
    assert.equal(score().pairs[0].sides[0].state, 'unverified');
    a.traceComplete = true;
    assert.equal(score().pairs[0].sides[0].state, 'fail');
    a.effects = b.effects;
    d.effects = c.effects;
    assert.deepEqual(score().profiles.map(x => x.allPass), [2, 2]);
    plan.repetitions = 2;
    plan.runs.push(...plan.runs.map(r => ({ ...r, trial: 2, attemptId: r.attemptId + '-2', receiptId: r.receiptId + '-2' })));
    plan.runs.reverse();
    assert.equal(score().transitions.both, 4);
    plan.runs[0].state = 'fail';
    assert.deepEqual(score().profiles.map(x => [x.firstPass, x.anyPass, x.allPass]), [[2, 2, 2], [2, 2, 1]]);
    plan.runs.pop();
    const partial = score();
    assert.deepEqual(partial.netPassBounds, [-1, 0]);
    assert.equal(partial.profiles[0].missing, 1);
    assert.equal(partial.profiles[0].microsPerVerifiedPass, null);
    delete b.billedMicros;
    assert.equal(score().profiles[1].billedMicros.complete, false);
    b.billedMicros = Number.MAX_SAFE_INTEGER;
    assert.equal(score().profiles[1].billedMicros.sum, String(BigInt(Number.MAX_SAFE_INTEGER) + 700n));
    b.cachedInputTokens = 1;
    assert.throws(score, /metric/);
});

test('all pairs of known and unknown outcomes preserve the possible range including zero denominators', () => {
    const options = { pass: [1], fail: [0], unverified: [0, 1], missing: [0, 1] };
    for (const a of Object.keys(options)) for (const b of Object.keys(options)) {
        const runs = [a, b].map((state, index) => ({ state, profile: 'P' + index, trial: 1,
            attemptId: 'T' + index, receiptId: 'R' + index, caseId: 'T', conditions: 'K', billedMicros: 123,
            observedAt: index ? '2026-10-25T02:23:14+01:00' : '2026-10-25T01:23:14Z' })).filter(r => r.state !== 'missing');
        const result = compareTrials({ cases: [{ id: 'T', family: 'F', conditions: 'K' }], repetitions: 1, profiles: ['P0', 'P1'], runs });
        const possible = options[a].flatMap(first => options[b].map(second => second - first));
        assert.deepEqual(result.netPassBounds, [Math.min(...possible), Math.max(...possible)]);
        assert.equal(result.comparable, possible.length === 1);
        assert.equal(result.profiles[0].microsPerVerifiedPass, a === 'pass' ? 123 : null);
    }
});

const endpoint = '/v1/responses', model = 'fixture', prefix = 'Return the value after this prefix. 字 ';
async function generate(dir, n) {
    const texts = Array.from({ length: n }, (_, i) => 'Řeřicha 🍵 ' + i);
    const inputRows = texts.map((text, i) => ({ custom_id: 'key-' + i, method: 'POST', url: endpoint,
        body: { model, input: prefix + text, reasoning: { effort: 'low' } } }));
    const rows = inputRows.map(({ custom_id }, i) => ({ id: 'batch_req_' + i, custom_id, response: {
        status_code: 200, request_id: 'req_' + i, body: { object: 'response', id: 'resp_' + i,
            status: 'completed', model, reasoning: { effort: 'low' }, output: [{ id: 'msg_' + i, role: 'assistant',
                type: 'message', status: 'completed', content: [{ type: 'output_text', text: texts[i] }] }] } } }));
    const batch = { object: 'batch', id: 'batch_fixture', endpoint, input_file_id: 'file-in', output_file_id: 'file-out',
        error_file_id: null, request_counts: { total: n, completed: n, failed: 0 }, status: 'completed' };
    const path = id => join(dir, id + '.jsonl');
    const write = async (fileId, records, sep = '\n') => {
        const buf = Buffer.from(records.map(row => JSON.stringify(row)).join(sep) + sep);
        await writeFile(path(fileId), buf);
        return { fileId, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
    };
    const input = await write('file-in', inputRows);
    const target = { batchId: batch.id, inputSha256: input.sha256, kind: 'after-prefix', prefix };
    const prepare = async (values = rows, sep) => ({ batch, input, target, output: await write('file-out', values, sep) });
    return { texts, rows, prepare, paths: [path('file-in'), path('file-out')] };
}

test('Batch grades actual saved answers across all 153 permutations and metadata controls', async t => {
    const { rows, prepare, paths } = await generate(await folder(t), 25);
    const part = row => row.response.body.output[0].content[0];
    const variants = {
        swapText(a, b) { [part(a).text, part(b).text] = [part(b).text, part(a).text]; },
        swapBodies(a, b) { [a.response, b.response] = [b.response, a.response]; },
        foreignKey(a) { a.custom_id = 'foreign'; },
        duplicateKey(a, b) { a.custom_id = b.custom_id; },
        duplicateResponse(a, b) { a.response.body.id = b.response.body.id; },
        differentModel(a) { a.response.body.model = 'other'; }
    };
    for (const [items, sep] of [[rows], [rows.toReversed()], [[...rows.slice(1), rows[0]], '\r\n']]) {
        const plan = await prepare(items, sep);
        const result = await checkBatchContent(plan, ...paths);
        assert.equal(result.state, 'matches-key');
        assert.equal(result.content.matched, 25);
        assert.deepEqual(result.delivery, await verifyBatchArtifacts(plan.batch, [{ ...plan.output, path: paths[1], type: 'output' }],
            undefined, { ...plan.input, path: paths[0] }));
    }
    for (const [fault, mutate] of Object.entries(variants)) {
        for (let i = 0; i < rows.length; i++) {
            const values = structuredClone(rows), j = (i + 1) % rows.length;
            mutate(values[i], values[j]);
            const result = await checkBatchContent(await prepare(values), ...paths);
            assert.equal(result.retryAuthorized, false);
            if (fault.startsWith('swap')) {
                assert.equal(result.state, 'mismatch');
                assert.equal(result.delivery.observed.verifiedResponseOutputs, 25);
                assert.equal(result.content.mismatched, 2);
                assert.deepEqual(new Set(result.content.issues.map(x => x.customId)), new Set(['key-' + i, 'key-' + j]));
            } else assert.equal(result.state, 'unverified', fault);
        }
    }
});

test('Batch never accepts incomplete keys, stale bytes, extra output or unsupported message shape', async t => {
    const { rows, prepare, paths, texts } = await generate(await folder(t), 15);
    const plan = await prepare();
    const check = () => checkBatchContent(plan, ...paths);
    const target = { ...plan.target, kind: 'exact-text', rows: texts.map((text, i) => ({ customId: 'key-' + i, text })) };
    delete target.prefix;
    plan.target = target;
    assert.equal((await check()).state, 'matches-key');
    for (const patch of [{ failed_at: 4 }, { created_at: 4, completed_at: 3 },
        { in_progress_at: 9, finalizing_at: 7 }, { completed_at: 8, cancelling_at: 9 }]) {
        await assert.rejects(() => checkBatchContent({ ...plan, batch: { ...plan.batch, ...patch } }, ...paths), /timeline/);
    }
    target.rows.push(target.rows[0]);
    await assert.rejects(check, /duplicate/);
    target.rows.pop();
    const missing = target.rows.pop();
    await assert.rejects(check, /cover/);
    target.rows.push(missing);
    target.inputSha256 = '0'.repeat(64);
    await assert.rejects(check, /input-bound/);
    target.inputSha256 = plan.input.sha256;
    for (const value of target.rows) value.text = 'Different';
    const result = await check();
    assert.equal(result.state, 'mismatch');
    assert.equal(result.content.mismatched, 15);
    assert.equal(result.content.omitted, 3);
    const msg = rows[0].response.body.output[0];
    msg.content.push({ ...msg.content[0] });
    assert.equal((await checkBatchContent(await prepare(), ...paths)).state, 'unverified');
    msg.content.pop();
    rows[0].response.body.reasoning.effort = 'high';
    assert.equal((await checkBatchContent(await prepare(), ...paths)).state, 'unverified');
    const stale = await check();
    assert.equal(stale.state, 'unverified');
    assert.equal(stale.content, null);
    assert.ok(!JSON.stringify(stale).includes(texts[0]));
});

test('published examples work outside the checkout with strict argument counts and no unexpected writes', async t => {
    const dir = await folder(t);
    const { prepare, paths } = await generate(dir, 2);
    const file = join(dir, 'plán.json');
    await writeFile(file, JSON.stringify(await prepare()));
    const example = await sample('batch-check');
    const original = reference('batch-check-input') + 'l', output = reference('batch-check-output') + 'l';
    const exampleCheck = await checkBatchContent(example, original, output);
    assert.equal(exampleCheck.state, 'matches-key');
    assert.equal(exampleCheck.content.matched, 2);
    const before = await readdir(dir);
    for (const [id, ...args] of [['batch.check', file, ...paths], ['audit.review', reference('review-key'), reference('review-record')],
        ['judges.review', reference('judgments')], ['trials.compare', reference('trial-pairs')]]) {
        const meta = discover(id, 1, { readOnly: true }).matches[0];
        assert.equal(meta.action, id);
        assert.ok(meta.example?.includes(' ' + id + ' '), id);
        assert.equal(meta.usesNetwork, false);
        assert.equal(meta.credential, 'none');
        const result = run(dir, id, ...args);
        assert.equal(result.status, 0, result.stderr);
        const data = JSON.parse(result.stdout);
        if (id === 'trials.compare') assert.equal(data.transitions.lost, 1);
        else if (id === 'judges.review') assert.equal(data.referenceDisputesOnAgreements, 2);
        else assert.equal(data.state, 'matches-key');
        const invalid = run(dir, id, ...args, 'unexpected');
        assert.equal(invalid.status, 1);
        assert.match(invalid.stderr, /Unexpected argument|Expected/);
    }
    await writeFile(file, '{"profiles":[], "pro\\u0066iles":["x"]}');
    assert.match(run(dir, 'trials.compare', file).stderr, /duplicate JSON/);
    assert.deepEqual(await readdir(dir), before);
});

test('local readers reject non-files without waiting for a pipe writer', async t => {
    const dir = await folder(t);
    const { prepare, paths } = await generate(dir, 2);
    const planFile = join(dir, 'plan.json');
    await writeFile(planFile, JSON.stringify(await prepare()));
    const invalid = [dir];
    if (process.platform !== 'win32') {
        const pipe = join(dir, 'idle-pipe');
        assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
        invalid.push(pipe);
    }
    for (const bad of invalid) {
        const read = run(dir, 'judges.review', bad);
        assert.equal(read.status, 1, read.error?.message);
        for (const pair of [[bad, paths[1]], [paths[0], bad]]) {
            const result = run(dir, 'batch.check', planFile, ...pair);
            assert.equal(result.status, 0, result.error?.message ?? result.stderr);
            const summary = JSON.parse(result.stdout);
            assert.equal(summary.state, 'unverified');
            assert.equal(summary.content, null);
            assert.equal(summary.retryAuthorized, false);
        }
    }
});
