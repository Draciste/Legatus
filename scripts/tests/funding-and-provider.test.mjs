import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { fundingReview } from '../openai-funding.mjs';
import { billingFailure, classifyOpenAiFailure } from '../openai-daybreak.mjs';
import { buildClient, operationCatalog, runInvocation } from '../openai-agents.mjs';
import { discover } from '../openai-workbench.mjs';

const response = body => ({ asResponse: async () => Response.json(body) });

async function invoke(client, action, request, extra) {
    const previous = process.exitCode;
    const results = [];
    try {
        process.exitCode = 0;
        await runInvocation(client, { action, request, timeoutSeconds: 3, ...extra }, row => results.push(row));
        return { result: results.at(-1), exit: process.exitCode };
    } finally { process.exitCode = previous; }
}

test('funding review keeps evidence with its own scope, time, unit and availability', () => {
    const checkedAt = '2026-12-03T20:00:00Z';
    const validUntil = '2026-12-03T21:00:00Z';
    const now = Date.parse('2026-12-03T20:15:00Z');
    const row = { kind: 'defense-factory', scopeId: 'ws_fixture', source: 'defense-factory-usage', unit: 'USD',
        remaining: 300.68, checkedAt, validUntil, available: false, outcome: 'credits_exhausted' };
    const data = { workload: 'defense-factory', scope: { workspace: 'ws_fixture', organization: 'org_fixture' },
        estimatedAmount: 15, unit: 'USD', observations: [row] };
    const review = (overrides = {}, changes = {}) =>
        fundingReview({ ...data, ...changes, observations: [{ ...row, ...overrides }] }, now).observations[0];
    assert.equal(review().availability, 'conflicting');
    assert.equal(review().estimateFits, null);
    assert.equal(review({ outcome: undefined, available: true }).estimateFits, true);
    assert.equal(review({ outcome: undefined, available: true, remaining: 2 }).estimateFits, false);
    assert.equal(review({ outcome: undefined, available: true, scopeId: 'ws_other' }).estimateFits, null);
    assert.equal(review({ outcome: undefined, available: true, validUntil: checkedAt }).estimateFits, null);
    assert.equal(review({ outcome: undefined, available: true, expiresAt: checkedAt }).estimateFits, null);
    assert.equal(review({ kind: 'platform-grant', scopeId: 'org_fixture', outcome: undefined, available: true }).applicable, false);
    assert.throws(() => review({ checkedAt: '2026-02-31T12:00:00Z' }), /Invalid funding/);
    assert.throws(() => review({ unit: 'tokens' }), /Invalid funding/);
    assert.equal(review({ remaining: -1, available: true, outcome: undefined }).availability, 'conflicting');
    const daily = { kind: 'daily-sharing', scopeId: 'proj_fixture', unit: 'tokens', modelGroup: 'group-a',
        remaining: 100, available: true, outcome: undefined };
    const work = { workload: 'platform', scope: { project: 'proj_fixture' }, unit: 'tokens', modelGroup: 'group-a' };
    assert.equal(review(daily, work).estimateFits, null);
    assert.equal(review(daily, { ...work, sharingEligible: true }).estimateFits, true);
    assert.equal(review(daily, { ...work, sharingEligible: true, modelGroup: 'group-b' }).estimateFits, null);
    assert.equal(discover('funding').matches[0].usesNetwork, false);
});

test('hard spend limits are billing evidence and do not look like a throttled request', () => {
    for (const [level, scope] of [['organization', 'organization'], ['project', 'project'], ['api_key', 'api-key']]) {
        const apiCode = level + '_spend_limit_exceeded';
        assert.equal(classifyOpenAiFailure({ httpStatus: 429, apiCode, apiType: 'rate_limit_error' }), 'billing');
        assert.deepEqual(billingFailure(apiCode), { reason: 'hard-spend-limit', scope });
    }
    assert.equal(classifyOpenAiFailure({ httpStatus: 429, apiCode: 'slow_down' }), 'traffic-ramp');
    assert.equal(classifyOpenAiFailure({ httpStatus: 503, apiCode: 'server_is_overloaded' }), 'provider-overloaded');
    assert.equal(classifyOpenAiFailure({ httpStatus: 429, apiCode: 'other' }), 'quota-unconfirmed');
});

test('session update keeps the existing identity and distinguishes future configuration from reset', async () => {
    const id = 'sess_configuration';
    let returned = { cyber: 'standard' };
    const requests = [];
    const client = { beta: { agents: { sessions: { update: (requestedId, params) => {
        requests.push({ requestedId, params });
        return response({ object: 'agent.session', id, status: 'idle', access_programs: returned });
    } } } } };
    const request = { access_programs: { cyber: 'standard' } };
    const changed = await invoke(client, 'sessions.update', request, { id });
    assert.equal(changed.exit, 0);
    assert.deepEqual(requests[0], { requestedId: id, params: request });
    assert.equal(changed.result.receipt.daybreak.configurationState, 'confirmed');
    assert.equal(changed.result.receipt.daybreak.appliesTo, 'subsequent-turns');
    returned = undefined;
    assert.equal((await invoke(client, 'sessions.update', request, { id })).exit, 1);
    const reset = await invoke(client, 'sessions.update', { access_programs: null }, { id });
    assert.equal(reset.exit, 0);
    assert.equal(reset.result.receipt.daybreak.requestedDefault, true);
    assert.equal(reset.result.receipt.daybreak.configurationState, 'unconfirmed');
});

test('locked SDK keeps supplied access configuration, explicit null and omission distinct on the wire', async () => {
    const id = 'sess_fixture';
    const captured = [];
    const workspace = fileURLToPath(new URL('../agents-sdk/', import.meta.url));
    const client = await buildClient('project-fixture', workspace, async (url, options) => {
        const body = JSON.parse(options.body);
        captured.push({ path: new URL(url).pathname, method: options.method, body });
        return Response.json({ object: 'agent.session', id, status: 'idle',
            ...(body.access_programs ? { access_programs: body.access_programs } : {}) });
    });
    const requests = [{ access_programs: { cyber: 'standard' } }, { access_programs: null }];
    const states = [];
    for (const request of requests) {
        const { exit, result } = await invoke(client, 'sessions.update', request, { id });
        assert.equal(exit, 0);
        states.push(result.receipt.daybreak.configurationState);
    }
    // Omission passes only the ordinary update through the same provider route.
    const unset = { metadata: { origin: 'fixture' } };
    const { exit } = await invoke(client, 'sessions.update', unset, { id });
    assert.equal(exit, 0);
    assert.deepEqual(states, ['confirmed', 'unconfirmed']);
    assert.deepEqual(captured, [...requests, unset].map(body => ({
        path: '/v1/agents/sessions/' + id, method: 'POST', body,
    })));
});

test('admin Health alert reads bind the notification and pass the project owner through', async () => {
    const id = 'alertnotif_fixture';
    const alert = { id, object: 'health.alert', type: 'triggered', occurred_at: 1796329000, alert_rule_id: 'alertrule_fixture' };
    const organization = { health: { alerts: { retrieve: () => response(alert) } },
        projects: { health: { alerts: { retrieve: (value, { project_id }) =>
            response({ ...alert, id: project_id === 'proj_fixture' ? value : 'alertnotif_other' }) } } } };
    const client = { admin: { organization } };
    const name = 'admin.projects.health.alerts.retrieve';
    const valid = await invoke(client, name, { project_id: 'proj_fixture' }, { id });
    assert.equal(valid.exit, 0);
    assert.equal(valid.result.receipt.credentialRoute, 'openai-admin-api-key');
    assert.equal(valid.result.receipt.healthAlert.ownerProjectId, 'proj_fixture');
    assert.equal(valid.result.receipt.healthAlert.projectComparison, 'not-reported');
    assert.equal((await invoke(client, name, { project_id: 'proj_other' }, { id })).exit, 1);
    assert.equal((await invoke(client, 'admin.health.alerts.retrieve', {}, { id })).result.receipt.healthAlert.owner, 'organization');
    assert.equal(operationCatalog()[name].mutatesRemoteState, false);
    for (const [dimension, compared] of [['proj_fixture', 'match'], ['proj_aggregate', 'different'], [null, 'aggregate']]) {
        organization.projects.health.alerts.retrieve = () => response({ ...alert, dimensions: { project_id: dimension } });
        const result = await invoke(client, name, { project_id: 'proj_fixture' }, { id });
        assert.equal(result.exit, 0);
        assert.equal(result.result.receipt.healthAlert.ownerProjectId, 'proj_fixture');
        assert.equal(result.result.receipt.healthAlert.measurementProjectId, dimension);
        assert.equal(result.result.receipt.healthAlert.projectComparison, compared);
    }
});

test('the locked SDK sends Health reads to the owner-specific endpoint with only admin authorization', async () => {
    const id = 'alertnotif_fixture';
    const requests = [];
    const workspace = fileURLToPath(new URL('../agents-sdk/', import.meta.url));
    const client = await buildClient('project-fixture', workspace, async (url, options) => {
        requests.push({ path: new URL(url).pathname, auth: new Headers(options.headers).get('authorization'), method: options.method });
        return Response.json({ id, object: 'health.alert', type: 'resolved', occurred_at: 1796329000, alert_rule_id: 'alertrule_fixture' });
    }, 'admin-fixture');
    assert.equal((await invoke(client, 'admin.health.alerts.retrieve', {}, { id })).exit, 0);
    assert.equal((await invoke(client, 'admin.projects.health.alerts.retrieve', { project_id: 'proj_fixture' }, { id })).exit, 0);
    assert.deepEqual(requests, [
        { path: '/v1/organization/health/alerts/' + id, auth: 'Bearer admin-fixture', method: 'GET' },
        { path: '/v1/organization/projects/proj_fixture/health/alerts/' + id, auth: 'Bearer admin-fixture', method: 'GET' },
    ]);
});

test('image edit can retain existing provider files and rejects ambiguous or invalid references before dispatch', async () => {
    const calls = [];
    const client = { images: { edit: params => {
        calls.push(params);
        return response({ data: [{ url: 'https://example.test/output.png' }] });
    } } };
    const request = { model: 'gpt-image-2.6-flare', prompt: 'A green rectangle', images: [{ file_id: 'file-fixture' },
        { image_url: 'https://example.test/input.png' }], mask: { file_id: 'file-mask' } };
    assert.equal((await invoke(client, 'images.edit', request)).exit, 0);
    assert.deepEqual(calls[0], {...request,store:false});
    for (const bad of [[], [{ image_url: 'file:///local.png' }], [{ file_id: 'file-example', image_url: 'https://example.test/x' }],
        [{ image_url: 'https://user:password@example.test/x' }], Array(17).fill({ file_id: 'file-duplicate' })]) {
        assert.equal((await invoke(client, 'images.edit', { ...request, images: bad })).result.dispatch, 'not-attempted');
    }
    assert.equal((await invoke(client, 'images.edit', request, { inputFile: 'fixture.png' })).result.dispatch, 'not-attempted');
    assert.equal(calls.length, 1);
});
