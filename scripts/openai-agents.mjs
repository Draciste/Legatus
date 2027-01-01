import {checkOutputVolume, identityFailure, inspectRuntimeVolumes} from './file-identity.mjs';
import {providerRoute} from './openai-interface-check.mjs';
import { checkRequestFields,describeRequest } from './openai-request-fields.mjs';
import { collectModels, modelIdentifier, modelMetadata, modelQuery, rateEvidence } from './openai-models.mjs';
import {agentOutcome, callEvidence, hasDeferredTool} from './openai-response-dialogue.mjs';
import {observeHistory,observeStorage} from './openai-response-context.mjs';
import { base64Length, embeddingIssue, embeddingInputIssue, embeddingProfileFor, moderationIssue, moderationProfileFor, validImageResult } from './openai-result-validation.mjs';
import {checkLive,liveEvidence,checkImageEdit,editSourceIssue,validImageReference,agentEvidence,tierEvidence} from './openai-contracts.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { constants, existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rmdir, unlink, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {inspectSkillZip} from './openai-skill-zip.mjs';
import { checkCompletedFile, checkFileMetadata, checkUpload, checkUploadedFile, checkUploadMetadata, transferUpload, uploadPartBytes } from './openai-multipart.mjs';
import { checkSvgParser, verifyImageStructure, imageSizeEvidence, rasterFormat } from './openai-image-structure.mjs';
import { responseUsageIssue } from './openai-response-usage.mjs';
import { verifyWave } from './openai-wave.mjs';
import {recordSessionBudget} from './openai-session-budget.mjs';
import { evaluationEvidence, lifecycle, observeResponse, outcomePolicy, outcomeTracker } from './openai-observations.mjs';
import { responseIssues } from './openai-batch-recovery.mjs';
import { verifySpeech } from './openai-speech-structure.mjs';
import {checkTranslation,translate} from './openai-translate.mjs';
import { checkSpeechRequest,renderSpeech } from './openai-realtime-speech.mjs';
import {checkTranscript,recordTranscript,transcriptType} from './openai-transcript.mjs';
import { runLiveAudio } from './openai-live.mjs';
import { runResponsesPilot } from './openai-responses-pilot.mjs';
import { runSteeredResponse, steeringModelFamily, steeringUnsupportedFields } from './openai-responses-steer.mjs';
import { checkPublicationTarget, discardStagedArtifact, openStagedArtifact, pinPublicationTarget, publishFile, requireOrdinaryWindowsPath } from './publish-openai-file.mjs';
import {identityConfig} from './openai-recovery.mjs';
import { qualifyBackup } from './tokenizer-engine.mjs';
import { portableStatus } from './portable-media.mjs';
import { qualifyRuntime } from './openai-runtime-qualification.mjs';
import { describeFileInputs } from './openai-file-coverage.mjs';
import { visibleText, validAnnotations, pointCount, hasInvalidCompactionInput, responseOutputIssue, responseOutputKinds, trackResponseContent, trackResponseStream } from './openai-stream-integrity.mjs';
import { isDeepStrictEqual } from 'node:util';
import { compareJsonArguments, parseApiJson, parseZonedTime } from './openai-json.mjs';
import { batchCountIssue, batchEvidenceIssue, verifyBatchArtifacts } from './openai-batch-recovery.mjs';
import {acceptActions,resultBinding} from './openai-acceptance.mjs';
import {batchType,captureResourceScope} from './openai-resource-reviews.mjs';
import {callRoutes,callCatalog,planCall,receiveCall} from './openai-call-control.mjs';
import {extendedRoutes,expandedCatalog,checkExtended,verifyExpanded} from './openai-expanded.mjs';
import {automationEffect} from './openai-schedule.mjs';
import {runLanes} from './openai-response-lanes.mjs';
import {pilotStorage,storageIntent,retentionTypes} from './openai-retention.mjs';
import {artifactInput, artifactRow, evidencePage, recoverArtifact, traceReview} from './openai-session-evidence.mjs';
import { maxArtifactBytes as maxDownloadBytes } from './openai-local-limits.mjs';
import { billingFailure, classifyOpenAiFailure, describeDaybreak, observeDaybreak, prepareDaybreak, responseSafetyOutcome,
    verifyDaybreakSession } from './openai-daybreak.mjs';

const endpoint = 'https://api.openai.com/v1';
const operations = new Map();
const read = 'read';
const write = 'write';
const watch = 'watch';
const download = 'download';
const render = 'render';

function expose(resource, methods, root = 'beta.agents') {
    const sdkPath = root !== 'beta.agents' || resource === 'agents' ? root : root + '.' + resource;
    for (const [method, [kind, id = false, params = false, required = []]] of Object.entries(methods)) {
        operations.set(resource + '.' + method, { sdkPath, method, kind, id, params, required });
    }
}

const crud = {
    create: [write, false, true], list: [read, false, true], retrieve: [read, true],
    update: [write, true, true], delete: [write, true],
};
expose('agents', crud);
expose('sessions', crud);
expose('sessions.events', { create: [write, true, true], stream: [watch, true, true] });
expose('sessions.outcomeevaluations', { list:[read,true,true,['session_id']],
    retrieve:[read,true,true,['session_id','outcome_id']] }, 'beta.agents.sessions.outcomeEvaluations');
expose('sessions.items', { list: [read, true, true] });
expose('sessions.turns', { list: [read, true, true], retrieve: [read, true, true, ['session_id']] });
expose('sessions.turns.items', { list: [read, true, true, ['session_id']] });
expose('sessions.subagents', { list: [read, true, true], retrieve: [read, true, true, ['session_id']] });
expose('sessions.subagents.items', { list: [read, true, true, ['session_id']] });
expose('sessions.subagents.turns', {
    list: [read, true, true, ['session_id']], retrieve: [read, true, true, ['session_id', 'subagent_id']],
});
expose('sessions.subagents.turns.items', { list: [read, true, true, ['session_id', 'subagent_id']] });
expose('sessions.traces', { list: [read, true, true] });
expose('sessions.artifacts', {
    list: [read, true, true], retrieve: [read, true, true, ['session_id']],
    delete: [write, true, true, ['session_id']], content: [download, true, true, ['session_id']],
});
operations.set('sessions.artifacts.recover',{...operations.get('sessions.artifacts.content'),required:['turn_id','environment_id']});
expose('environments', { create: crud.create, list: crud.list, retrieve: crud.retrieve });
expose('environments.templates', crud);
expose('environments.files', { create: [write, true, true], list: [read, true, true] });
expose('automations', { ...crud, pause: [write, true], resume: [write, true] });
expose('automations.invocations', {
    create: [write, true], list: [read, true, true], retrieve: [read, true, true, ['automation_id']],
});
expose('vaults', crud);
expose('vaults.credentials', {
    create: [write, true, true], list: [read, true, true],
    retrieve: [read, true, true, ['vault_id']], update: [write, true, true, ['vault_id']],
    delete: [write, true, true, ['vault_id']],
});
expose('files', { create: crud.create, list: crud.list, retrieve: crud.retrieve, delete: crud.delete,
    content: [download, true] }, 'files');
expose('models', { list: [read,false,true], retrieve: [read, true] }, 'models');
expose('decisions', { create: crud.create }, 'decisions');
expose('responses', {
    create: crud.create, retrieve: [read, true, true], cancel: [write, true],
    delete: crud.delete, compact: crud.create, inputtokens: [read, false, true],
}, 'responses');
operations.get('responses.inputtokens').sdkPath = 'responses.inputTokens';
operations.get('responses.inputtokens').method = 'count';
expose('responses.inputitems', { list: [read, true, true] }, 'responses.inputItems');
expose('responses.multiagent', { create: crud.create, retrieve: [read, true, true],
    cancel:[write,true,true], delete:[write,true,true], compact:crud.create,
    inputtokens:[read,false,true] }, 'beta.responses');
Object.assign(operations.get('responses.multiagent.inputtokens'),{sdkPath:'beta.responses.inputTokens',method:'count'});
expose('responses.multiagent.inputitems',{list:[read,true,true]},'beta.responses.inputItems');
const responseCounts = new Set(['responses.inputtokens','responses.multiagent.inputtokens']);
const responseCompactions = new Set(['responses.compact','responses.multiagent.compact']);
const responseCreates = new Set(['responses.create', 'responses.multiagent.create']);
const responseRetrieves = new Set(['responses.retrieve', 'responses.multiagent.retrieve']);
const usageMetrics = {
    audio_speeches: ['characters','num_model_requests'],
    audio_transcriptions: ['seconds','num_model_requests'],
    code_interpreter_sessions: ['num_sessions'],
    decisions: ['input_tokens','output_tokens','num_model_requests'],
    embeddings: ['input_tokens','num_model_requests'],
    file_search_calls: ['num_requests'],
    images: ['images','num_model_requests'],
    moderations: ['input_tokens','num_model_requests'],
    vector_stores: ['usage_bytes'],
    web_search_calls: ['num_requests','num_model_requests'],
};
const adminUsageActions = new Set([...Object.keys(usageMetrics).map(key=>'admin.usage.'+key), 'admin.usage.completions', 'admin.usage.costs']);
const adminAlertActions = new Set(['admin.health.alerts.retrieve', 'admin.projects.health.alerts.retrieve']);
const projectSettings=new Map([
    ['modelpermissions','modelPermissions'],['hostedtoolpermissions','hostedToolPermissions'],
    ['tier','serviceTierSettings'],['retention','dataRetention'],['keyexpiry','expiryPolicy'],['watermark','textWatermarking']
]);
const settingsActions=new Set();
for (const [label,name] of projectSettings) {
    const resource='admin.projects.'+label;
    expose(resource, {retrieve:[read,true]},'admin.organization.projects.'+name);
    settingsActions.add(resource+'.retrieve');
}
expose('admin.watermark',{retrieve:[read]},'admin.organization.textWatermarking');
expose('admin.health.rules',{list:[read,false,true]},'admin.organization.health.alertRules');
expose('admin.projects.health.rules',{list:[read,true,true]},'admin.organization.projects.health.alertRules');
expose('admin.spend',{retrieve:[read]},'admin.organization.spendLimit');
expose('admin.projects.spend',{retrieve:[read,true]},'admin.organization.projects.spendLimit');
operations.set('admin.projects.rates.list',{sdkPath:'admin.organization.projects.rateLimits',method:'listRateLimits',kind:read,id:true,params:true,required:[]});
const limitActions=new Set(['admin.spend.retrieve','admin.projects.spend.retrieve','admin.projects.rates.list']);
const rulesActions=new Set(['admin.health.rules.list','admin.projects.health.rules.list']);
const adminActions = new Set([...adminUsageActions, ...adminAlertActions,...settingsActions,...rulesActions,...limitActions,'admin.watermark.retrieve']);
const providerWorkActions = new Set([
    ...responseCompactions, 'decisions.create', 'embeddings.create', 'moderations.create', 'provenance.create',
    'images.generate', 'images.edit', 'audio.transcriptions.create', 'audio.speech.create',
    'live.create', 'live.audio', 'realtime.speech', 'realtime.translate', 'environments.create', 'containers.create',
    'files.create', 'environments.files.create', 'containers.files.create', 'skills.create', 'skills.versions.create',
    'uploads.parts.create', 'uploads.complete', 'uploads.transfer', 'vectorstores.files.create',
]);
for (const name of Object.keys(usageMetrics)) {
    const method=name.replace(/_([a-z])/g, (_,c)=>c.toUpperCase());
    operations.set('admin.usage.'+name,{sdkPath:'admin.organization.usage',method,kind:read,id:false,params:true,required:[]});
}
expose('admin.usage', { completions: [read, false, true], costs: [read, false, true] }, 'admin.organization.usage');
expose('admin.health.alerts', { retrieve: [read, true] }, 'admin.organization.health.alerts');
expose('admin.projects.health.alerts', { retrieve: [read, true, true, ['project_id']] }, 'admin.organization.projects.health.alerts');
expose('batches', { create: crud.create, list: crud.list, retrieve: crud.retrieve, cancel: [write, true] }, 'batches');
operations.set('batches.wait', { ...operations.get('batches.retrieve'), kind: 'wait' });
expose('conversations', { create: crud.create, retrieve: crud.retrieve, update: crud.update,
    delete: crud.delete }, 'conversations');
expose('conversations.items', {
    create: [write, true, true], list: [read, true, true],
    retrieve: [read, true, true, ['conversation_id']], delete: [write, true, true, ['conversation_id']],
}, 'conversations.items');
expose('vectorstores', { ...crud, search: [read, true, true] }, 'vectorStores');
expose('vectorstores.files', {
    create: [write, true, true], list: [read, true, true],
    retrieve: [read, true, true, ['vector_store_id']], delete: [write, true, true, ['vector_store_id']],
}, 'vectorStores.files');
expose('skills', crud, 'skills');
expose('skills.versions.content',{retrieve:[download,true,true,['skill_id']]},'skills.versions.content');
expose('vectorstores.batches',{retrieve:[read,true,true,['vector_store_id']]},'vectorStores.fileBatches');
operations.set('vectorstores.batches.files',{sdkPath:'vectorStores.fileBatches',method:'listFiles',kind:read,id:true,
    params:true,required:['vector_store_id']});
expose('skills.versions', {
    create: [write, true, true], list: [read, true, true],
    retrieve: [read, true, true, ['skill_id']], delete: [write, true, true, ['skill_id']],
}, 'skills.versions');
expose('embeddings', { create: crud.create }, 'embeddings');
expose('moderations', { create: crud.create }, 'moderations');
expose('images', { generate: crud.create, edit: crud.create }, 'images');
expose('audio.transcriptions', { create: crud.create }, 'audio.transcriptions');
expose('audio.speech', { create: [render, false, true] }, 'audio.speech');
expose('containers', { create: crud.create, list: crud.list, retrieve: crud.retrieve, delete: crud.delete }, 'containers');
expose('containers.files', {
    create: [write, true, true], list: [read, true, true],
    retrieve: [read, true, true, ['container_id']], delete: [write, true, true, ['container_id']],
}, 'containers.files');
expose('containers.files.content', { retrieve: [download, true, true, ['container_id']] }, 'containers.files.content');
expose('provenance', { create: crud.create }, 'contentProvenanceChecks');
expose('uploads', { create: crud.create, complete: [write, true, true], cancel: [write, true] }, 'uploads');
expose('uploads.parts', { create: [write, true, true] }, 'uploads.parts');
operations.set('uploads.transfer', { ...operations.get('uploads.create'), kind: 'transfer' });
expose('live', { create: crud.create }, 'live');
expose('live.sessions', { downloadrecording: [download, true] }, 'live.sessions');
operations.get('live.sessions.downloadrecording').method = 'downloadRecording';
operations.set('realtime.speech',{kind:'voice',id:false,params:true,method:'speech',required:[],socketOnly:true});
operations.set('realtime.translate',{kind:'voice',id:false,params:true,method:'translate',required:[],socketOnly:true});
operations.set('live.audio', { ...operations.get('live.create'), kind: 'voice' });
const workspaceActions = new Set(['workspace.trigger', 'workspace.status']);

// Result identities from the pinned SDK. An argument can identify a parent,
// a version, or the returned object, depending on the action.
const identifiedResources = {
    agents: 'agent', sessions: 'agent.session', environments: 'agent.environment',
    'environments.templates': 'agent.environment.template', automations: 'agent.automation',
    vaults: 'vault', vectorstores: 'vector_store', conversations: 'conversation', skills: 'skill',
    containers: undefined, 'sessions.turns': 'agent.session.turn',
    'sessions.subagents': 'agent.session.subagent', 'sessions.subagents.turns': 'agent.session.turn',
    'sessions.artifacts': 'agent.session.artifact', 'automations.invocations': 'agent.automation.invocation',
    'vaults.credentials': 'vault.credential', 'vectorstores.files': 'vector_store.file',
    'skills.versions': 'skill.version', 'containers.files': 'container.file',
    'conversations.items': undefined,
};
// Page members expose these owners in the pinned SDK. Item unions expose a
// turn ID in turn-scoped endpoints, with their own type and ID conventions.
const listOwners = {
    'sessions.artifacts.list': ['agent.session.artifact', 'session_id'],
    'sessions.traces.list': ['agent.session.trace', 'session_id'],
    'sessions.subagents.list': ['agent.session.subagent', 'session_id'],
    'sessions.turns.list': ['agent.session.turn', 'session_id'],
    'sessions.subagents.turns.list': ['agent.session.turn', 'subagent_id', 'session_id'],
    'automations.invocations.list': ['agent.automation.invocation', 'automation_id'],
    'vaults.credentials.list': ['vault.credential', 'vault_id'],
    'vectorstores.files.list': ['vector_store.file', 'vector_store_id'],
    'skills.versions.list': ['skill.version', 'skill_id'],
    'containers.files.list': ['container.file', 'container_id'],
};
const timeOrdered=new Set(['files.list','containers.list','containers.files.list','vectorstores.list','vectorstores.files.list','vectorstores.batches.files']);
const itemPages = new Set(['sessions.items.list', 'sessions.subagents.items.list', 'sessions.turns.items.list',
    'sessions.subagents.turns.items.list', 'responses.inputitems.list','responses.multiagent.inputitems.list']);
// These catalog routes use an SDK CursorPage with an identity on each row.
const identifiedPages = new Set(['agents.list', 'sessions.list', 'environments.list',
    'environments.templates.list', 'automations.list', 'vaults.list', 'files.list',
    'batches.list', 'vectorstores.list', 'skills.list', 'containers.list']);
const conversationRoles = new Set(['unknown', 'user', 'assistant', 'system', 'critic', 'discriminator', 'developer', 'tool']);
const messageStatuses = new Set(['in_progress', 'completed', 'incomplete']);
const conversationTextTypes = new Set(['text', 'input_text', 'output_text', 'summary_text', 'reasoning_text']);
const conversationImageDetails = new Set(['auto', 'low', 'high', 'original']);
const conversationFileDetails = new Set(['auto', 'low', 'high']);
const workspaceStatuses = new Set(['queued', 'in_progress', 'suspended', 'completed', 'failed']);
for (const action of ['responses.delete','responses.multiagent.delete', 'files.delete', 'containers.delete', 'containers.files.delete']) {
    operations.get(action).emptyStatus = 204;
}
operations.get('sessions.events.create').emptyStatus = 202;
operations.get('sessions.events.create').requiredArrays = ['events'];
operations.get('conversations.items.create').requiredArrays = ['items'];
for (const [action, operation] of operations) {
    const split = action.lastIndexOf('.');
    const resource = action.slice(0, split);
    const verb = action.slice(split + 1);
    if (!Object.hasOwn(identifiedResources, resource) || !['create', 'retrieve', 'update', 'delete', 'pause', 'resume'].includes(verb) ||
        action === 'conversations.items.create') continue;
    const object = identifiedResources[resource];
    const parents = verb === 'delete' ? {} : Object.fromEntries(operation.required.map(key => [key, key]));
    operation.result = {
        object: object && (verb === 'delete' ? object + '.deleted' : object),
        identity: operation.id && verb !== 'create' ? (resource === 'skills.versions' ? 'version' : 'id') : undefined,
        parents,
        deleted: verb === 'delete' && object !== undefined,
    };
}
for (const [action, field] of Object.entries({
    'automations.invocations.create': 'automation_id', 'vaults.credentials.create': 'vault_id',
    'vectorstores.files.create': 'vector_store_id', 'containers.files.create': 'container_id',
    'skills.versions.create': 'skill_id',
})) operations.get(action).result.parentArgument = field;
operations.get('vectorstores.files.create').result.parents.id = 'file_id';
operations.get('conversations.items.delete').result = { object: 'conversation', parents: { id: 'conversation_id' } };
for (const [action, object] of [['responses.delete', 'response.deleted'], ['responses.multiagent.delete', 'response.deleted'], ['containers.delete', 'container.deleted']]) {
    operations.get(action).result = { object, identity: 'id', parents: {}, deleted: true };
}
for (const action of ['containers.create', 'containers.retrieve']) {
    operations.get(action).result = { object: 'container', identity: action.endsWith('.retrieve') ? 'id' : undefined, parents: {} };
}

for(const [action,route] of [...extendedRoutes,...callRoutes]){
    if(operations.has(action))throw Error('Duplicate route '+action);
    operations.set(action,route);
    if(route.admin)adminActions.add(action);
}
const uploadFields = new Map([
    ['files.create', 'file'], ['audio.transcriptions.create', 'file'], ['images.edit', 'image'],
    ['skills.create', 'files'], ['skills.versions.create', 'files'],
    ['containers.files.create', 'file'], ['uploads.parts.create', 'data'],
    ['provenance.create', 'file'],
]);
const inputActions = new Set([...uploadFields.keys(), 'uploads.transfer', 'live.audio','realtime.translate']);
const fileOutputKinds = new Set([download, render, 'voice']);
const imageActions = new Set(['images.generate', 'images.edit']);
const imageOutputFormats = { png: ['.png'], jpeg: ['.jpg', '.jpeg'], webp: ['.webp'], gif: ['.gif'], svg: ['.svg'] };
const provenanceMedia = new Map([
    ['.pdf', 'application/pdf'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
    ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.mp3', 'audio/mpeg'],
    ['.aac', 'audio/aac'], ['.pcm', 'audio/pcm'], ['.wav', 'audio/wav'], ['.ogg', 'audio/ogg'],
    ['.opus', 'audio/ogg'], ['.flac', 'audio/flac'], ['.m4a', 'audio/mp4'],
]);
const responseStreamActions = new Set([...responseCreates, ...responseRetrieves]);
const streamCapableActions = new Set([...responseStreamActions, 'sessions.create']);
const longActions = new Set(['sessions.events.stream', 'sessions.create', ...responseStreamActions, 'responses.steer', 'responses.lanes',
    'batches.wait', 'images.generate', 'images.edit', 'audio.transcriptions.create', 'audio.speech.create',
    'uploads.transfer', 'live.audio','realtime.speech','realtime.translate']);
const speechFormats = new Set(['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm']);
const batchPending = new Set(['validating', 'in_progress', 'finalizing', 'cancelling']);
const batchTerminal = new Set(['completed', 'failed', 'expired', 'cancelled']);
const responseTerminal = new Set(['response.completed', 'response.failed', 'response.incomplete', 'error']);
const maxResponseBytes = 64 * 1024 * 1024;
const maxUploadBytes = 512 * 1024 * 1024;
const maxEditImageBytes = 50 * 1024 * 1024;
const maxMarkupBytes = 4 * 1024 * 1024;
const jsonMedia = /^application\/(?:json|[a-z0-9.+-]+\+json)(?:[;\s]|$)/i;
const streamMedia = /^text\/event-stream(?:[;\s]|$)/i;

const idPattern = /^[A-Za-z0-9_-]{1,256}$/;
const terminalTurnTypes = new Set([
    'agent.session.turn.completed', 'agent.session.turn.failed', 'agent.session.turn.cancelled',
]);
const lifecycleTurnTypes = new Set([...terminalTurnTypes, 'agent.session.turn.created', 'agent.session.turn.in_progress']);
const terminalSessionTypes = new Set(['agent.session.failed', 'agent.session.deleted', 'agent.session.environment.failed', 'agent.session.budget_reached', 'error']);
const knownCommands = new Set(['version', 'catalog', 'doctor', 'qualify']);
const release = Object.freeze(JSON.parse(readFileSync(new URL('./RELEASE.json', import.meta.url), 'utf8')));
export const legatusVersion = release.version;
const metadataKeys = ['x-request-id', 'x-should-retry', 'retry-after', 'retry-after-ms', 'x-ratelimit-limit-requests',
    'x-ratelimit-remaining-requests', 'x-ratelimit-reset-requests',
    'x-ratelimit-limit-tokens', 'x-ratelimit-remaining-tokens', 'x-ratelimit-reset-tokens',
    'x-ratelimit-limit-project-tokens', 'x-ratelimit-remaining-project-tokens', 'x-ratelimit-reset-project-tokens',
    'openai-organization', 'openai-processing-ms'];

const inputCountFields = new Set(['access_programs', 'conversation', 'input', 'instructions', 'model', 'parallel_tool_calls',
    'personality', 'previous_response_id', 'reasoning', 'text', 'tool_choice', 'tools', 'truncation']);
const inputCountOmissions = new Set(['max_tool_calls', 'background', 'background_options', 'include', 'max_output_tokens',
    'metadata', 'prompt_cache_key', 'prompt_cache_options', 'prompt_cache_retention', 'safety_identifier',
    'service_tier', 'store', 'stream', 'stream_options', 'temperature', 'top_logprobs', 'top_p', 'user']);

function plainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const invocationFields = {
    action: 'string', request: 'object', id: 'string', rawRequest: 'string', inputFile: 'string',
    inputMediaType: 'string', stableInstructions: 'string', outputFile: 'string', outputDirectory: 'string', markupFile: 'string',
    eventFile: 'string', checkpointPath: 'string', projectHint: 'string', includeApiMessage: 'boolean',
    idempotencyKey: 'string', clientRequestId: 'string', stopOnTurn: 'boolean', turnId: 'string',
    pollSeconds: 'number', timeoutSeconds: 'number', verifyInputIds: 'boolean', countFromResponse: 'boolean', expectedCacheBaseline:'string',
};

const pilotOptions = ['checkpointPath', 'projectHint', 'timeoutSeconds'];
const pilotFields = new Set(['action', 'request', 'rawRequest', ...pilotOptions]);
const steerOptions = [...pilotOptions, 'clientRequestId'];

function normalizeInvocation(invocation) {
    if (!plainObject(invocation) || typeof invocation.action !== 'string') throw Error('Expected a JSON invocation with an action.');
    for (const [key, value] of Object.entries(invocation)) {
        if (!Object.hasOwn(invocationFields, key)) throw Error('Unknown local invocation field. See the invocation envelope in catalog.');
        const type = invocationFields[key];
        if (value != null && (type === 'object' ? !plainObject(value) : typeof value !== type)) {
            throw Error(key + ' must use the invocation type ' + type + '.');
        }
        if (value && ((['responses.pilot','responses.lanes'].includes(invocation.action) && !pilotFields.has(key)) ||
            (invocation.action === 'responses.steer' && !pilotFields.has(key) && key !== 'clientRequestId'))) {
            throw Error(key + ' is not supported by ' + invocation.action + '. See its catalog entry.');
        }
    }
    if(invocation.expectedCacheBaseline!==undefined &&
        (!responseRetrieves.has(invocation.action)||!baselineId(invocation.expectedCacheBaseline)||invocation.id===invocation.expectedCacheBaseline))
        throw Error('Pin a distinct baseline Response ID on retrieval.');
    if (invocation.verifyInputIds !== undefined && typeof invocation.verifyInputIds !== 'boolean') {
        throw Error('verifyInputIds must be a boolean.');
    }
    if (invocation.verifyInputIds && (invocation.action !== 'batches.wait' || !invocation.outputDirectory)) {
        throw Error('verifyInputIds requires batches.wait and an existing outputDirectory.');
    }
    if (invocation.countFromResponse !== undefined &&
        (typeof invocation.countFromResponse !== 'boolean' || (invocation.countFromResponse && !responseCounts.has(invocation.action)))) {
        throw Error('countFromResponse is a boolean option for responses.inputtokens.');
    }
    const { action, request = {}, timeoutSeconds = action === 'responses.pilot' ? 120 : longActions.has(action) ? 600 : 60 } = invocation;
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 86400) {
        throw Error('timeoutSeconds must be an integer from 1 to 86400.');
    }
    if (invocation.pollSeconds != null && (!Number.isInteger(invocation.pollSeconds) ||
        invocation.pollSeconds < 0 || invocation.pollSeconds > 300)) throw Error('pollSeconds must be an integer from 1 to 300, or omitted.');
    if (invocation.clientRequestId != null && invocation.clientRequestId !== '' &&
        ((!responseCreates.has(action) && action !== 'responses.steer') || typeof invocation.clientRequestId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(invocation.clientRequestId))) {
        throw Error('Invalid client request correlation ID.');
    }
    const betaCount=invocation.countFromResponse===true && action==='responses.inputtokens' &&
        (request?.multi_agent!=null || Array.isArray(request?.input) && request.input.some(i=>i?.agent!=null));
    return { ...invocation, action:betaCount?'responses.multiagent.inputtokens':action, request, timeoutSeconds };
}

function requestBody({ request, rawRequest }) {
    if (rawRequest === undefined || rawRequest === null) return request;
    if (request && Object.keys(request).length) throw Error('Supply one request body using request or rawRequest.');
    return parseApiJson(rawRequest);
}

function resolveOperation(client, { sdkPath, method, socketOnly }) {
    if(socketOnly) return method==='translate'?translate:renderSpeech;
    // The pinned SDK has no typed expiry-policy readers. Use fixed paths.
    if(sdkPath==='admin.organization.expiryPolicy' && typeof client.get==='function')
        return options=>client.get('/organization/api_key_expiry_policy',{...options,__security:{adminAPIKeyAuth:true}});
    if(sdkPath==='admin.organization.projects.expiryPolicy' && typeof client.get==='function')
        return (id,options)=>client.get('/organization/projects/'+id+'/api_key_expiry_policy',{...options,__security:{adminAPIKeyAuth:true}});
    const resource = sdkPath.split('.').reduce((parent, key) => parent?.[key], client);
    if (typeof resource?.[method] !== 'function') throw Error('Installed SDK does not expose ' + sdkPath + '.' + method);
    return resource[method].bind(resource);
}

// Minimum fields shared by dispatch and discovery, not a second API schema.
// Examples use placeholder resource IDs. File bytes come from the launcher.
const bodyExamples = new Map(Object.entries({
    'files.create': { purpose: 'user_data' },
    'embeddings.create': { input: 'Example', model: 'text-embedding-3-small' },
    'batches.create': { completion_window: '24h', endpoint: '/v1/responses', input_file_id: 'file_example' },
    'audio.speech.create': { input: 'Example', model: 'gpt-4o-mini-tts', voice: 'alloy' },
    'audio.transcriptions.create': { model: 'gpt-transcribe' },
    'moderations.create': { input: 'Example' },
    'uploads.create': { bytes: 42, filename: 'example.txt', mime_type: 'text/plain', purpose: 'user_data' },
}));
function checkMinimumBody(action, request) {
    for (const key of Object.keys(bodyExamples.get(action) ?? {})) {
        const value = request[key];
        if (key === 'bytes' ? Number.isSafeInteger(value) && value > 0 :
            typeof value === 'string' && value.trim() ||
            key === 'voice' && plainObject(value) && typeof value.id === 'string' && value.id.trim() ||
            key === 'input' && action !== 'audio.speech.create' && Array.isArray(value) && value.length) continue;
        throw Error('A valid request.' + key + ' is required for ' + action + '.');
    }
}

// Share the actual SDK dispatch preflight with the planner. Never resolve a
// filename, load credentials, instantiate a client or return request content to MCP.
export function previewInvocation(input){
    const normalized=normalizeInvocation(structuredClone(input));
    if(!operations.has(normalized.action))throw Error('Use an SDK action from the catalog.');
    const {params,streaming,inputCountRequest}=parseInvocation(normalized);
    return {action:normalized.action,params,streaming,inputCountRequest};
}

function parseInvocation(invocation) {
    const { action, id, request, inputFile, markupFile, outputFile, outputDirectory, eventFile, inputMediaType, stableInstructions,
        pollSeconds, idempotencyKey, stopOnTurn, turnId, countFromResponse } = invocation;
    const operation = operations.get(action);
    if (!operation) throw Error('Unknown action. Use catalog for the local operation list.');
    if (operation.id ? !(action === 'models.retrieve' ? modelIdentifier(id) : identifier(id)) : id != null && id !== '') throw Error('Invalid or missing -Id for ' + action);
    if (!plainObject(request) || (!operation.params && Object.keys(request).length)) {
        throw Error('This action needs a JSON object of the documented parameters, or no parameters.');
    }
    if(action.startsWith('responses.')&&Object.hasOwn(request,'stream_id'))throw Error('stream_id is WebSocket-only.');
    if(action==='models.list') modelQuery(request);
    if(action==='sessions.artifacts.recover'||action==='sessions.artifacts.content')artifactInput(request,action.endsWith('.recover'));
    checkMinimumBody(action, request);
    checkExtended(action,request);
    for (const name of operation.required) {
        if (typeof request[name] !== 'string' || !idPattern.test(request[name])) throw Error('A valid ' + name + ' is required.');
    }
    for (const name of operation.requiredArrays ?? []) {
        if (!Array.isArray(request[name])) throw Error('Supply an array for ' + name + '.');
    }
    if ((operation.method === 'list' || action.endsWith('.list') || action==='vectorstores.batches.files') && request.limit !== undefined &&
        (!Number.isSafeInteger(request.limit) || request.limit < 1)) throw Error('List limit must be a positive integer.');
    if (timeOrdered.has(action) && request.order !== undefined && !['asc','desc'].includes(request.order))
        throw Error('Use asc or desc for list order.');
    if (action === 'conversations.items.create' && request.items.length > 20) throw Error('Supply up to 20 conversation items.');
    if (action === 'containers.files.create') {
        const hasFileId = Object.hasOwn(request, 'file_id');
        if ((hasFileId && !identifier(request.file_id)) || Boolean(inputFile) === hasFileId) {
            throw Error('Supply exactly one of -InputFile or a valid file_id for attaching to the container.');
        }
    } else if (action === 'images.edit') {
        checkImageEdit(request,inputFile,markupFile);
        if (editSourceIssue(request,Boolean(inputFile))) {
            throw Error('Supply one local -InputFile or 1–16 image references with one file_id or HTTPS image_url each.');
        }
    } else if (Boolean(inputFile) !== inputActions.has(action)) {
        throw Error('Supply -InputFile exactly for the upload actions shown in catalog.');
    }
    if (inputMediaType && (!inputFile || !['provenance.create', 'containers.files.create', 'images.edit', 'audio.transcriptions.create'].includes(action)
        || !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(inputMediaType))) {
        throw Error('A valid -InputMediaType applies only to selected file operations.');
    }
    if (!imageActions.has(action) && Boolean(outputFile) !== fileOutputKinds.has(operation.kind)) throw Error('An explicit new -OutputFile is required only for file outputs.');
    if ((outputDirectory || pollSeconds) && operation.kind !== 'wait') throw Error('Batch wait options require batches.wait.');
    if (idempotencyKey && (!['sessions.events.create','environments.create'].includes(action) || !idPattern.test(idempotencyKey))) {
        throw Error('-IdempotencyKey applies only to sessions.events.create or environments.create and needs an ASCII identifier.');
    }
    if (['sessions.create','sessions.events.create'].includes(action)) outcomePolicy(request.events);
    if (['sessions.events.create','environments.create'].includes(action) && Object.keys(request).some(k=>k.toLowerCase()==='idempotency-key')) {
        throw Error('Pass the idempotency key through -IdempotencyKey.');
    }
    const responseStream = responseStreamActions.has(action);
    const streamCapable = streamCapableActions.has(action);
    const streaming = operation.kind === watch || (streamCapable && request.stream === true);
    if (Object.hasOwn(request, 'stream') && ((!streamCapable && !countFromResponse) || typeof request.stream !== 'boolean')) {
        throw Error('Use a boolean stream option only with a supported streaming action.');
    }
    if (eventFile && !streaming) throw Error('-EventFile requires a streaming action.');
    if ((stopOnTurn || turnId) && (!streaming || responseStream)) throw Error('Turn stopping options apply only to Agents API event streams.');
    if (turnId && (!stopOnTurn || !idPattern.test(turnId))) throw Error('-TurnId requires -StopOnTurn and a valid turn ID.');
    const params = { ...request };
    if (action === 'environments.files.create') {
        if (!absoluteWorkspacePath(params.path) || !path.posix.normalize(params.path).startsWith('/workspace/') ||
            params.path.endsWith('/')) throw Error('Expected an absolute file path inside /workspace.');
        if (params.type === 'inline' || Object.hasOwn(params, 'data')) {
            if (params.data !== '' && !base64Length(params.data)) throw Error('Expected standard base64 for the inline file.');
        }
    }
    if (action === 'environments.files.list' && params.path != null &&
        (typeof params.path !== 'string' || !params.path.startsWith('/') || params.path.includes('\0'))) {
        throw Error('Expected an absolute workspace directory for the file listing.');
    }
    if ((responseCreates.has(action) || responseCounts.has(action) || responseCompactions.has(action)) &&
        hasInvalidCompactionInput(params.input)) {
        throw Error('A compaction input item requires nonempty encrypted_content.');
    }
    if(responseCreates.has(action) || responseCounts.has(action) || responseCompactions.has(action)){
        if(observeHistory({},params)) throw Error('Invalid or ambiguous response history.');
        const issues=responseIssues(params,false,{multiAgent:action.startsWith('responses.multiagent.'),
            count:responseCounts.has(action), compact:responseCompactions.has(action)});
        if (responseCounts.has(action) && !countFromResponse && params.multi_agent!=null)
            issues.push('multi_agent: countFromResponse is required to omit generation options');
        if (responseCompactions.has(action) && params.previous_response_id!=null)
            issues.push('resolve inherited configuration into complete history first');
        if(issues.length) throw Error('Invalid or unsupported Responses fields: '+issues.join(', ')+
            (issues.includes('prompt')?'. Hosted prompt objects retired. Supply model, instructions and input.':''));
    }
    if (['sessions.create','sessions.update','agents.create','agents.update'].includes(action)) {
        const agent = action.startsWith('sessions.') ? params.agent : params;
        if (plainObject(agent) && agent.model) {
            const issues=responseIssues({model:agent.model,reasoning:agent.reasoning,service_tier:agent.service_tier,tools:agent.tools});
            if (issues.length) throw Error('Unsupported agent configuration: '+issues.join(', '));
        }
    }
    if (stableInstructions) {
        if ((!responseCreates.has(action) && !responseCounts.has(action)) ||
            !(typeof params.input === 'string' || Array.isArray(params.input))) {
            throw Error('Stable instructions require Responses create or input token count with string or array input.');
        }
        if (params.previous_response_id != null || params.conversation != null) {
            throw Error('Use the stable prefix on the original or full-input request. Continue a stored context without prepending it again.');
        }
        const items = typeof params.input === 'string' ? [{ role: 'user', content: params.input }] : params.input;
        const prefix = items[0]?.content;
        const samePrefix = prefix === stableInstructions || Array.isArray(prefix) && prefix.length === 1 &&
            prefix[0]?.type === 'input_text' && prefix[0].text === stableInstructions && Object.keys(prefix[0]).length === 2;
        params.input = items[0]?.role === 'developer' && samePrefix
            ? items : [{ role: 'developer', content: stableInstructions }, ...items];
    }
    let inputCountRequest;
    if (countFromResponse) {
        const conditional = ['storage_routing','context_management','image','moderation'].filter(k=>Object.hasOwn(params,k));
        if (conditional.length) throw Error('Cannot preserve these options when counting. Provide a separate representative input and check data routing: '+conditional.join(', '));
        const omittedFields = Object.keys(params).filter(field => inputCountOmissions.has(field)||field==='multi_agent').sort();
        for (const field of omittedFields) delete params[field];
        const forwardedFields = Object.keys(params).sort();
        inputCountRequest = { source: 'responses-create-request', forwardedFields, omittedFields,
            ...(action.startsWith('responses.multiagent.')?{scope:'beta-input-only',excludes:'hosted agent execution and generated output',beta:'responses_multi_agent=v1'}:{}),
            unclassifiedFields: forwardedFields.filter(field => !inputCountFields.has(field)) };
    }
    if (responseCreates.has(action) && params.background !== true && params.store == null) params.store = false;
    // SDK 7.81+ sends reference edits as JSON. Eligible requests may otherwise be retained.
    if (action === 'images.edit' && !inputFile && params.store == null) {
        params.store = false;
    }
    if (action.startsWith('responses.multiagent.')) {
        if (Object.hasOwn(params, 'betas') || Object.hasOwn(params, 'access_programs')) {
            throw Error('Use the dedicated Multi-agent beta route without beta-header or access-program overrides.');
        }
        if (responseCreates.has(action)) {
            const config = params.multi_agent;
            if (config !== undefined && (!plainObject(config) || (config.enabled !== undefined && config.enabled !== true) ||
                (config.max_concurrent_subagents !== undefined &&
                    (!Number.isSafeInteger(config.max_concurrent_subagents) || config.max_concurrent_subagents < 1)))) {
                throw Error('Multi-agent concurrency, when supplied, must be a positive integer.');
            }
            params.multi_agent = { ...config, enabled: true };
            if(params.parallel_tool_calls==null && hasDeferredTool(params))params.parallel_tool_calls=false;
        }
        params.betas = ['responses_multi_agent=v1'];
    }
    const cacheBaseline = params.prompt_cache_options?.comparison_response_id;
    if (responseCreates.has(action) && cacheBaseline != null &&
        (typeof cacheBaseline !== 'string' || !/^resp_[A-Za-z0-9_-]{1,251}$/.test(cacheBaseline))) {
        throw Error('Prompt-cache diagnostics require a valid baseline response ID.');
    }
    if(action==='admin.projects.rates.list' &&
        (Object.keys(params).some(k=>!['after','limit'].includes(k)) ||
         params.after!==undefined && !identifier(params.after) ||
         params.limit!==undefined && (!Number.isSafeInteger(params.limit)||params.limit<1||params.limit>100)))
        throw Error('Use an after cursor and limit from 1 to 100.');
    if(action==='admin.projects.spendalerts.retrieve'&&!/^proj_[A-Za-z0-9_-]{1,250}$/.test(params.project_id))
        throw Error('Supply the project ID (proj_…).');
    if ((settingsActions.has(action)||action==='admin.projects.retrieve'||action==='admin.projects.spendalerts.list'||action==='admin.projects.health.rules.list'||limitActions.has(action)&&action!=='admin.spend.retrieve') &&
        !/^proj_[A-Za-z0-9_-]{1,250}$/.test(id)) throw Error('Supply the project ID (proj_…).');
    if (action==='skills.versions.content.retrieve' && (typeof id!=='string' || !/^[1-9][0-9]{0,15}$/.test(id) ||
        Object.keys(params).some(k=>!['skill_id','expected_sha256'].includes(k)) ||
        params.expected_sha256!==undefined && (typeof params.expected_sha256!=='string'|| !/^[0-9a-f]{64}$/.test(params.expected_sha256))))
        throw Error('Specify a numeric skill version and optionally the expected_sha256 of its ZIP.');
    if (adminAlertActions.has(action) && (!/^alertnotif_[A-Za-z0-9_-]{1,250}$/.test(id) ||
        (action === 'admin.projects.health.alerts.retrieve' && !/^proj_[A-Za-z0-9_-]{1,250}$/.test(params.project_id)))) {
        throw Error('Supply the alertnotif_ notification ID and, for a project-owned notification, its proj_ owner.');
    }
    if (adminUsageActions.has(action)) {
        if (!Number.isSafeInteger(params.start_time) || params.start_time < 0 ||
            (params.end_time !== undefined && (!Number.isSafeInteger(params.end_time) || params.end_time <= params.start_time)) ||
            (params.limit !== undefined && (!Number.isSafeInteger(params.limit) || params.limit < 1)) ||
            (params.page !== undefined && (typeof params.page !== 'string' || !params.page.trim()))) {
            throw Error('Supply a start time in Unix seconds and a valid optional end time, page cursor, and positive limit.');
        }
    }
    if (['sessions.create', 'sessions.update'].includes(action) && Object.hasOwn(params, 'spend_control') &&
        params.spend_control !== null) {
        const control = params.spend_control;
        if (!plainObject(control) || Object.keys(control).length !== 1 || !Object.hasOwn(control, 'limit') ||
            (control.limit !== null && (!Number.isSafeInteger(control.limit) || control.limit < 1))) {
            throw Error('spend_control.limit must be positive whole USD cents, or null to set an unlimited session.');
        }
    }
    if (markupFile && (action !== 'images.edit' || !inputFile)) throw Error('MarkupFile requires images.edit with a local InputFile.');
    if (imageActions.has(action)) {
        if (params.size!=null && params.size!=='auto' && (typeof params.size!=='string' ||
            !/^[1-9]\d{0,8}x[1-9]\d{0,8}$/.test(params.size))) {
            throw Error('Image size must be auto or positive WIDTHxHEIGHT in pixels.');
        }
        if (params.n != null && (!Number.isSafeInteger(params.n) || params.n < 1)) {
            throw Error('Image result count must be a positive integer.');
        }
        if (outputFile && ((params.n != null && params.n !== 1) ||
            (params.response_format != null && params.response_format !== 'b64_json') ||
            !Object.hasOwn(imageOutputFormats, params.output_format) ||
            !imageOutputFormats[params.output_format].includes(path.extname(outputFile).toLowerCase()))) {
            throw Error('Image OutputFile requires a matching extension, explicit output_format and one base64 result.');
        }
        if ((params.output_format === 'gif' && (params.mask != null || params.output_compression != null || params.partial_images != null)) ||
            ((params.frame_count != null || params.frame_duration_ms != null) && params.output_format !== 'gif') ||
            (params.frame_count != null && (!Number.isInteger(params.frame_count) || params.frame_count < 2 || params.frame_count > 16)) ||
            (params.frame_duration_ms != null && (!Number.isSafeInteger(params.frame_duration_ms) || params.frame_duration_ms < 1))) {
            throw Error('GIF uses 2–16 frames and optional positive frame duration, without partial images, masks or compression.');
        }
        if (action === 'images.edit' && (params.markup != null || params.mask != null) &&
            (inputFile || (params.markup != null && params.mask != null) ||
                !validImageReference(params.markup ?? params.mask))) {
            throw Error('Use a local MarkupFile or one valid JSON image reference for markup or mask.');
        }
    }
    if (['live.create','live.audio'].includes(action)) checkLive(params);
    if (action === 'live.create' && (params.transport?.type !== 'webrtc' ||
        typeof params.transport.sdp !== 'string' || !params.transport.sdp.trim())) {
        throw Error('Use live.create with an explicit WebRTC SDP offer.');
    }
    if (params.session?.wake_policy != null || params.session?.idle_timeout_s != null) {
        if (action === 'live.audio') throw Error('Standby options require live.create with WebRTC.');
        if (action === 'live.create' && (params.session.wake_policy?.type !== 'speech' ||
            (params.session.idle_timeout_s != null && (!Number.isInteger(params.session.idle_timeout_s) ||
                params.session.idle_timeout_s < 5 || params.session.idle_timeout_s > 60)))) {
            throw Error('WebRTC standby uses wake_policy.type=speech and optional idle_timeout_s=5..60.');
        }
    }
    if(action==='audio.transcriptions.create'){
        checkTranscript(params);
        transcriptType(inputFile,inputMediaType);
        if(params.keywords!=null && (!Array.isArray(params.keywords)||!params.keywords.every(k=>visibleText(k)&&!/[<>\r\n]/.test(k))))
            throw Error('Use keywords without angle brackets or line breaks.');
    }
    if(action==='audio.speech.create' && /^gpt-realtime/.test(params.model))
        throw Error('Use the separate Realtime speech transport.');
    if(action==='realtime.translate')checkTranslation(params,inputFile,outputFile);
    if(action==='realtime.speech') {
        checkSpeechRequest(params);
        if(!['.pcm','.wav'].includes(path.extname(outputFile).toLowerCase())) throw Error('Realtime speech requires a new .pcm or .wav output file.');
    }
    if(action==='sessions.create' && params.environment?.environment_id!==undefined &&
        (params.environment.type!=='openai_hosted'||!identifier(params.environment.environment_id)))
        throw Error('Expected a named openai_hosted environment.');
    if (action === 'audio.speech.create' &&
        ((params.response_format !== undefined && !speechFormats.has(params.response_format)) ||
        (params.stream_format !== undefined && !['audio', 'sse'].includes(params.stream_format)))) {
        throw Error('Use a documented speech response_format and stream_format.');
    }
    if (action === 'embeddings.create') {
        const problem=embeddingInputIssue(params.input);
        if(problem)throw Error('Invalid embedding input: '+problem+'. Check the number of inputs and token IDs.');
    }
    if (action === 'embeddings.create' &&
        ((params.dimensions != null && (!Number.isSafeInteger(params.dimensions) || params.dimensions < 1)) ||
            (params.encoding_format != null && !['float', 'base64'].includes(params.encoding_format)))) {
        throw Error('Use positive integer embedding dimensions and a supported encoding.');
    }
    if (action === 'decisions.create' && (!modelIdentifier(params.model) ||
        !(typeof params.input === 'string' || Array.isArray(params.input)) ||
        !Array.isArray(params.questions) || params.questions.length < 1 || params.questions.length > 400 ||
        !params.questions.every(validDecisionQuestion))) {
        throw Error('Decisions requires model, input, and 1–400 typed questions with valid instructions, choices or score levels.');
    }
    checkRequestFields(action,params,Boolean(inputFile));
    const daybreak = prepareDaybreak(action, params);
    return { operation, streaming, responseStream, params, daybreak, inputCountRequest };
}

export function validDecisionQuestion(question) {
    if (!plainObject(question) || !['choice', 'predicate', 'score'].includes(question.type) ||
        (question.name !== undefined && typeof question.name !== 'string')) return false;
    const { instructions, choices, levels } = question;
    if (typeof instructions !== 'string' && !(Array.isArray(instructions) && instructions.length > 0 &&
        instructions.length <= 16384 && instructions.every(part => plainObject(part) && (
            (part.type === 'input_text' && typeof part.text === 'string') ||
            (part.type === 'input_image' && typeof part.image_url === 'string' && /^(?:data:|https?:\/\/)/i.test(part.image_url) &&
                (part.detail == null || conversationImageDetails.has(part.detail))) ||
            (part.type === 'input_json' && (plainObject(part.data) ||
                (Array.isArray(part.data) && part.data.every(plainObject)))))))) return false;
    const option = value => plainObject(value) && (value.description === undefined || typeof value.description === 'string');
    if (question.type === 'choice') {
        return Array.isArray(choices) && choices.length >= 2 && choices.length <= 255 &&
            choices.every(choice => option(choice) && ['string', 'boolean'].includes(typeof choice.value)) &&
            new Set(choices.map(choice => choice.value)).size === choices.length;
    }
    if (question.type === 'score') {
        return Array.isArray(levels) && levels.length >= 2 && levels.length <= 10 &&
            levels.every(level => option(level) && typeof level.label === 'string');
    }
    return true;
}

// Keep error headers scoped to one SDK dispatch, even if its body times out.
const transportObservation = new AsyncLocalStorage();
// The SDK may fail while obtaining credentials, before reaching the API.
// One operation can include several SDK calls, each with its own error headers.
const dispatchObservation = new AsyncLocalStorage();
function headersOf(headers) {
    const result = {};
    for (const key of metadataKeys) {
        const value = headers?.get?.(key);
        if (typeof value === 'string' && (/^[A-Za-z0-9._ :+/-]{1,200}$/.test(value) ||
            (key === 'retry-after' && /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)
                && Number.isFinite(Date.parse(value))))) result[key] = value;
    }
    return result;
}

function safeModel(value) { return modelIdentifier(value) ? value : undefined; }

function identifier(value) {
    return typeof value === 'string' && idPattern.test(value) ? value : undefined;
}

function safeToken(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,120}$/.test(value) ? value : undefined;
}

function errorDetails(error) {
    const message = [error?.message, error?.error?.message].filter(value => typeof value === 'string').join(' ');
    const missingScopes = [...new Set(message.match(/\bapi\.[a-z_]+\.(?:read|write)\b/g) ?? [])];
    return {
        category: safeToken(error?.name) ?? 'UnknownError',
        ...(Number.isInteger(error?.status) ? { httpStatus: error.status } : {}),
        apiCode: safeToken(error?.code), apiType: safeToken(error?.type),
        parameter: safeToken(error?.param),
        ...(missingScopes.length ? { mentionedScopes: missingScopes } : {}),
        headers: headersOf(error?.headers),
    };
}

function apiMessage(error, credential) {
    const message = error?.error?.message;
    if (!Number.isInteger(error?.status) || typeof message !== 'string') return undefined;
    const safeMessage = credential ? message.replaceAll(credential, '[redacted]') : message;
    return safeMessage.replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
        .replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 1200);
}

async function requireAvailable(destination) {
    try {
        await lstat(destination);
    } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
    }
    throw Error('Destination already exists.');
}

const outputConflict = () => Object.assign(Error('A destination already exists or aliases another output path.'),
    { code: 'output_paths_conflict' });

async function discardReservation(entry) {
    const original = entry.identity ??= await entry.file.stat({ bigint: true });
    await entry.file.close();
    const current = await lstat(entry.target, { bigint: true });
    if (!original.ino || original.ino !== current.ino || original.dev !== current.dev || current.size !== 0n) {
        throw Error('Could not confirm ownership of the empty output reservation.');
    }
    await unlink(entry.target);
    entry.removed = true;
}

async function preflightLocalOutputs(checkpointPath, eventFile, artifacts, warnings) {
    const reserved = [], leases = [];
    // Check every requested volume before creating the first reservation.
    if (process.platform === 'win32') {
        const parents = new Set([checkpointPath,eventFile,...artifacts].filter(Boolean).map(file=>{
            requireOrdinaryWindowsPath(file);
            return path.dirname(file);
        }));
        for (const parent of parents) await checkOutputVolume(parent);
    }
    async function release() {
        for (const lease of leases) {
            if (!await discardStagedArtifact(lease.file, lease.identity, lease.target)) {
                warnings.push({ resource: 'local-output', phase: 'reservation-cleanup', reservationName: path.basename(lease.file) });
            }
        }
    }
    try {
        for (const requested of [checkpointPath, eventFile]) {
            requireOrdinaryWindowsPath(requested);
            const target = requested;
            if (!target) { reserved.push(null); continue; }
            const file = await open(target, 'wx', 0o600);
            reserved.push({ target, file });
        }
        const parents = new Map(), destinations = new Set(), targets = new Map();
        for (const target of artifacts.filter(Boolean)) {
            requireOrdinaryWindowsPath(target);
            const admitted = await pinPublicationTarget(target);
            if (destinations.has(admitted.destination)) throw outputConflict();
            destinations.add(admitted.destination);
            targets.set(target, admitted);
            const name = path.basename(admitted.destination);
            const key = process.platform === 'linux' ? name : name.normalize('NFC').toLowerCase();
            const file = path.join(admitted.parent, '.legatus-reservation-' + createHash('sha256').update(key).digest('hex'));
            const handle = await openStagedArtifact(file, 'wx', admitted).catch(error => {
                if (error.code === 'EEXIST') throw Object.assign(Error('Output is reserved by another or interrupted invocation. Check the original operation and reservation before trying again.'), { code: 'output_paths_conflict' });
                throw error;
            });
            try { leases.push({ file, identity: await handle.stat({ bigint: true }), target: admitted }); }
            finally { await handle.close(); }
            try {
                await lstat(target);
                throw outputConflict();
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
            // The sole multi-artifact route supplies distinct fixed filenames.
            parents.set(admitted.parent, admitted);
        }
        for (const admitted of parents.values()) {
            const probe = path.join(admitted.parent, '.legatus-probe-' + randomUUID());
            const file = await openStagedArtifact(probe, 'wx', admitted);
            try {
                const identity = await file.stat({ bigint: true });
                await file.close();
                if (identity.size !== 0n || !await discardStagedArtifact(probe, identity, admitted)) {
                    throw Error('Could not confirm cleanup of the empty output probe.');
                }
            } catch (error) {
                await file.close().catch(() => {});
                warnings.push({ resource: 'local-output', phase: 'probe-cleanup', probeName: path.basename(probe), ...errorDetails(error) });
                throw error;
            }
        }
        return [reserved[0]?.file, reserved[1]?.file, targets, release];
    } catch (error) {
        await release();
        for (const entry of reserved.filter(entry => entry && !entry.removed)) {
            try { await discardReservation(entry); }
            catch (cleanup) {
                await entry.file.close().catch(() => {});
                if (cleanup.code !== 'ENOENT') warnings.push({ resource: 'local-output', phase: 'rollback', ...errorDetails(cleanup) });
            }
        }
        if (error.code === 'EEXIST') throw outputConflict();
        throw error;
    }
}

function speechOutput(response, params) {
    const media = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (params.stream_format === 'sse') {
        if (media !== 'text/event-stream') throw Error('Expected an SSE speech event stream.');
        return { kind: 'speech-events', format: 'sse' };
    }
    if (media && !media.startsWith('audio/') && media !== 'application/octet-stream' &&
        !(params.response_format === 'opus' && media === 'application/ogg')) {
        throw Error('Expected audio bytes for the requested speech format.');
    }
    return { kind: 'speech-audio', format: params.response_format ?? 'mp3' };
}

async function saveDownload(response, destination, signal, { speech, recording, target, skillZip, expectedDigest, expectedBytes } = {}) {
    if (response.status !== 200 || response.headers.has('content-range'))
        throw Object.assign(Error('Expected a complete HTTP 200 download.'), {code:'unexpected_http_representation'});
    if (!response.body) throw Error('API returned no downloadable body.');
    if (target) await checkPublicationTarget(target);
    else target = await pinPublicationTarget(destination);
    const temporary = path.join(target.parent, '.legatus-part-' + randomUUID());
    const file = await openStagedArtifact(temporary, speech || recording || skillZip ? 'wx+' : 'wx', target);
    const checksum = createHash('sha256');
    let bytes = 0, media, staged, archive;
    try {
        try {
            staged = await file.stat({ bigint: true });
            for await (const chunk of Readable.fromWeb(response.body, { signal })) {
                bytes += chunk.length;
                if (bytes > maxDownloadBytes) throw Error('File exceeded the 1 GiB local download budget.');
                checksum.update(chunk);
                await file.writeFile(chunk);
            }
            const declaredLength = response.headers.get('content-length');
            if (!response.headers.has('content-encoding') && /^\d+$/.test(declaredLength ?? '') &&
                bytes !== Number(declaredLength)) throw Error('Downloaded file length does not match the HTTP response.');
            if (skillZip) archive = await inspectSkillZip(file, bytes, signal, maxDownloadBytes);
            if (speech) media = { ...speech, ...await verifySpeech(file, speech.format, bytes, signal) };
            if (recording) {
                const wave = await verifyWave(file, bytes, signal);
                if (wave.channels !== 2) throw Error('Expected a stereo WAV recording.');
                media = { kind: 'live-recording', format: 'wav', ...wave };
            }
            await file.sync();
        } finally {
            await file.close();
        }
        const sha256 = checksum.digest('hex');
        if(expectedBytes!==undefined&&expectedBytes!==bytes)throw Error('Artifact byte count mismatch.');
        if(expectedDigest && expectedDigest!==sha256) throw Error(skillZip?'Skill version SHA-256 mismatch.':'Artifact SHA-256 mismatch.');
        const publication = await publishFile(temporary, destination, { expectedBytes: bytes, expectedSha256: sha256, signal, target });
        return { path: destination, bytes, sha256, publication, ...(archive ? { archive } : {}), ...(media ? { media } : {}) };
    } finally {
        await discardStagedArtifact(temporary, staged, target);
    }
}

async function saveImage(result, format, destination, signal, SaxesParser, target, evidence) {
    const encoded = result.data.length === 1 && result.data[0].b64_json;
    if (!base64Length(encoded) ||
        (result.output_format != null && result.output_format !== format)) {
        throw Error('Expected one base64 image in the selected format.');
    }
    const bytes = Buffer.from(encoded, 'base64');
    const details = verifyImageStructure(bytes, format, SaxesParser);
    const size = imageSizeEvidence(details, evidence.requestedSize, result.size);
    evidence.sizes = [size];
    if (size.state === 'mismatch') throw Error('Image canvas does not match the requested or reported size.');
    return { ...await saveDownload(new Response(bytes), destination, signal, { target }),
        format, validation: format === 'svg' ? 'well-formed-svg-xml' : 'raster-container-structure', ...details };
}

function assertRepresentation(response, statuses = [200]) {
    if (!statuses.includes(response.status) || response.headers.has('content-range'))
        throw Object.assign(Error('Expected a complete HTTP representation with status ' + statuses.join(' or ') + '.'),
            {code:'unexpected_http_representation'});
}

function recordResponseScope(receipt, request, response) {
    observeStorage(receipt,response);
    if(observeHistory(receipt,request,response,responseCreates.has(receipt.action)) || receipt.storeVerification==='conflicting') process.exitCode=1;
}

async function readJsonResponse(response, allowEmpty = false) {
    if (!response.body && allowEmpty) return null;
    const json = jsonMedia.test(response.headers.get('content-type') ?? '');
    if (!response.body || (!json && !allowEmpty)) {
        throw Error('Expected an API JSON response.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of Readable.fromWeb(response.body)) {
        if (chunk.length && !json) throw Error('Expected an empty acknowledgement or API JSON.');
        size += chunk.length;
        if (size > maxResponseBytes) throw Error('API JSON exceeded the 64 MiB local output budget.');
        chunks.push(chunk);
    }
    if (!size && allowEmpty) return null;
    if (!size) throw Error('Expected a nonempty API JSON response.');
    const data = parseApiJson(Buffer.concat(chunks, size), { preserveNumbers: true });
    if (data === null) throw Error('Expected API response data.');
    return data;
}

// The polling GET owns retries here. Creation, recovery and SDK retries stay separate.
async function readBatchWithBackoff(client,id,options,record,observeDispatch,observeHttp,receipt) {
    for (let attempt=0;;attempt++) {
        options.signal.throwIfAborted();
        observeDispatch('attempted');
        try {
            const transport={};
            const response = await transportObservation.run(transport,()=>client.batches.retrieve(id,options).asResponse())
                .catch(error=>{
                    if (transport.failure && !Number.isInteger(error?.status)) receipt.httpErrorObservation=transport.failure;
                    throw error;
                });
            observeDispatch('response-received');
            observeHttp({ httpStatus: response.status, headers: headersOf(response.headers) }, 'response-observation');
            return response;
        }
        catch (error) {
            const details = errorDetails(error);
            const {httpStatus,apiCode,apiType,headers}=details;
            let observedAt;
            if (httpStatus) {
                observeDispatch('response-received');
                observedAt = observeHttp(details, 'failure-observation');
            }
            const veto=(headers['x-should-retry']??receipt.httpErrorObservation?.headers['x-should-retry'])?.toLowerCase();
            if (veto==='false') {
                receipt.retryStopped='server-veto';
                throw error;
            }
            const billing = billingFailure(apiCode, apiType);
            const throttle = classifyOpenAiFailure(details) === 'rate-limit';
            if (billing || options.signal.aborted || attempt>=2 || !(throttle || [408,425,500,502,503,504].includes(httpStatus))) throw error;
            const after=headers['retry-after'];
            const millis=headers['retry-after-ms'];
            // Some transports send fractional seconds. Date.parse accepts
            // numeric strings as dates, which can quietly erase the delay.
            const numeric = v => typeof v === 'string' && /^(?:\d+\.?\d*|\.\d+)$/.test(v);
            const standard=numeric(after) ? Math.ceil(Number(after)*1000) :
                after?.endsWith(' GMT') ? Date.parse(after)-Date.now() : NaN;
            const extension=numeric(millis) ? Math.ceil(Number(millis)) : NaN;
            const suggested=Math.max(0, ...[standard, extension].filter(value => !Number.isNaN(value)));
            if (suggested===Infinity) throw error;
            const minimum=Number.isFinite(suggested) ? Math.max(0,suggested) : 0;
            if (minimum>=2_147_480_000) throw error;
            const waitMs=Math.max(minimum,250*2**attempt)+randomInt(0,151);
            await record('batch_read_backoff',{httpStatus,apiCode,headers,waitMs,
                headerObservedAt:observedAt,headerScope:'retry-observation'});
            await delay(waitMs,undefined,{signal:options.signal});
        }
    }
}

function batchDestinations(outputDirectory) {
    return ['output', 'error'].map(name => ({
        name, path: outputDirectory && outputDirectory + path.sep + name + '.jsonl',
    }));
}

async function waitForBatch(client, invocation, options, receipt, record, observeDispatch, warnings, targets) {
    const { id, outputDirectory } = invocation;
    const destinations = batchDestinations(outputDirectory);
    if (outputDirectory) for (const file of destinations) await requireAvailable(file.path);
    let batch;
    for (;;) {
        const response = await readBatchWithBackoff(client,id,options,record, state => {
            observeDispatch(state);
            if (state === 'attempted') {
                for (const key of ['httpStatus', 'headers', 'headerObservedAt', 'headerScope', 'batchReadError']) delete receipt[key];
            }
        }, (details, headerScope) => {
            const { httpStatus, headers, apiCode, apiType } = details;
            Object.assign(receipt, { httpStatus, headers, headerScope, headerObservedAt: new Date().toISOString() });
            if (headerScope === 'failure-observation') receipt.batchReadError = { apiCode, apiType };
            return receipt.headerObservedAt;
        },receipt);
        assertRepresentation(response);
        batch = await readJsonResponse(response);
        if (batch?.id !== id || batch.object !== 'batch' || batch.error != null || !safeToken(batch.status)) {
            throw Error('Expected the requested Batch object and its status.');
        }
        for (const key of ['resourceStatus', 'observedResourceStatus', 'resourceStatusClassification']) delete receipt[key];
        Object.assign(receipt, safeState(batch));
        await record('batch_observed', { outputFileId: identifier(batch.output_file_id),
            errorFileId: identifier(batch.error_file_id) });
        if (batchPending.has(batch.status) && (batchCountIssue(batch) || batchEvidenceIssue(batch))) {
            recordBatchCountVerification(receipt, [batch]);
            return { batch, files: [], artifactsCollected: outputDirectory ? false : null, outcome: 'review-required' };
        }
        if (!batchPending.has(batch.status)) break;
        await delay((invocation.pollSeconds || 10) * 1000, undefined, { signal: options.signal });
    }
    const files = [];
    if (!batchTerminal.has(batch.status)) return { batch, files, artifactsCollected: outputDirectory ? false : null, outcome: 'unconfirmed' };
    recordBatchCountVerification(receipt, [batch], batch.status === 'completed');
    const verificationIssue = receipt.batchEvidenceVerification?.reason;
    if (verificationIssue === 'conflicting-file-identities') {
        return { batch, files, artifactsCollected: outputDirectory ? false : null, outcome: 'review-required',
            verificationIssue, artifactVerification: { state: verificationIssue } };
    }
    for (const file of destinations) {
        const suppliedId = batch[file.name + '_file_id'];
        if (!file.path || suppliedId == null) continue;
        const fileId = identifier(suppliedId);
        if (!fileId || !/^file[-_][A-Za-z0-9_-]+$/.test(fileId)) {
            files.push({ type: file.name, error: { category: 'invalid_batch_file_id' } });
            continue;
        }
        let descriptor;
        try {
            options.signal.throwIfAborted();
            const response = await client.files.content(fileId, options).asResponse();
            const saved = await saveDownload(response, file.path, options.signal, { target: targets.get(file.path) });
            descriptor = { ...saved, type: file.name, fileId, headers: headersOf(response.headers) };
            if (file.name === 'output' && batch.request_counts?.completed > 0 && saved.bytes === 0) {
                descriptor.error = { category: 'empty_output_for_completed_requests' };
            }
        } catch (error) {
            descriptor = { type: file.name, fileId, error: errorDetails(error),
                ...(error.publication ? { publication: error.publication } : {}) };
        }
        files.push(descriptor);
        if (!descriptor.error) {
            try { await record('downloaded', { fileId, fileType: file.name, bytes: descriptor.bytes }); }
            catch (error) { descriptor.checkpointError = errorDetails(error); }
        }
    }
    const counts = batch.request_counts;
    let artifactVerification = { state: 'not-requested' };
    if (outputDirectory && invocation.verifyInputIds) {
        const inputId = batch.input_file_id;
        let staging;
        let inputPath;
        try {
            if (typeof inputId !== 'string' || !/^file[-_][A-Za-z0-9_-]+$/.test(inputId)) throw Error('Missing input identity.');
            staging = await mkdtemp(path.join(tmpdir(), '.legatus-batch-input-'));
            inputPath = path.join(staging, 'input.jsonl');
            options.signal.throwIfAborted();
            const response = await client.files.content(inputId, options).asResponse();
            const input = await saveDownload(response, inputPath, options.signal);
            artifactVerification = await verifyBatchArtifacts(batch, files, options.signal, { ...input, fileId: inputId });
        } catch (error) {
            artifactVerification = { state: options.signal.aborted ? 'deadline' : 'input-unavailable', inputIdsCompared: false,
                inputError: { fileId: identifier(inputId), ...errorDetails(error) } };
        } finally {
            for (const [phase, target, remove] of [['unlink', inputPath, unlink], ['rmdir', staging, rmdir]]) {
                if (!target) continue;
                try { await remove(target); }
                catch (error) {
                    if (error.code !== 'ENOENT') warnings.push({ resource: 'batch-input-staging', phase, ...errorDetails(error), code: safeToken(error.code) });
                }
            }
        }
    } else if (outputDirectory) {
        artifactVerification = await verifyBatchArtifacts(batch, files, options.signal);
    }
    const verified = ['counts-verified', 'input-ids-verified'].includes(artifactVerification.state);
    const observed = artifactVerification.observed ?? {};
    const responseCompletion = artifactVerification.outputIssues?.length ? 'review-required' :
        verified && observed.verifiedResponseOutputs > 0 && !observed.unassessedResponseOutputs &&
            !observed.unboundResponseOutputs && !observed.referenceResponseOutputs ? 'verified' : 'not-assessed';
    const clean = !verificationIssue && batch.status === 'completed' && !batchCountIssue(batch, true) && counts.total > 0 &&
        counts.completed === counts.total && counts.failed === 0 &&
        (!outputDirectory || verified && responseCompletion !== 'review-required');
    const artifactsCollected = outputDirectory ? files.length > 0 && !files.some(file => file.error) && verified : null;
    const recovery = !verificationIssue && batch.status === 'expired' && outputDirectory ? {
        action: 'batch.plan',
        guidance: 'Compare the downloaded originals against the input and recover only explicitly expired requests.'
    } : undefined;
    return { batch, files, artifactsCollected, artifactVerification, ...(verificationIssue && { verificationIssue }),
        responseCompletion, contentVerification: { state: 'not-assessed', scope: 'task-specific',
            ...(clean && batch.endpoint === '/v1/responses' ? { availableCheck: 'batch.check' } : {}) },
        recovery, outcome: clean ? 'completed' : 'review-required' };
}

function safeState(data) {
    const recognized = data?.object === 'response' ? responseStatuses.has(data.status) :
        data?.object === 'batch' ? batchPending.has(data.status) || batchTerminal.has(data.status) :
        data?.object === 'file' ? ['uploaded','processed','error'].includes(data.status) : true;
    if (!recognized && safeToken(data.status)) {
        return { resourceId: identifier(data.id), observedResourceStatus: data.status, resourceStatusClassification: 'unknown' };
    }
    return { resourceId: identifier(data?.id), resourceStatus: safeToken(data?.status) };
}
const responseStatuses = new Set(['completed', 'failed', 'in_progress', 'cancelled', 'queued', 'incomplete']);

function tokenPagination(hasMore, token, requestedToken) {
    if (!hasMore) return { state: 'complete', hasMore: false };
    if (typeof token !== 'string' || !token.trim()) return { state: 'cursor-unavailable', hasMore: true };
    if (token === requestedToken) return { state: 'cursor-stalled', hasMore: true };
    return { state: 'next-page-available', hasMore: true, nextPage: token };
}

function pageLimitConflict(page, limit) {
    if (!Number.isSafeInteger(limit) || limit < 1 || page.data.length <= limit) return;
    process.exitCode = 1;
    const ids = page.data.map(row => row?.id).filter(identifier);
    const also = new Set(ids).size < ids.length ? ['duplicate-id'] : [];
    return { state: 'unverified', reason: 'page-limit', requestedLimit: limit, ...(also.length ? {also} : {}),
        returnedCount: page.data.length, hasMore: page.has_more };
}

function absoluteWorkspacePath(value) {
    return typeof value === 'string' && value.startsWith('/') && !value.includes('\0') &&
        !value.split('/').some(part => part === '.' || part === '..');
}

function verifyAnchors(page, params) {
    const ids = page.data.map(item => item.id);
    const known = ids.filter(identifier);
    const unique = new Set(known);
    if (unique.size !== known.length || [params.after, params.before].some(anchor => unique.has(anchor)) ||
        [['first_id', ids[0]], ['last_id', ids.at(-1)]].some(([field, expected]) =>
            page[field] != null && (!identifier(page[field]) || page[field] !== expected))) {
        throw Error('API page contains a conflicting resource ID or cursor.');
    }
    if (page.has_more !== undefined) return tokenPagination(page.has_more, identifier(ids.at(-1)), params.after);
}

const probability = value => Number.isFinite(value) && value >= 0 && value <= 1;
const duration = value => Number.isFinite(value) && value >= 0;
const interval = value => plainObject(value) && duration(value.start) && duration(value.end) && value.end >= value.start;

function verifyDistribution(entries, expected, sameLabel) {
    if (!Array.isArray(entries) || entries.length !== expected.length) return false;
    const values = new Set(expected);
    let total = 0;
    for (const entry of entries) {
        if (!plainObject(entry) || !values.delete(entry.value) || !probability(entry.probability) || !sameLabel(entry)) return false;
        total += entry.probability;
    }
    return Math.abs(total - 1) <= entries.length * 1e-5;
}

function conversationContent(part, functionOutput = false) {
    if (!plainObject(part)) return false;
    const { type, detail, file_id: fileId } = part;
    if (type === 'input_file') return (fileId == null || Boolean(identifier(fileId))) &&
        (detail === undefined || conversationFileDetails.has(detail)) &&
        ['file_data', 'file_url', 'filename'].every(field => part[field] === undefined ||
            (typeof part[field] === 'string' && part[field].trim().length > 0)) &&
        (part.file_url === undefined || URL.canParse(part.file_url)) &&
        Boolean(fileId || part.file_data || part.file_url);
    if (type === 'input_image' || (!functionOutput && type === 'computer_screenshot')) {
        const imageUrl = part.image_url;
        return (fileId == null || Boolean(identifier(fileId))) &&
            (imageUrl == null || (typeof imageUrl === 'string' && URL.canParse(imageUrl))) &&
            (detail === undefined || conversationImageDetails.has(detail)) && Boolean(fileId || imageUrl);
    }
    if (type === 'refusal') return !functionOutput && typeof part.refusal === 'string';
    return (functionOutput ? type === 'input_text' : conversationTextTypes.has(type)) && typeof part.text === 'string';
}

function validConversationItem(item, parent) {
    if (!plainObject(item) || !safeToken(item.type) || (item.id != null && !identifier(item.id)) ||
        (item.conversation_id != null && item.conversation_id !== parent)) return false;
    if (item.type === 'message') {
        return Boolean(identifier(item.id) && conversationRoles.has(item.role) && messageStatuses.has(item.status) &&
            (item.phase == null || ['commentary', 'final_answer'].includes(item.phase)) &&
            Array.isArray(item.content) && item.content.every(part => conversationContent(part)));
    }
    if (item.type === 'function_call') {
        return Boolean(identifier(item.id) && identifier(item.call_id) && identifier(item.name) &&
            messageStatuses.has(item.status) && typeof item.arguments === 'string');
    }
    if (item.type === 'function_call_output') {
        return Boolean(identifier(item.id) && (item.call_id === undefined || identifier(item.call_id)) &&
            messageStatuses.has(item.status) && (typeof item.output === 'string' ||
                (Array.isArray(item.output) && item.output.every(part => conversationContent(part, true)))));
    }
    return true;
}

function isConversationText(part) {
    return typeof part?.text === 'string' && (part.type == null || conversationTextTypes.has(part.type));
}

function conversationText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content) && content.every(isConversationText)) return content.map(part => part.text).join('');
}

function attachmentSources(part) {
    const sources = new Map();
    if (identifier(part.file_id)) sources.set('file_id', part.file_id);
    for (const key of ['file_data', 'file_url', 'image_url']) {
        const value = part[key];
        if (typeof value !== 'string') continue;
        const comma = value.indexOf(',');
        const dataUrl = /^data:/i.test(value);
        if (key === 'file_data' || dataUrl) {
            const payload = dataUrl && comma >= 0 && /;base64$/i.test(value.slice(0, comma)) ? value.slice(comma + 1) : value;
            if (dataUrl && comma > 5) {
                const mime = value.slice(5,comma).split(';')[0].trim().toLowerCase();
                if (mime) sources.set('mime',mime);
            }
            if (base64Length(payload)) {
                const canonical = payload.replace(/=+$/, '');
                if (sources.has('inline') && sources.get('inline') !== canonical) return null;
                sources.set('inline', canonical);
            } else sources.set('unverified-' + key, value);
        } else if (URL.canParse(value)) sources.set(key, new URL(value).href);
    }
    return sources;
}

function compareAttachment(input, output) {
    const sent = attachmentSources(input), received = attachmentSources(output);
    if (!sent || !received) return 'mismatch';
    let shared = false;
    for (const [key, value] of sent) {
        if (!received.has(key)) continue;
        if (received.get(key) !== value) return 'mismatch';
        if (key !== 'mime' && !key.startsWith('unverified-')) shared = true;
    }
    const fields = ['detail', 'filename'].filter(field => input[field] != null);
    if (fields.some(field => output[field] != null && !isDeepStrictEqual(input[field], output[field]))) return 'mismatch';
    return shared && fields.every(field => output[field] != null) ? 'verified' : 'partial';
}

function matchConversationItems(submitted, returned) {
    if (submitted.length !== returned.length) return 'mismatch';
    // The API caps each write at 20 items. Prefer a full match before allowing partial evidence.
    const matrix = submitted.map(item => returned.map(candidate => compareConversationInput(item, candidate)));
    function canMatch(allowPartial) {
        const owner = Array(returned.length).fill(-1);
        function assign(row, seen) {
            for (const [column, status] of matrix[row].entries()) {
                if (seen.has(column) || status === 'mismatch' || (!allowPartial && status !== 'verified')) continue;
                seen.add(column);
                if (owner[column] === -1 || assign(owner[column], seen)) {
                    owner[column] = row;
                    return true;
                }
            }
            return false;
        }
        return matrix.every((_, index) => assign(index, new Set()));
    }
    if (canMatch(false)) return 'verified';
    return canMatch(true) ? 'partial' : 'mismatch';
}

function citationLocations(parts) {
    let offset=0, points=0;
    const locations=[];
    for (const p of parts) {
        if (!p.text.isWellFormed() || (p.annotations !== undefined && !validAnnotations(p))) return null;
        for (const a of p.annotations ?? []) {
            if (!plainObject(a)) return null;
            const loc={...a};
            for (const k of ['index','start_index','end_index']) {
                if (!Object.hasOwn(a,k)) continue;
                loc[k]+=a.type==='url_citation' ? points : offset;
            }
            locations.push(loc);
        }
        offset+=p.text.length;
        points+=pointCount(p.text);
    }
    return locations;
}
function compareConversationContent(input, output) {
    const text = conversationText(input);
    if (text !== undefined) {
        if (text !== conversationText(output)) return 'mismatch';
        if (Array.isArray(input) && Array.isArray(output)) {
            const left=citationLocations(input), right=citationLocations(output);
            if (!left || !right || !isDeepStrictEqual(left, right)) return 'mismatch';
            const runs = parts => {
                const groups = [];
                for (const p of parts) {
                    const last = groups.at(-1);
                    if (last && last.type === p.type) last.text += p.text;
                    else groups.push({ type:p.type, text:p.text });
                }
                return groups;
            };
            const before = runs(input), after = runs(output);
            if (JSON.stringify(before) !== JSON.stringify(after)) {
                if ([...before,...after].some(p => p.type == null)) return 'partial';
                return 'mismatch';
            }
        }
        return 'verified';
    }
    if (!Array.isArray(input) || !Array.isArray(output) || input.length !== output.length) return 'mismatch';
    let verification = 'verified';
    for (const [index, part] of input.entries()) {
        const received = output[index];
        if (!plainObject(part) || !plainObject(received)) return 'mismatch';
        if (isConversationText(part)) {
            if (!isDeepStrictEqual(part.annotations??[], received.annotations??[])) return 'mismatch';
            if (part.text !== received.text || (part.type && received.type && part.type !== received.type)) return 'mismatch';
        } else {
            if (part.type !== received.type) return 'mismatch';
            if (part.type === 'refusal') {
                if (part.refusal !== received.refusal) return 'mismatch';
            } else {
                const match = compareAttachment(part, received);
                if (match === 'mismatch') return match;
                if (match === 'partial') verification = match;
            }
        }
    }
    return verification;
}

function compareConversationInput(input, output) {
    if (!plainObject(input)) return 'mismatch';
    if (input.type === 'item_reference' || (input.type == null && input.role == null && input.id != null)) {
        return identifier(input.id) && input.id === output.id ? 'verified' : 'mismatch';
    }
    const type = input.type ?? (typeof input.role === 'string' ? 'message' : undefined);
    if (input.status != null && output.status != null && input.status !== output.status) return 'mismatch';
    const missingStatus = input.status != null && output.status == null;
    if (type !== output.type || (input.id != null && input.id !== output.id)) return 'mismatch';
    if (type === 'message') {
        if (input.role !== output.role || (input.phase != null && output.phase != null && output.phase !== input.phase)) {
            return 'mismatch';
        }
        const content = compareConversationContent(input.content, output.content);
        return content === 'verified' && (missingStatus || input.phase != null && output.phase == null) ? 'partial' : content;
    }
    if (input.call_id != null && input.call_id !== output.call_id) return 'mismatch';
    if (!['function_call', 'function_call_output'].includes(type)) return 'partial';
    const fields = ['name', 'namespace','caller','async'].filter(field => input[field] != null);
    if (fields.some(field => output[field] != null && !isDeepStrictEqual(input[field], output[field]))) return 'mismatch';
    const content = type === 'function_call'
        ? compareJsonArguments(input.arguments, output.arguments)
        : compareConversationContent(input.output, output.output);
    return content === 'verified' && (missingStatus || fields.some(field => output[field] == null)) ? 'partial' : content;
}

function describeConversationVerification(receipt, items, partial = false) {
    const uncheckedTypes = [...new Set(items.map(item => item.type))].filter(
        type => !['message', 'function_call', 'function_call_output'].includes(type));
    const outputsWithoutCallId = items.filter(item => item.type === 'function_call_output' && item.call_id === undefined).length;
    const uncheckedArguments = items.filter(item => item.type === 'function_call' &&
        compareJsonArguments(item.arguments, item.arguments) === 'partial').length;
    let uncheckedAttachments = 0;
    for (const item of items) {
        const content = item.type === 'message' ? item.content : item.type === 'function_call_output' ? item.output : undefined;
        if (!Array.isArray(content)) continue;
        for (const part of content) {
            if (!['input_file', 'input_image', 'computer_screenshot'].includes(part.type)) continue;
            const sources = attachmentSources(part);
            if (!sources || [...sources.keys()].some(key => key.startsWith('unverified-'))) uncheckedAttachments++;
        }
    }
    receipt.conversationItems = { verification: partial || uncheckedTypes.length || outputsWithoutCallId || uncheckedArguments ||
        uncheckedAttachments ? 'partial' : 'verified',
        ...(partial ? { correlation: 'partial' } : {}), ...(uncheckedArguments ? { uncheckedArguments } : {}),
        ...(uncheckedAttachments ? { uncheckedAttachments } : {}),
        ...(uncheckedTypes.length ? { uncheckedTypes } : {}), ...(outputsWithoutCallId ? { outputsWithoutCallId } : {}) };
}

export function decisionMatches(params,result){
    return result.answers.every((answer, index) => {
            const question = params.questions[index];
            if (!answer || (question.name ?? null) !== (answer.name ?? null)) return false;
            if (answer.type === 'refusal') return true;
            if (answer.type !== question.type) return false;
            if (answer.type === 'predicate') return probability(answer.probability);
            if (!Number.isFinite(answer.confidence) || !Array.isArray(answer.probabilities)) return false;
            if (answer.type === 'score') {
                const levels = question.levels;
                if (!Array.isArray(levels) || !levels.length || !Number.isFinite(answer.score) ||
                    answer.score < 0 || answer.score > levels.length - 1) return false;
                if (!answer.probabilities.length) return true;
                if (!verifyDistribution(answer.probabilities, levels.map((_, index) => index),
                    entry => entry.label === levels[entry.value]?.label)) return false;
                const mean = answer.probabilities.reduce((sum, entry) => sum + entry.value * entry.probability, 0);
                return Math.abs(answer.score - mean) <= levels.length ** 2 * 1e-5;
            }
            return ['string', 'boolean'].includes(typeof answer.choice) &&
                (!Array.isArray(question.choices) || (question.choices.some(choice => choice.value === answer.choice) &&
                    (!answer.probabilities.length || verifyDistribution(answer.probabilities,
                        question.choices.map(choice => choice.value), () => true))));
        });
}

export function provenanceIssue(data, mediaType) {
    if (data?.object !== 'content_provenance_check' || !Number.isSafeInteger(data.created_at) ||
        data.created_at < 0 || !Array.isArray(data.results) || !data.results.length) return 'provenance-envelope';
    const expected = mediaType?.startsWith('image/') ? ['c2pa', 'synthid'] :
        mediaType?.startsWith('audio/') ? ['synthid'] : mediaType === 'application/pdf' ? ['c2pa'] : undefined;
    const seen = new Set();
    for (const row of data.results) {
        if (!plainObject(row) || !['c2pa', 'synthid'].includes(row.type) || seen.has(row.type) ||
            !['detected', 'not_detected'].includes(row.outcome) || (row.model !== null && typeof row.model !== 'string') ||
            (row.generated_at !== null && !Number.isFinite(parseZonedTime(row.generated_at)))) return 'provenance-result';
        if (row.type === 'c2pa' && (!['trusted', 'valid', 'invalid', 'not_present'].includes(row.validation_state) ||
            (row.issuer !== null && typeof row.issuer !== 'string') ||
            (row.outcome === 'detected' && !(row.validation_state === 'trusted' ||
                (mediaType !== 'application/pdf' && row.validation_state === 'valid'))))) return 'c2pa-validation';
        seen.add(row.type);
    }
    if (expected && (seen.size !== expected.length || expected.some(type => !seen.has(type)))) return 'provenance-signal-coverage';
}

const exactCount = value => Number.isSafeInteger(value) && value >= 0;
const finiteJsonNumber = value => Number.isFinite(value) ||
    (JSON.isRawJSON(value) && Number.isFinite(Number(value.rawJSON)));

function matchesReportedFilter(actual, selection) {
    return actual == null || !Array.isArray(selection) || !selection.length || selection.includes(actual);
}

function modelIdentityObservation(requested, reported) {
    if (requested != null && !safeModel(requested)) return { state: 'invalid-request' };
    if (reported != null && !safeModel(reported)) return { ...(requested ? {requested} : {}), state: 'invalid-report' };
    if (!requested) return;
    return { requested, ...(reported ? { reported } : {}),
        state: !reported ? 'not-reported' : requested === reported ? 'exact' : 'different-identifier' };
}

function adminMetricIssue(action, row, params) {
    if (!plainObject(row)) return 'metric-shape';
    if (row.project_id != null && (!identifier(row.project_id) ||
        !matchesReportedFilter(row.project_id, params.project_ids))) return 'project-filter';
    if (action === 'admin.usage.costs') {
        const amount = row.amount;
        if(row.api_source!=null && params.api_source!=null && row.api_source!==params.api_source) return 'api-source-filter';
        if(row.model_family!=null && params.model_families!=null &&
            ![params.model_families].flat().includes(row.model_family))return 'family-filter';
        if(row.list_amount!=null && (!finiteJsonNumber(row.list_amount.value)||!amount?.currency||
            row.list_amount.currency!==amount.currency)) return 'list-amount';
        if (!matchesReportedFilter(row.line_item, params.line_items)) return 'line-item-filter';
        if (!(row.object === 'organization.costs.result' &&
            (amount === undefined || (plainObject(amount) &&
                (amount.value === undefined || finiteJsonNumber(amount.value)) &&
                (amount.currency === undefined || typeof amount.currency === 'string' && /^[a-z]{3}$/.test(amount.currency)))) &&
            (row.quantity == null || finiteJsonNumber(row.quantity)) &&
            (row.quantity_unit == null || safeToken(row.quantity_unit)))) return 'cost-metric';
        return;
    }
    for (const [field, selection] of [['model', params.models], ['user_id', params.user_ids], ['api_key_id', params.api_key_ids]]) {
        if (!matchesReportedFilter(row[field], selection)) return field + '-filter';
    }
    if (row.batch != null && (typeof row.batch !== 'boolean' ||
        (typeof params.batch === 'boolean' && row.batch !== params.batch))) return 'batch-filter';
    const metric = action.slice('admin.usage.'.length);
    if (Object.hasOwn(usageMetrics,metric)) {
        const label = metric.replace('_search_calls','_searches');
        if (row.object !== 'organization.usage.'+label+'.result' ||
            usageMetrics[metric].some(field => row[field]<0 || !(field==='seconds'
                ? Number.isFinite(row[field]) : Number.isSafeInteger(row[field])))) return 'usage-metric';
        return;
    }
    const cacheWrites = row.input_cache_write_tokens;
    // Reported retention buckets are disjoint subsets. Older rows may omit a subset.
    const shortWrites = row.input_cache_write_30m_tokens ?? 0;
    const longWrites = row.input_cache_write_12h_tokens ?? 0;
    if (row.object !== 'organization.usage.completions.result' ||
        ['input_tokens', 'output_tokens', 'num_model_requests'].some(field => !exactCount(row[field])) ||
        Object.entries(row).some(([field, value]) => /^(?:input|output|scale_tier)_.*_tokens$/.test(field) &&
            value != null && !exactCount(value))) return 'usage-metric';
    if (cacheWrites != null && shortWrites > cacheWrites - longWrites) return 'cache-write-subtotal';
    const uncached = row.input_tokens - (row.input_cached_tokens ?? 0);
    if (uncached < 0 || (cacheWrites != null ? cacheWrites > uncached : shortWrites > uncached - longWrites)) {
        return 'cache-read-write-total';
    }
    // The uncached remainder excludes cache writes, even when only their retention subtotals are reported.
    const uncachedRemainder = row.input_uncached_tokens;
    const subtotal = prefix => ['audio','text','image'].reduce((sum,k) => sum + (row[prefix+k+'_tokens'] ?? 0),0);
    if (subtotal('input_cached_') > (row.input_cached_tokens ?? row.input_tokens) ||
        subtotal('output_') > row.output_tokens ||
        subtotal('input_') > (uncachedRemainder ?? row.input_tokens) ||
        Math.max(uncachedRemainder ?? 0, subtotal('input_')) +
        Math.max(row.input_cached_tokens ?? 0, subtotal('input_cached_')) +
        (cacheWrites ?? shortWrites + longWrites) > row.input_tokens) return 'modality-subtotal';
    const available = uncached - (cacheWrites ?? shortWrites + longWrites);
    if (uncachedRemainder != null && (uncachedRemainder > available ||
        (row.input_cached_tokens != null && cacheWrites != null && uncachedRemainder !== available))) {
        return 'uncached-input-total';
    }
}

function vectorStoreIssue(store) {
    const counts = store.file_counts;
    if (!plainObject(counts)) return 'file-counts-unavailable';
    const { in_progress: pending, completed, failed, cancelled, total } = counts;
    const parts = [pending, completed, failed, cancelled];
    if ([...parts, total].some(count => count !== undefined && !exactCount(count))) return 'file-count';
    const reportedSum = parts.reduce((sum, count) => sum + (count ?? 0), 0);
    if (!exactCount(reportedSum) || (total !== undefined &&
        (reportedSum > total || (parts.every(exactCount) && reportedSum !== total)))) return 'file-count-total';
    if (store.status === 'completed' && pending > 0) return 'completed-with-pending-files';
    if (![...parts, total].every(exactCount)) return 'file-counts-unavailable';
    if (!['in_progress', 'completed', 'expired'].includes(store.status)) return 'status-unavailable';
}

function recordVectorStoreVerification(receipt, stores, fileIds) {
    const requestedCount = Array.isArray(fileIds) ? new Set(fileIds).size : 0;
    for (const store of stores) {
        let reason = vectorStoreIssue(store);
        if (requestedCount) {
            const enough = exactCount(store.file_counts?.total) && store.file_counts.total >= requestedCount;
            receipt.vectorStoreAttachmentVerification = { requestedCount, state: enough ? 'identities-unverified'
                : store.status === 'in_progress' ? 'pending' : 'unverified' };
            if (!enough && store.status === 'completed') reason ??= 'requested-files-not-accounted';
        }
        if (reason) {
            receipt.vectorStoreVerification = { state: 'unverified', reason, id: store.id };
            process.exitCode = 1;
            return;
        }
    }
    receipt.vectorStoreVerification = { state: 'verified' };
}

function recordBatchCountVerification(receipt, batches, required = false) {
    for (const batch of batches) {
        const reason = batchEvidenceIssue(batch);
        if (reason) {
            receipt.batchEvidenceVerification = { state: 'unverified', reason, id: batch.id };
            process.exitCode = 1;
            break;
        }
    }
    for (const batch of batches) {
        const reason = batchCountIssue(batch, required);
        if (reason) {
            receipt.batchCountVerification = { state: 'unverified', reason, id: batch.id };
            process.exitCode = 1;
            return;
        }
    }
    if (batches.some(batch => batch.request_counts !== undefined)) {
        receipt.batchCountVerification = { state: batches.every(batch => batch.request_counts !== undefined) ? 'verified' : 'partial' };
    }
}

// Return undefined when the provider did not expose enough evidence to check a filter.
function matchesVectorFilter(filter, attributes, depth = 0) {
    if (!plainObject(filter) || depth > 32) return;
    const type = filter.type ?? 'eq';
    if (type === 'and' || type === 'or') {
        if (!Array.isArray(filter.filters) || !filter.filters.length) return;
        const results = filter.filters.map(part => matchesVectorFilter(part, attributes, depth + 1));
        const isOr = type === 'or';
        if (results.includes(isOr)) return isOr;
        if (!results.includes(undefined)) return !isOr;
        return;
    }
    if (typeof filter.key !== 'string' || !plainObject(attributes) || !Object.hasOwn(attributes, filter.key)) return;
    const actual = attributes[filter.key];
    const expected = filter.value;
    if (!['string', 'number', 'boolean'].includes(typeof actual) || (typeof actual === 'number' && !Number.isFinite(actual))) return;
    if (type === 'in' || type === 'nin') {
        if (Array.isArray(expected)) return expected.includes(actual) === (type === 'in');
        return;
    }
    if (!['string', 'number', 'boolean'].includes(typeof expected)) return;
    if (type === 'eq' || type === 'ne') return (actual === expected) === (type === 'eq');
    if (typeof actual !== typeof expected || typeof actual === 'boolean') return;
    switch (type) {
        case 'gt': return actual > expected;
        case 'gte': return actual >= expected;
        case 'lt': return actual < expected;
        case 'lte': return actual <= expected;
    }
}

// Keep numeric runs, punctuation inside numbers, signs and distinct number boundaries.
export function transcriptMatches(left,right) {
    // Preserve case in unit symbols and keep prefix/logical operators.
    const symbols = v => Array.from(v.normalize('NFC').matchAll(/(?<!\p{L})(?:(?<=\p{N}\s*)(?:da|[qryzafpnµμmcdhkKMGTPEZYRQ])?(?:s|g|Hz|V|A|Wh?|J|F|L|l|Pa|m|B|b|mol|Ω|N|S|Wb|T|H|K|C|eV|bar|Bq|Gy|Sv|kat|cd|lm|lx|rad|sr|°C)|[kKMmGgTµμnu][BbWVAJ](?:ps|h)?|[kKMmGgTµμnu]?Hz|(?<=\d\s?)[BbWVAJ])(?!\p{L})|!(?=[=\p{L}\d_])/gu),m=>m[0]);
    if (JSON.stringify(symbols(left))!==JSON.stringify(symbols(right))) return false;
    const normalize = value => {
        const s = value.normalize('NFC').toLowerCase().replace(/−/g,'-');
        // Keep word boundaries and semantic punctuation even if captions
        // differ in sentence punctuation. Do not equate .5 with 5 or C# with C.
        return s.replace(/[.,](?!\p{N})|[!?"“”„。！？、]/gu,' ')
            .replace(/\s+/gu,' ').trim().replace(/\s*([%‰٪])\s*/gu,'$1')
            .replace(/([+\-]) (?=\p{N})/gu,'$1');
    };
    return normalize(left) === normalize(right);
}

function verifyListSelection(receipt, items, selectors) {
    const requested = Object.keys(selectors);
    if (!requested.length) return;
    let observedAll = true;
    for (const item of items) {
        for (const field of requested) {
            const [actual, expected] = selectors[field](item);
            if (actual == null) {
                observedAll = false;
            } else if (actual !== expected) {
                receipt.listFilterVerification = { state: 'mismatch', field };
                throw Error('API page contains a result that conflicts with a requested filter.');
            }
        }
    }
    receipt.listFilterVerification = observedAll ? { state: 'verified' }
        : { state: 'unverified', reason: 'filter-evidence-unavailable' };
    if (!observedAll) process.exitCode = 1;
}

function recordActionEffect(action, result, receipt) {
    const { status } = result ?? {};
    let state;
    if (action === 'automations.pause' || action === 'automations.resume') {
        const expected = action === 'automations.pause' ? 'paused' : 'active';
        state = status === expected ? 'confirmed' : 'unconfirmed';
    } else if (action === 'responses.cancel' || action === 'responses.multiagent.cancel' || action === 'batches.cancel') {
        if (status === 'cancelled') state = 'confirmed';
        else if (action === 'batches.cancel' && status === 'cancelling') state = 'pending';
        else if (['completed', 'failed', 'expired', 'incomplete'].includes(status)) state = 'ended-without-confirmed-effect';
        else state = 'unconfirmed';
    }
    if (!state) return;
    receipt.actionEffect = { state };
    if (!['confirmed', 'pending'].includes(state)) process.exitCode = 1;
}

function bindEnvironment(receipt,environment){
    if(receipt.environmentReuse && environment){
        const observed=identifier(environment.environment_id ?? environment.id);
        receipt.environmentReuse.binding = !observed ? 'unconfirmed' :
            observed===receipt.environmentReuse.requestedId ? 'matched' : 'mismatch';
        if (receipt.environmentReuse.binding==='mismatch') throw Error('Reported environment differs from the requested environment.');
    }
}

// Re-evaluate the payload instead of trusting a saved verification flag.
export function checkAdminRead(action,id,data){
    const op=operations.get(action);
    if(!adminActions.has(action)||op?.method!=='retrieve'||op.kind!==read||op.required.length)
        throw Error('Not a settings read.');
    return verifyResult(action,id,{},{...data},op,{});
}
function verifyResult(action, id, params, result, operation, receipt) {
    if(operation.extended)return verifyExpanded(action,id,params,result,receipt);
    if(action==='sessions.artifacts.retrieve')artifactRow(result,params.session_id);
    if(action==='sessions.artifacts.list'||action==='sessions.traces.list'){
        const traces=action==='sessions.traces.list';
        evidencePage(result,id,traces,params.environment_id);
        if(traces)receipt.traceObservation=traceReview({session_id:id,pages:[result]});
    }
    bindEnvironment(receipt,result?.environment);
    if (timeOrdered.has(action) && params.order && Array.isArray(result?.data)) {
        const times=result.data.map(item=>item?.created_at);
        const wrong=times.some((t,i)=>i && (params.order==='asc'?t<times[i-1]:t>times[i-1]));
        const complete=times.every(t=>Number.isSafeInteger(t)&&t>=0);
        receipt.listOrderVerification={state:!complete?'unverified':wrong?'mismatch':'verified',scope:'page'};
        if(!complete||wrong) process.exitCode=1;
    }
    if (Array.isArray(result?.data) && (rulesActions.has(action) || action==='admin.projects.rates.list' ||
        action==='sessions.outcomeevaluations.list' || action==='vectorstores.batches.files')) {
        const conflict=pageLimitConflict(result,params.limit);
        if (conflict) {
            receipt.pagination=conflict;
            if (receipt.listOrderVerification && receipt.listOrderVerification.state!=='verified')
                (conflict.also??=[]).push('page-order');
        }
    }
    if(action.startsWith('sessions.outcomeevaluations.')){
        const list=action.endsWith('.list'), rows=list?result?.data:[result];
        if(!Array.isArray(rows)||!list&&result?.id!==id||new Set(rows.map(v=>v?.id)).size!==rows.length)
            throw Error('Expected identified outcome evaluations.');
        if (list && (result.error!=null || result.object!=='list' || typeof result.has_more!=='boolean'))
            throw Error('Invalid outcome evaluation list envelope.');
        const evaluations=rows.map(e=>evaluationEvidence(e,params.session_id,list?id:params.outcome_id));
        if (new Set(evaluations.map(e=>e.turnId+':'+e.iteration)).size!==rows.length)
            throw Error('Repeated evaluation for the same turn and iteration.');
        const anchors=list?verifyAnchors(result,params):undefined;
        if(receipt.pagination) return receipt.pagination;
        receipt.evaluations=evaluations;
        return anchors;
    }
    if(['environments.create','environments.retrieve'].includes(action) && result?.id){
        const known=['pending','ready','connected','disconnected','suspended','expired','failed'];
        receipt.environmentState={id:identifier(result.id),status:known.includes(result.status)?result.status:'unknown',
            reuse:result.status==='ready'?'check-scope-and-installed-files':'reconcile-first',isolationVerified:false};
    }
    if(action==='models.retrieve' && result?.id===id) receipt.modelLifecycle=lifecycle(result);
    if(action==='models.list') return receipt.pagination;
    if (result === null) return; // The caller permits this only for the declared HTTP acknowledgement.
    // Failed resources can legitimately report their error. Keep Response IDs
    // and let the shared completion verifier classify contradictory evidence.
    if (result?.error != null && !(result.object === 'response' && action.startsWith('responses.')) &&
        !(operation.method !== 'list' && /^(?:sessions|files|batches|fineTuning\.jobs|videos|evals\.runs)\./.test(action) &&
          ['failed', 'cancelled', 'expired', 'incomplete'].includes(result.status) && identifier(result.id))) {
        throw Error('API result contains an error alongside a success envelope.');
    }
    if(limitActions.has(action)){
        const valid=n=>Number.isSafeInteger(n)&&n>=0;
        if(action==='admin.projects.rates.list'){
            const rows=result.data, next=rows?.at?.(-1)?.id;
            if(result.object!=='list'||!Array.isArray(rows)||typeof result.has_more!=='boolean'||
                new Set(rows.map(row=>row?.id)).size!==rows.length||
                rows.some(row=>row?.object!=='project.rate_limit'|| !identifier(row.id)|| !safeModel(row.model)||
                    row.project_id!=null&&row.project_id!==id||row.id===params.after||
                    !valid(row.max_requests_per_1_minute)||!valid(row.max_tokens_per_1_minute))||
                result.last_id!=null&&result.last_id!==next||result.has_more&&!next)
                throw Error('Invalid rate limit page, project or cursor.');
            verifyAnchors(result,params);
            if(receipt.pagination) return receipt.pagination;
            receipt.rateLimits=rateEvidence(rows,id);
            if(receipt.rateLimits.invalid.length) process.exitCode=1;
            return {hasMore:result.has_more,nextPage:result.has_more?next:null};
        }
        const scope=action==='admin.spend.retrieve'?'organization':'project';
        if(result.object!==scope+'.spend_limit'||result.interval!=='month'||result.currency!=='USD'||
            !valid(result.threshold_amount)||!['inactive','enforcing'].includes(result.enforcement?.status)||
            result.project_id!=null&&result.project_id!==id) throw Error('Invalid spend limit scope or terms.');
        receipt.spendLimit={scope,projectId:id??null,cents:result.threshold_amount,interval:'month',
            currency:'USD',enforcement:result.enforcement.status,remainingCredit:null};
        return;
    }
    if (action==='admin.watermark.retrieve') {
        if(result.object!=='organization.text_watermarking' || !Array.isArray(result.enabled_model_ids) ||
            !result.enabled_model_ids.every(v=>safeModel(v))) throw Error('Unexpected organization watermark settings.');
        receipt.watermark={scope:'organization',outputVerified:false};
        return;
    }
    if (settingsActions.has(action)) {
        const stringList=a=>Array.isArray(a) && a.every(x=>typeof x==='string' && x.length);
        const ok={
            'admin.projects.watermark.retrieve':()=>result.object==='project.text_watermarking' &&
                ['organization_default','project_override'].includes(result.source) && stringList(result.enabled_model_ids),
            'admin.projects.modelpermissions.retrieve':()=>result.object==='project.model_permissions' &&
                ['allow_list','deny_list'].includes(result.mode) && stringList(result.model_ids),
            'admin.projects.tier.retrieve':()=>result.object==='project.service_tier_settings' && ['standard','fast','scale'].includes(result.default),
            'admin.projects.retention.retrieve':()=>result.object==='project.data_retention' && retentionTypes.has(result.type),
            'admin.projects.keyexpiry.retrieve':()=>result.object==='project.api_key_expiry_policy' &&
                (result.max_expiry_seconds===null || Number.isSafeInteger(result.max_expiry_seconds) && result.max_expiry_seconds>0),
            'admin.projects.hostedtoolpermissions.retrieve':()=>['code_interpreter','file_search','image_generation','web_search','mcp']
                .every(k=>typeof result[k]?.enabled==='boolean')
        };
        if(!ok[action]() || result.project_id!=null && result.project_id!==id) throw Error('Project settings shape or scope mismatch.');
        receipt.projectSettings={projectId:id,scope:result.project_id===id?'matched':'request-only',effectiveAccess:'unverified'};
        return;
    }
    if (rulesActions.has(action)) {
        if(result.object!=='page'||!Array.isArray(result.data)||result.data.some(r=>r?.object!=='health.alert_rule'||!identifier(r.id))||
            typeof result.has_more!=='boolean'||(result.has_more? !identifier(result.next)||result.next===params.page:result.next!=null))
            throw Error('Unverified alert rule list or cursor.');
        if(new Set(result.data.map(row=>row.id)).size!==result.data.length) throw Error('Duplicate alert rule ID.');
        if(receipt.pagination) return receipt.pagination;
        receipt.healthRules={owner:id??'organization',count:result.data.length,serviceHealth:'unknown'};
        return {hasMore:result.has_more,nextPage:result.next};
    }
    if (action==='vectorstores.batches.retrieve') {
        const count=result.file_counts,keys=['completed','failed','cancelled','in_progress'];
        receipt.batchType=batchType(result.object);
        if(!receipt.batchType||!['completed','failed','in_progress','cancelled'].includes(result.status)||result.id!==id||result.vector_store_id!==params.vector_store_id||
            ![...keys,'total'].every(k=>Number.isSafeInteger(count?.[k]) && count[k]>=0) ||
            keys.reduce((n,k)=>n+count[k],0)!==count.total) throw Error('Indexing batch ID, store or counts disagree.');
        receipt.indexing={complete:result.status==='completed' && count.total>0 && count.completed===count.total,
            failed:count.failed,next:count.failed?'vectorstores.batches.files':null};
        if(!receipt.indexing.complete) receipt.nextStep=result.status==='in_progress'?'monitor':'review';
        return;
    }
    if (action==='vectorstores.batches.files') {
        if(result.object!=='list'||!Array.isArray(result.data)||
            new Set(result.data.map(f=>f?.id)).size!==result.data.length||
            Object.hasOwn(result,'first_id')&&result.first_id!==(result.data[0]?.id??null)||
            Object.hasOwn(result,'last_id')&&result.last_id!==(result.data.at(-1)?.id??null)||
            result.data.some(f=>f?.object!=='vector_store.file'||f.id===params.after||
            !['in_progress','completed','cancelled','failed'].includes(f.status) ||
            f.vector_store_id!==params.vector_store_id||!identifier(f.id)||params.filter && f.status!==params.filter)||
            typeof result.has_more!=='boolean'||(result.has_more && (!identifier(result.last_id)||result.last_id===params.after||
                result.last_id!==result.data.at(-1)?.id))) throw Error('Unverified indexing files or pagination.');
        verifyAnchors(result,params);
        if(receipt.pagination) return receipt.pagination;
        if(receipt.listOrderVerification && receipt.listOrderVerification.state!=='verified')
            return {state:'unverified',reason:'page-order',hasMore:result.has_more};
        if(params.before) return {hasMore:result.has_more,before:result.has_more?result.data[0].id:null};
        return {hasMore:result.has_more,after:result.has_more?result.last_id:null};
    }
    if (adminAlertActions.has(action)) {
        if (!['health.alert', 'service_health.alert'].includes(result?.object) || result.id !== id ||
            !['triggered', 'resolved'].includes(result.type) || !identifier(result.alert_rule_id) ||
            !Number.isSafeInteger(result.occurred_at) || result.occurred_at < 0) {
            throw Error('Health alert notification identity or state is unverified.');
        }
        const dimension = result.dimensions?.project_id;
        const measurementProjectId = dimension === null ? null : safeToken(dimension);
        receipt.healthAlert = { id, ruleId: result.alert_rule_id, transition: result.type, occurredAt: result.occurred_at,
            owner: params.project_id ? 'project' : 'organization', ownerProjectId: params.project_id,
            measurementProjectId, projectComparison: dimension === null ? 'aggregate' :
                !measurementProjectId ? (dimension === undefined ? 'not-reported' : 'unrecognized') :
                !params.project_id ? 'organization-scope' : measurementProjectId === params.project_id ? 'match' : 'different' };
        return;
    }
    if (adminUsageActions.has(action)) {
        if (result?.object !== 'page' || typeof result.has_more !== 'boolean' || !Array.isArray(result.data) ||
            result.data.some(bucket => bucket?.object !== 'bucket' || !Number.isSafeInteger(bucket.start_time) ||
                !Number.isSafeInteger(bucket.end_time) || bucket.end_time <= bucket.start_time || !Array.isArray(bucket.results))) {
            throw Error('Expected an Admin API usage or costs page with dated buckets.');
        }
        const limitConflict = pageLimitConflict(result, params.limit);
        if (limitConflict) return limitConflict;
        if (result.data.some(bucket => bucket.end_time <= params.start_time ||
            (params.end_time !== undefined && bucket.start_time >= params.end_time))) {
            receipt.usageWindowVerification = { state: 'unverified', reason: 'disjoint-bucket' };
            process.exitCode = 1;
            return { state: 'unverified', reason: 'disjoint-bucket', hasMore: result.has_more };
        }
        const sorted = [...result.data].sort((a, b) => a.start_time - b.start_time);
        if (sorted.some((bucket, index) => index > 0 && sorted[index - 1].end_time > bucket.start_time)) {
            receipt.usageWindowVerification = { state: 'unverified', reason: 'overlapping-buckets' };
            process.exitCode = 1;
            return { state: 'unverified', reason: 'overlapping-buckets', hasMore: result.has_more };
        }
        if (result.data.some(bucket => bucket.start_time < params.start_time ||
            (params.end_time !== undefined && bucket.end_time > params.end_time))) {
            receipt.usageWindowVerification = { state: 'boundary-overlap' };
        }
        for (const bucket of result.data) for (const row of bucket.results) {
            const reason = adminMetricIssue(action, row, params);
            if (action === 'admin.usage.costs' && (row?.amount?.value == null || !row.amount.currency)) {
                receipt.adminMetricVerification = { state: 'unverified', reason: 'cost-amount-or-currency-missing' };
            }
            if (reason) {
                receipt.adminMetricVerification = { state: 'mismatch', reason };
                throw Error('Admin API page contains a metric inconsistent with its request or reported totals.');
            }
        }
        return tokenPagination(result.has_more, result.next_page, params.page);
    }
    if (action === 'environments.files.create') {
        const bytes = typeof params.data === 'string' ? base64Length(params.data) : undefined;
        if (result?.object !== 'agent.environment.file' || result.environment_id !== id ||
            !absoluteWorkspacePath(result.path) || result.path.endsWith('/') ||
            !absoluteWorkspacePath(params.path) || path.posix.normalize(result.path) !== path.posix.normalize(params.path) ||
            !exactCount(result.size_bytes) || (bytes !== undefined && result.size_bytes !== bytes)) {
            throw Error('Environment upload did not acknowledge the requested path, environment and known byte count.');
        }
        return;
    }
    if (action === 'environments.files.list') {
        if (result?.object !== 'page' || typeof result.has_more !== 'boolean' || !Array.isArray(result.data)) {
            throw Error('Expected an environment files page.');
        }
        const limitConflict = pageLimitConflict(result, params.limit);
        if (limitConflict) return limitConflict;
        const directory = params.path == null ? '/' : path.posix.normalize(params.path).replace(/\/+$/, '') + '/';
        if (result.data.some(item => !plainObject(item) || item.object !== 'agent.environment.file' ||
            item.environment_id !== id || !absoluteWorkspacePath(item.path) || item.path.endsWith('/') ||
            !path.posix.normalize(item.path).startsWith(directory) ||
            !Number.isSafeInteger(item.size_bytes) || item.size_bytes < 0)) {
            throw Error('Environment files page contains a file outside the requested scope or invalid file metadata.');
        }
        if(new Set(result.data.map(f=>path.posix.normalize(f.path))).size!==result.data.length) {
            process.exitCode=1;
            return {state:'unverified',reason:'duplicate-path',hasMore:result.has_more};
        }
        return tokenPagination(result.has_more, result.next, params.page);
    }
    if (action === 'vectorstores.search') {
        if (result?.object !== 'vector_store.search_results.page' || typeof result.has_more !== 'boolean' ||
            !Array.isArray(result.data) || result.data.some(hit => !identifier(hit?.file_id) ||
                typeof hit.filename !== 'string' || !probability(hit.score) || !Array.isArray(hit.content) ||
                hit.content.some(part => part?.type !== 'text' || typeof part.text !== 'string'))) {
            throw Error('Expected a vector search page with scores and text excerpts.');
        }
        const queries=value=>typeof value==='string'?[value]:value;
        const returned=queries(result.search_query);
        receipt.searchQueryVerification={state:!Array.isArray(returned)||!returned.length?'unreported':
            isDeepStrictEqual(queries(params.query),returned)?'matching':params.rewrite_query===true?'rewrite-allowed':'review',
            ...(params.rewrite_query===false && returned && !isDeepStrictEqual(queries(params.query),returned)?
                {reason:'unexpected-query-change',absenceConfirmed:false}:{})};
        if (receipt.searchQueryVerification.state!=='matching') {
            receipt.searchQueryVerification.absenceConfirmed=false;
            if(receipt.searchQueryVerification.state==='review') receipt.nextStep='review-query';
        }
        receipt.searchContent = { hits:result.data.length, usableFragments:result.data.reduce((n,hit) =>
            n + hit.content.filter(part => visibleText(part.text)).length,0),
            emptyHits:result.data.filter(hit => !hit.content.some(part => visibleText(part.text))).length };
        const scoreThreshold = params.ranking_options?.score_threshold;
        const filterResults = params.filters == null ? [] : result.data.map(hit => matchesVectorFilter(params.filters, hit.attributes));
        if ((Number.isInteger(params.max_num_results) && result.data.length > params.max_num_results) ||
            (probability(scoreThreshold) && result.data.some(hit => hit.score < scoreThreshold)) ||
            filterResults.includes(false)) {
            receipt.searchVerification = { state: 'mismatch' };
            throw Error('Vector search response conflicts with the requested result limit, score threshold or filter.');
        }
        if (filterResults.includes(undefined)) {
            receipt.searchVerification = { state: 'unverified', reason: 'filter-evidence-unavailable' };
            process.exitCode = 1;
        }
        return result.has_more ? { state: 'cursor-unavailable', hasMore: true, reason: 'route-does-not-expose-continuation' }
            : { state: 'complete', hasMore: false };
    }
    if (action === 'conversations.items.retrieve') {
        if (!validConversationItem(result, params.conversation_id) || result.id !== id) {
            throw Error('API result does not identify a valid item in the requested conversation.');
        }
        describeConversationVerification(receipt, [result]);
        return;
    }
    if (action === 'models.retrieve') {
        if (!modelMetadata(result) || result.id !== id) throw Error('API result does not identify the requested Model.');
        receipt.resourceId=id;
        receipt.modelMetadata=result.created===undefined||result.owned_by===undefined?'incomplete':'verified';
        return;
    }
    const createsConversationItems = action === 'conversations.items.create';
    if (operation.method === 'list' || createsConversationItems) {
        const last = Array.isArray(result?.data) ? result.data.at(-1) : undefined;
        const explicitCursor = result?.next ?? result?.next_page ?? result?.last_id;
        if (!plainObject(result) || !Array.isArray(result.data) ||
            (result.object !== undefined && typeof result.object !== 'string') ||
            (result.has_more !== undefined && typeof result.has_more !== 'boolean')) {
            throw Error('Expected well-formed API list data.');
        }
        const limitConflict = !createsConversationItems && pageLimitConflict(result, params.limit);
        if (limitConflict) {
            receipt.pagination = limitConflict;
            const parents = { 'conversations.items.list':'conversation_id','containers.files.list':'container_id',
                'vectorstores.files.list':'vector_store_id','responses.inputitems.list':'response_id','responses.multiagent.inputitems.list':'response_id',
                'sessions.artifacts.list':'session_id','uploads.parts.list':'upload_id' };
            const owner=listOwners[action];
            const parent = owner?.[1] ?? (action.includes('.turns.') ? 'turn_id' : parents[action]);
            if (parent && id && result.data.some(row => (owner || row?.[parent] != null) && row?.[parent] !== id ||
                owner?.[2] && row?.[owner[2]]!==params[owner[2]]))
                (limitConflict.also ??= []).push('parent-mismatch');
            if (action !== 'files.list') return limitConflict;
        }
        if (action === 'conversations.items.list' || createsConversationItems) {
            if (result.object !== 'list' || result.data.some(item => !validConversationItem(item, id))) {
                throw Error('Expected valid items and an acknowledgement of each submitted conversation item.');
            }
            let partial = false;
            if (createsConversationItems) {
                const verification = matchConversationItems(params.items, result.data);
                if (verification === 'mismatch') {
                    receipt.conversationItems = { verification: 'mismatch' };
                    throw Error('Conversation write did not acknowledge the submitted items.');
                }
                partial = verification === 'partial';
            }
            const anchors = verifyAnchors(result, params);
            describeConversationVerification(receipt, result.data, partial);
            if (createsConversationItems && partial) process.exitCode = 1;
            return anchors;
        }
        if (itemPages.has(action) || identifiedPages.has(action)) {
            const turnScoped = action.includes('.turns.');
            const itemResource = action.slice(0, -'.list'.length);
            const expectedObject = itemResource === 'containers' ? 'container' : identifiedResources[itemResource] ??
                ({ files: 'file', batches: 'batch' })[itemResource];
            if ((result.object !== undefined && result.object !== 'list') || result.data.some(item => !plainObject(item) ||
                (itemPages.has(action) && !safeToken(item.type)) ||
                ((identifiedPages.has(action) || item.id != null) && !identifier(item.id)) ||
                (identifiedPages.has(action) && item.object !== expectedObject) ||
                (turnScoped && item.turn_id !== id))) throw Error('Expected items in the requested list scope.');
            if(itemPages.has(action) && action.startsWith('sessions.')){
                const failures=[], other=[];
                for(const [index,item] of result.data.entries()){
                    if(item.type!=='message'){other.push(index); continue;}
                    const invalid=[];
                    if(!['assistant','user','system','developer'].includes(item.role)) invalid.push('role');
                    if(!identifier(item.turn_id)) invalid.push('turn_id');
                    if(item.id==null && item.role!=='user') invalid.push('id');
                    if(!messageStatuses.has(item.status)) invalid.push('status');
                    if(!Array.isArray(item.content)||!item.content.length||item.content.some(part=>
                        !plainObject(part)||!safeToken(part.type)||
                        (['output_text','input_text','text'].includes(part.type) && typeof part.text!=='string'))) invalid.push('content');
                    if(invalid.length) failures.push({index,invalid});
                }
                receipt.messageVerification={state:failures.length?'unverified':other.length?'partial':'verified',failures,other};
            }
            const selectors = Object.create(null);
            if (action === 'files.list') for (const file of result.data) checkFileMetadata(file);
            if (action === 'batches.list') recordBatchCountVerification(receipt, result.data);
            if (action === 'files.list' && typeof params.purpose === 'string') {
                selectors.purpose = item => [item.purpose, params.purpose];
            }
            if (action === 'sessions.list') {
                if (typeof params.agent_id === 'string') selectors.agent_id = item => [item.agent?.id, params.agent_id];
                if (plainObject(params.metadata)) {
                    for (const [key, value] of Object.entries(params.metadata)) {
                        if (typeof value !== 'string') continue;
                        selectors['metadata.' + key] = item =>
                            [plainObject(item.metadata) && Object.hasOwn(item.metadata, key) ? item.metadata[key] : undefined, value];
                    }
                }
            }
            if (action === 'files.list') {
                const ids = result.data.map(item => item.id);
                if (new Set(ids).size < ids.length) receipt.listIdentityVerification = {state:'mismatch',reason:'duplicate-id'};
            }
            verifyListSelection(receipt, result.data, selectors);
            const anchors = verifyAnchors(result, params);
            if (limitConflict) return limitConflict;
            if (receipt.listOrderVerification && receipt.listOrderVerification.state !== 'verified')
                return {state:'unverified', reason:'page-order', hasMore:result.has_more};
            if (action === 'vectorstores.list') recordVectorStoreVerification(receipt, result.data);
            return anchors;
        }
        const scope = Object.hasOwn(listOwners, action) && listOwners[action];
        if (scope) {
            const [object, owner, outerOwner] = scope;
            const artifactList = action === 'sessions.artifacts.list';
            if (result.data.some(item => !plainObject(item) || item[owner] !== id ||
                (outerOwner && item[outerOwner] !== params[outerOwner]) ||
                (object ? item.object !== object : !safeToken(item.type)) ||
                (object && !identifier(item.id)) ||
                (artifactList && (!identifier(item.environment_id) ||
                    (params.environment_id != null && item.environment_id !== params.environment_id))))) {
                throw Error('API page contains a resource outside the requested result scope.');
            }
            if (result.object !== undefined && result.object !== 'list') throw Error('Expected a list envelope for this API page.');
            if (action === 'vectorstores.files.list' && typeof params.filter === 'string') {
                verifyListSelection(receipt, result.data, { status: item => [item.status, params.filter] });
            }
            const anchors=verifyAnchors(result,params);
            if(receipt.listOrderVerification && receipt.listOrderVerification.state!=='verified')
                return {state:'unverified',reason:'page-order',hasMore:result.has_more};
            return anchors;
        }
        // The server can return a valid page with has_more=true and no next cursor.
        // Preserve the page, but do not imply that the result can be paginated.
        const cursor = [explicitCursor, last?.id]
            .find(token => typeof token === 'string' && token.trim());
        if (result.has_more === true && !cursor) {
            return { state: 'cursor-unavailable', hasMore: true };
        }
        return;
    }
    if (responseCompactions.has(action)) {
        if (result?.object !== 'response.compaction' || !identifier(result.id) ||
            !Array.isArray(result.output) || result.output.some(item => !plainObject(item) || typeof item.type !== 'string')) {
            throw Error('Expected a compacted Response and its output items.');
        }
        const compactionIndex = result.output.findIndex(item => item.type === 'compaction');
        const reason = compactionIndex < 0 || compactionIndex !== result.output.length - 1
            ? 'output-compaction-sequence' : responseOutputIssue({ status: 'completed', output: result.output },
                { allowReplayMessages: true, multiAgent:action.startsWith('responses.multiagent.') });
        recordResponseOutputVerification(receipt, reason);
        return;
    }
    if (action === 'audio.transcriptions.create') {
        if(result?.languages!==undefined){
            if(!Array.isArray(result.languages)||!result.languages.every(v=>plainObject(v)&&visibleText(v.code)))
                throw Error('Expected transcript languages as an array of language codes in objects.');
            receipt.languageEvidence=result.languages.length?'reported':'unknown';
        }
        const optionalArray = (rows, check) => rows === undefined || (Array.isArray(rows) && rows.every(check));
        // Allow one millisecond of independent rounding at the end of the media.
        const withinAudio = value => interval(value) && value.end <= result.duration + 0.001;
        const segmentIds = new Set();
        const segment = (value, validId) => {
            if (!withinAudio(value) || typeof value.text !== 'string' || !validId(value.id)) return false;
            if (value.id === undefined) return true;
            if (segmentIds.has(value.id)) return false;
            segmentIds.add(value.id);
            return true;
        };
        const word = value => withinAudio(value) && typeof value.word === 'string';
        if (typeof result?.text !== 'string' ||
            (params.response_format === 'verbose_json' && (typeof result.language !== 'string' || !duration(result.duration) ||
                !optionalArray(result.segments, item => segment(item, id => id === undefined ||
                    (Number.isSafeInteger(id) && id >= 0))) || !optionalArray(result.words, word))) ||
            (params.response_format === 'diarized_json' && (!duration(result.duration) ||
                !Array.isArray(result.segments) || !result.segments.every(item => segment(item, identifier) &&
                    item.type === 'transcript.text.segment' &&
                    typeof item.speaker === 'string' && item.speaker.trim())))) {
            throw Error('Expected a transcript in the requested JSON format.');
        }
        const timing = params.response_format === 'verbose_json' ? params.timestamp_granularities ?? ['segment']
            : params.response_format === 'diarized_json' ? ['segment'] : [];
        if (result.text.trim() && Array.isArray(timing)) {
            const missing = [];
            const emptyText = [];
            for (const [kind, field] of [['word', 'word'], ['segment', 'text']]) {
                if (!timing.includes(kind)) continue;
                const rows = result[kind + 's'];
                if (!rows?.length) missing.push(kind);
                else if (rows.some(row => !row[field].trim())) emptyText.push(kind);
            }
            if (missing.length || emptyText.length) {
                receipt.transcriptTimingVerification = { state: 'partial', missing, ...(emptyText.length ? { emptyText } : {}) };
                process.exitCode = 1;
            }
        }
        if (result.segments?.length && result.segments.every(part => typeof part.text === 'string')) {
            const joined=result.segments.map(part=>part.text).join('');
            const same = transcriptMatches(result.text,joined);
            receipt.transcriptTextComparison = { state: same ? 'normalized-match' : 'review', exact:joined===result.text, advisoryOnly: true };
        }
        const issues = [];
        for (const layer of ['segments','words']) {
            const rows = result[layer];
            if (!Array.isArray(rows) || !rows.length) continue;
            if (rows.some((r,i) => i && r.start < rows[i-1].start)) issues.push(layer+'-order');
            if (rows.some(r => r.end > result.duration + 0.05)) issues.push(layer+'-duration');
            if (layer === 'words' && !transcriptMatches(result.text,rows.map(r => r.word).join(' '))) issues.push('word-text');
        }
        if (issues.length) receipt.transcriptTimingVerification = {
            ...receipt.transcriptTimingVerification, state:'review', issues, advisoryOnly:true
        };
        const source = receipt.transcriptSourceAudio;
        if (source?.state === 'measured') {
            // Leave room for transcription frame rounding and whole-second usage rounding.
            const maximumDifference = 0.05;
            const tooLate = ['words', 'segments'].some(field => Array.isArray(result[field]) &&
                result[field].some(row => duration(row?.end) && row.end > source.seconds + maximumDifference));
            if ((result.duration !== undefined && (!duration(result.duration) ||
                Math.abs(result.duration - source.seconds) > maximumDifference)) || tooLate) {
                receipt.transcriptTimingVerification = { ...receipt.transcriptTimingVerification,
                    state: 'unverified', reason: 'input-duration-mismatch' };
                process.exitCode = 1;
            }
        }
        if (result.usage?.type === 'duration') {
            const seconds = result.usage.seconds;
            const invalid = !duration(seconds);
            const mismatch = source?.state === 'measured' && Math.abs(seconds - source.seconds) > 1;
            receipt.transcriptDurationUsageVerification = invalid || mismatch
                ? { state: 'unverified', reason: invalid ? 'invalid-seconds' : 'input-duration-mismatch' }
                : { state: source?.state === 'measured' ? 'consistent-with-input' : 'provider-reported' };
            if (invalid || mismatch) process.exitCode = 1;
        }
        recordTranscript(receipt,result,params);
        return;
    }
    if (imageActions.has(action)) {
        if (!Array.isArray(result?.data) || !result.data.length ||
            result.data.some(image => !validImageResult(image, params.response_format))) {
            throw Error('Expected generated image data or URLs.');
        }
        return;
    }
    const contract = operation.result;
    if (contract) {
        if (!identifier(result?.id) || (contract.object && result.object !== contract.object) ||
            (contract.identity && result[contract.identity] !== id) ||
            (contract.parentArgument && result[contract.parentArgument] !== id) ||
            (contract.deleted && result.deleted !== true) ||
            Object.entries(contract.parents).some(([field, parameter]) => result[field] !== params[parameter])) {
            receipt.resourceVerification = id && contract.identity==='id' && identifier(result?.id) && result.id!==id
                ? {state:'mismatch',reason:'unexpected-id'} : {state:'unverified',reason:'unverified-resource'};
            throw Error('API result does not identify the expected resource.');
        }
        if (contract.object === 'vector_store' && !contract.deleted) {
            recordVectorStoreVerification(receipt, [result], action === 'vectorstores.create' ? params.file_ids : undefined);
        }
        return;
    }
    if (responseCounts.has(action)) {
        if (result?.object !== 'response.input_tokens' || !exactCount(result.input_tokens)) {
            throw Error('Expected an exact input token count in a response.input_tokens object.');
        }
        return;
    }
    if (action === 'decisions.create') {
        if (!Array.isArray(result?.answers) || result.answers.length !== params.questions.length) {
            throw Error('Decisions answers do not match the requested questions.');
        }
        const answersMatch = decisionMatches(params,result);
        if (!answersMatch) {
            receipt.decisionAnswerVerification = { state: 'unverified', reason: 'answer-contract' };
            process.exitCode = 1;
        } else if (result.answers.some(answer => ['choice', 'score'].includes(answer.type) && !answer.probabilities.length)) {
            receipt.decisionAnswerVerification = { state: 'partial', reason: 'distribution-empty' };
            process.exitCode = 1;
        }
        const usage = result.usage;
        const usageIssue = responseUsageIssue(usage, { required: true }) ??
            (![usage?.input_tokens_details?.cached_tokens, usage?.input_tokens_details?.cache_write_tokens,
                usage?.output_tokens_details?.reasoning_tokens].every(exactCount) ? 'token-detail-count' : undefined);
        const reason = usageIssue ?? (typeof result.model !== 'string' || !result.model.trim() ? 'model-missing' : undefined);
        receipt.decisionUsageVerification = reason ? { state: 'unverified', reason } : { state: 'verified' };
        receipt.modelIdentity = modelIdentityObservation(params.model, result.model);
        if (reason) process.exitCode = 1;
        return;
    }
    if (action === 'files.delete') {
        if (result?.object !== 'file' || result.id !== id || result.deleted !== true) {
            throw Error('Expected an explicit deletion receipt for the requested file.');
        }
        return;
    }
    if (action === 'embeddings.create') {
        const requested = safeModel(params.model);
        const reported = safeModel(result?.model);
        if (requested && reported !== requested) {
            receipt.embeddingModel = { requested, reported, verification: 'mismatch' };
            throw Error('Embedding result does not identify the requested model.');
        }
        if (embeddingIssue(result, embeddingProfileFor(params), { ordered: true })) {
            throw Error('Expected ordered embeddings with model identity, consistent usage, encoding and dimensions.');
        }
        const diagnostics = { observed:0, zeroNorm:0, extremeMagnitude:0, usage:'not-reported' };
        for (const row of result.data) {
            if (!Array.isArray(row.embedding)) continue;
            diagnostics.observed++;
            if (row.embedding.every(v => v === 0)) diagnostics.zeroNorm++;
            if (row.embedding.some(v => Math.abs(v) > Math.sqrt(Number.MAX_VALUE / row.embedding.length))) diagnostics.extremeMagnitude++;
        }
        if (result.usage) diagnostics.usage = result.usage.prompt_tokens === result.usage.total_tokens ? 'equal-counts' : 'different-counts';
        receipt.embeddingDiagnostics = diagnostics;
        return;
    }
    const [resource, verb, child] = action.startsWith('responses.multiagent.')
        ? ['responses', action.split('.').at(-1)] : action.split('.');
    if (child ||
        !['batches', 'files', 'responses'].includes(resource) || !['create', 'retrieve', 'cancel'].includes(verb)) return;
    const objectPrefix = { batches: ['batch', 'batch_'], files: ['file', 'file-'], responses: ['response', 'resp_'] };
    const [object, prefix] = objectPrefix[resource];
    if (result?.object !== object || !identifier(result.id) ||
        (!result.id.startsWith(prefix) && !(resource === 'files' && result.id.startsWith('file_'))) ||
        (id && result.id !== id) || (resource !== 'files' && !safeToken(result.status))) {
        receipt.resourceVerification = id && result?.object===object && identifier(result.id) && result.id!==id
            ? {state:'mismatch',reason:'unexpected-id'} : {state:'unverified',reason:'unverified-resource'};
        throw Error('API result does not identify the expected resource.');
    }
    if (action === 'batches.create') {
        receipt.batchId = result.id;
        const mismatch = ['input_file_id', 'endpoint', 'completion_window'].find(field => result[field] !== params[field] ||
            typeof result[field] !== 'string' || !result[field]);
        if (mismatch) {
            receipt.batchVerification = { state: 'mismatch', field: mismatch };
            throw Error('Batch result does not match the submitted ' + mismatch + '.');
        }
    }
    if (resource === 'batches') recordBatchCountVerification(receipt, [result]);
    if (action === 'files.retrieve') checkFileMetadata(result);
    if (action === 'files.create') receipt.observedFileId = result.id;
}

function idsFor(action, id, params) {
    if (/^sessions\.(?:events|items|turns|artifacts|traces|subagents)\.list$/.test(action) ||
        /^sessions\.(?:events\.(?:create|stream)|retrieve|update|delete)$/.test(action)) return id;
    return identifier(params.session_id);
}

function eventIdentity(event, field, nested, key, allowNull = false) {
    const first = Object.hasOwn(event, field);
    const second = nested != null && Object.hasOwn(nested, key);
    const value = first ? event[field] : second ? nested[key] : undefined;
    const valid = candidate => (allowNull && candidate === null) || Boolean(identifier(candidate));
    if ((first && !valid(value)) || (second && !valid(nested[key])) ||
        (first && second && value !== nested[key])) throw Error('Event identity fields are malformed or contradictory.');
    return value;
}

function eventState(event) {
    const rootMarker = eventIdentity(event, 'subagent_id', event.turn, 'subagent_id', true);
    const lifecycleTurn = lifecycleTurnTypes.has(event.type);
    const turnId = eventIdentity(event, 'turn_id', event.turn, 'id', !lifecycleTurn);
    if (lifecycleTurn && !turnId) throw Error('Event has no lifecycle turn identity.');
    if (lifecycleTurn && Object.hasOwn(event, 'turn')) {
        const turn = event.turn, phase = event.type.split('.').at(-1);
        if (!turn || turn.id !== turnId || (turn.object !== undefined && turn.object !== 'agent.session.turn') ||
            (phase !== 'failed' && (turn.error != null || event.error != null)) ||
            (phase === 'created' ? turn.status !== undefined && !['queued','created','in_progress','waiting'].includes(turn.status)
                : turn.status !== phase)) throw Error('Lifecycle event contradicts its turn resource.');
    }
    if (event.session?.object !== undefined && event.session.object !== 'agent.session')
        throw Error('Event does not describe a session resource.');
    return {
        sessionId: eventIdentity(event, 'session_id', event.session, 'id'),
        turnId,
        subagentId: identifier(rootMarker),
        mainTurn: rootMarker === null,
        eventId: identifier(event.event_id),
        eventType: safeToken(event.type),
    };
}

function emitPreflight(action, error, emit) {
    process.exitCode = 1;
    return emit({ kind: 'error', stage: 'preflight', dispatch: 'not-attempted', outcomeUnconfirmed: false,
        ...(safeToken(action) ? { receipt: { action } } : {}),
        localCode: safeToken(error.code) ?? 'local_check_failed', message: error.message, ...identityFailure(error) });
}

function recordResponseOutputVerification(receipt, reason) {
    receipt.responseOutputVerification = reason ? { state: 'unverified', reason } : { state: 'verified' };
    if (reason) {
        delete receipt.responseOutputKinds;
        process.exitCode = 1;
    }
}

function recordResponseOutput(receipt, response, request) {
    const multiAgent=receipt.action.startsWith('responses.multiagent.');
    const reason = responseOutputIssue(response,{multiAgent,request});
    if(!reason && response.status==='completed'){
        if(multiAgent)receipt.agentOutcome=agentOutcome(response.output);
        const evidence=callEvidence(response.output,response.id,request.input);
        if(evidence)receipt.callEvidence=evidence;
    }
    if (reason || response.status === 'completed') recordResponseOutputVerification(receipt, reason);
    if (!reason && response.status === 'completed') {
        receipt.responseOutputKinds = responseOutputKinds(response);
        if (receipt.responseOutputKinds.includes('tool-unverified')) {
            receipt.outputReview = [];
            for (let i=0;i<response.output.length && receipt.outputReview.length<12;i++) {
                const item=response.output[i];
                if (responseOutputKinds({output:[item]}).includes('tool-unverified'))
                    receipt.outputReview.push({index:i, type:item.type, field:item.type.endsWith('_output') && !['local_shell_call_output','tool_search_output'].includes(item.type) && !item.call_id ?
                        'call_id' : item.type==='mcp_call' && item.status!=='completed' ? 'status' : 'payload', verifier:'local-contract'});
            }
        }
    }
}

function recordResponseModel(receipt, reportedModel) {
    if (safeModel(reportedModel)) receipt.reportedModel = reportedModel;
    const identity = modelIdentityObservation(receipt.requestedModel, reportedModel);
    if (identity) receipt.modelIdentity = identity;
}

function recordResponseUsage(receipt, response, required = false) {
    const reason = responseUsageIssue(response.usage, { required });
    if (reason) {
        receipt.responseUsageVerification = { state: 'unverified', reason };
        process.exitCode = 1;
    } else if (response.usage != null) {
        receipt.responseUsageVerification = { state: 'verified' };
        receipt.usage = response.usage;
    }
}

import {baselineId,cacheEvidence} from './openai-response-cache.mjs';
function recordCacheDiagnostics(receipt,result,expected,recovered){
    const comparison=cacheEvidence(result,expected,recovered?'pinned-retrieval':'request');
    if(!comparison)return;
    receipt.promptCache=comparison;
    if(comparison.comparison.state==='review' && result?.status==='completed'){
        receipt.reviewConfiguration=true;
        process.exitCode=1;
    }
}

// A successful create only acknowledges a resource. Do not retry on review.
function recordNextStep(receipt, status, session) {
    const budget = receipt.sessionBudget;
    if (receipt.reviewConfiguration || receipt.sessionBudgetReview || ['unconfirmed', 'ended-without-confirmed-effect'].includes(receipt.actionEffect?.state) ||
        receipt.batchEvidenceVerification?.state === 'unverified' || receipt.batchCountVerification?.state === 'unverified' ||
        receipt.toolEvidence?.state==='review'||receipt.functionArguments?.state==='review'||
        receipt.schemaVerification && receipt.schemaVerification.state!=='matches-checked-subset'||
        receipt.daybreak?.requestedProgram && receipt.daybreak.configurationState !== 'confirmed' ||
        ['mismatch', 'not-reported'].includes(budget?.verification) ||
        ['invalid', 'over-limit'].includes(budget?.consumptionState) ||
        receipt.modelIdentity?.state?.startsWith('invalid-') ||
        receipt.agentOutcome && receipt.agentOutcome.state!=='root-final' ||
        receipt.callEvidence && receipt.callEvidence.state!=='paired' ||
        receipt.responseOutputKinds?.some(kind => ['empty','approval-required', 'tool-failed', 'tool-pending', 'tool-unverified', 'tool-call'].includes(kind)) ||
        receipt.requestedModel && receipt.requestedModel !== receipt.reportedModel ||
        receipt.requestedEffort && receipt.requestedEffort !== receipt.reportedEffort ||
        receipt.historyIssue || receipt.storeVerification === 'conflicting' || receipt.responseOutputVerification?.state === 'unverified' ||
        receipt.responseUsageVerification?.state === 'unverified') receipt.nextStep = 'review';
    else if (['failed', 'budget_reached', 'incomplete', 'cancelled'].includes(status)) receipt.nextStep = 'blocked';
    else if (['in_progress', 'queued'].includes(status)) receipt.nextStep = 'monitor';
    else if (session) receipt.nextStep = status === 'idle' ? 'ready' : status === 'requires_action' ? 'requires-action' : 'review';
    else receipt.nextStep = status === 'completed' ? 'inspect-output' : 'review';
}

async function measureTranscriptAudio(file, bytes, signal) {
    if (bytes >= 12) {
        try {
            const { durationSeconds } = await verifyWave(file, bytes, signal);
            if (durationSeconds !== undefined) return { state: 'measured', method: 'wave-sample-frames', seconds: durationSeconds };
        } catch { signal.throwIfAborted(); }
    }
    return { state: 'unmeasured' };
}

async function preparedImage(client, filename, file, before, type, maximum, signal) {
    if (!before.isFile() || before.size < 1n || before.size > BigInt(maximum)) {
        throw Error('Select a nonempty regular image within the local byte limit.');
    }
    const bytes = Buffer.alloc(Number(before.size));
    let read = 0;
    while (read < bytes.length) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(bytes, read, bytes.length - read, read);
        if (!bytesRead) break;
        read += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    signal.throwIfAborted();
    if (read !== bytes.length || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
        throw Error('Image input changed during local validation.');
    }
    const format = type.slice('image/'.length);
    const validation = { format, level: 'raster-container-structure', ...verifyImageStructure(bytes, format) };
    const upload = await client.constructor.toFile(bytes, path.basename(filename), { type });
    return { upload, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), validation };
}

async function addImageMarkup(client, markupPath, params, signal) {
    requireOrdinaryWindowsPath(markupPath);
    const file = await open(markupPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
        const { upload, ...evidence } = await preparedImage(client, markupPath, file,
            await file.stat({ bigint: true }), 'image/png', maxMarkupBytes, signal);
        params.markup = upload;
        return evidence;
    } finally { await file.close(); }
}

async function closeLocalResources(warnings, resources) {
    for (const [resource, release] of resources) {
        try { await release(); }
        catch (error) { warnings.push({ resource, phase: 'close', ...errorDetails(error) }); }
    }
}

async function emitStdout(value) {
    await new Promise((resolve, reject) => {
        process.stdout.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve());
    });
}

// A pending checkpoint records intent only. Its flush (or another local step)
// can consume the whole budget before the abort callback gets an event-loop turn.
function checkDispatchDeadline(signal, deadlineAt) {
    if (signal.aborted || performance.now() >= deadlineAt)
        throw new DOMException('Local deadline reached before dispatch.', 'TimeoutError');
}

const workspaceEnvelope = new Set(['action', 'id', 'request', 'rawRequest', 'idempotencyKey',
    'checkpointPath', 'timeoutSeconds', 'projectHint', 'includeApiMessage']);

export async function runWorkspace(token, invocation, emit = emitStdout, fetcher = fetch) {
    let params;
    try {
        invocation = normalizeInvocation(invocation);
        params = requestBody(invocation);
    } catch (error) { return emitPreflight(invocation?.action, error, emit); }
    const { action, id, idempotencyKey, checkpointPath, timeoutSeconds } = invocation;
    const inactiveSwitches = ['countFromResponse', 'stopOnTurn', 'verifyInputIds'];
    const unsupported = Object.keys(invocation).filter(key => !workspaceEnvelope.has(key) && invocation[key] != null &&
        !(invocation[key] === false && inactiveSwitches.includes(key)));
    if (unsupported.length) return emitPreflight(action, Error('Unsupported Workspace invocation fields: ' + unsupported.join(', ') + '.'), emit);
    if (!workspaceActions.has(action) || typeof id!=='string' || !/^agtch_[A-Za-z0-9_-]{1,240}$/.test(id ?? '') || !plainObject(params)) {
        return emitPreflight(action, Error('Workspace operations require the trigger channel ID and documented JSON parameters.'), emit);
    }
    if (typeof token!=='string' || !/^[A-Za-z0-9._~+/-]{12,4096}=*$/.test(token ?? '') || token.startsWith('sk-')) {
        return emitPreflight(action, Error('A separate Workspace Agents access token is required.'), emit);
    }
    const triggers = action === 'workspace.trigger';
    if (triggers) {
        if (typeof params.input !== 'string' || !params.input.trim() ||
            (params.conversation_key !== undefined && typeof params.conversation_key !== 'string') ||
            Object.keys(params).some(key => !['input', 'conversation_key'].includes(key)) ||
            (idempotencyKey && !identifier(idempotencyKey))) {
            return emitPreflight(action, Error('Expected input and optional conversation_key.'), emit);
        }
    } else if (idempotencyKey || Object.keys(params).some(k=>!['run_id','expected'].includes(k)) ||
        params.expected!==undefined && !workspacePin(params.expected,id,params.run_id) ||
        typeof params.run_id!=='string' || !/^apirun_[A-Za-z0-9_-]{1,235}$/.test(params.run_id)) {
        return emitPreflight(action, Error('Workspace status requires one run_id and an optional matching expected evidence object.'), emit);
    }
    const base = 'https://api.chatgpt.com/v1/workspace_agents/' + id;
    const receipt = { action, clientRequestId: randomUUID(), workspaceTriggerId: id,
        projectHint: safeToken(invocation.projectHint),
        workspaceRunId: triggers ? undefined : params.run_id,
        ...(triggers ? { idempotencyKey: idempotencyKey || randomUUID() } : {}) };
    if(!triggers && params.expected){
        const {agent_id,created_at,conversation_sha256}=params.expected;
        if(agent_id)receipt.workspaceAgentId=agent_id;
        if(created_at)receipt.workspaceCreatedAt=String(created_at);
        if(conversation_sha256)receipt.workspaceConversationSha256=conversation_sha256;
    }
    const deadlineAt = performance.now() + timeoutSeconds * 1000;
    const signal = AbortSignal.timeout(timeoutSeconds * 1000);
    let checkpoint;
    async function record(phase, data = {}) {
        if (!checkpoint) return;
        await checkpoint.writeFile(JSON.stringify({ ...receipt, phase, at: new Date().toISOString(), ...data }) + '\n');
        await checkpoint.sync();
    }
    let dispatched = false;
    let finalResult;
    const warnings = [];
    try {
        requireOrdinaryWindowsPath(checkpointPath);
        if (checkpointPath) checkpoint = await open(checkpointPath, 'wx', 0o600);
        const headers = { Authorization: 'Bearer ' + token, 'X-Client-Request-Id': receipt.clientRequestId };
        if (triggers) Object.assign(headers, { 'OpenAI-Beta': 'workspace_agent_runs=v1',
            'Idempotency-Key': receipt.idempotencyKey, 'Content-Type': 'application/json' });
        await record('dispatch_pending');
        checkDispatchDeadline(signal,deadlineAt);
        dispatched = true;
        const response = await fetcher(base + (triggers ? '/trigger' : '/runs/' + params.run_id), {
            method: triggers ? 'POST' : 'GET', headers, signal, redirect: 'error',
            ...(triggers ? { body: JSON.stringify(params) } : {}),
        });
        receipt.httpStatus = response.status;
        receipt.headers = headersOf(response.headers);
        try { await record('http_received'); }
        catch (error) { warnings.push({ resource: 'checkpoint', phase: 'http_received', ...errorDetails(error) }); }
        if (response.status !== (triggers ? 202 : 200) || response.headers.has('content-range')) {
            let data;
            try { data = await readJsonResponse(response); } catch {}
            throw Object.assign(Error('Workspace Agents returned an unexpected HTTP status.'), {
                status: response.status, error: data?.error, code: data?.error?.code, headers: response.headers,
            });
        }
        const data = await readJsonResponse(response);
        if (triggers) {
            if (typeof data?.agent_trigger_run_id!=='string' || !/^apirun_[A-Za-z0-9_-]{1,235}$/.test(data.agent_trigger_run_id)) {
                receipt.workspaceStatusIssue='invalid-run-id';
                receipt.resourceStatusClassification='unverified';
                throw Error('Accepted trigger has no valid run ID.');
            }
            receipt.workspaceRunId = data.agent_trigger_run_id;
            const conflict = data.api_trigger_id!=null && data.api_trigger_id!==id ||
                data.error!=null || ['failed','cancelled','expired','incomplete'].includes(data.status);
            // The documented 202 may omit a status. An explicit state must not
            // turn an unknown or malformed echo into evidence of a good run.
            const extraStatus = data.status != null && data.status !== 'accepted' && !workspaceStatuses.has(data.status);
            if (conflict || extraStatus) {
                receipt.resourceStatusClassification=conflict || !safeToken(data.status) ? 'unverified' : 'unknown';
                receipt.workspaceStatusIssue=conflict ? 'trigger-receipt-conflict' : 'unexpected-trigger-status';
                receipt.observedResourceStatus=safeToken(data.status);
                process.exitCode=1;
            } else receipt.resourceStatus = 'accepted';
            recordWorkspaceEvidence(receipt,data,undefined,true);
            try { await record('workspace_run_observed'); }
            catch (error) { warnings.push({ resource: 'checkpoint', phase: 'workspace_run_observed', ...errorDetails(error) }); }
            if (receipt.conversationLinkVerification === 'invalid') throw Error('Accepted trigger has no valid ChatGPT conversation link.');
            if (receipt.conversationLinkVerification !== 'recognized') process.exitCode = 1;
        } else {
            if (data?.object !== 'workspace_agent.trigger_run' || data.id !== params.run_id ||
                data.api_trigger_id !== id || !safeToken(data.status)) throw Error('Workspace run identity is inconsistent.');
            recordWorkspaceEvidence(receipt,data,params.expected,false);
            if (data.error != null) receipt.workspaceErrorCode = safeToken(data.error?.code);
            if (workspaceStatuses.has(data.status) && data.status !== 'failed' && data.error != null) {
                receipt.observedResourceStatus = data.status;
                receipt.resourceStatusClassification = 'unverified';
                receipt.workspaceStatusIssue = data.status === 'completed' ? 'completion-with-error' : 'active-run-with-error';
                process.exitCode = 1;
            } else if (workspaceStatuses.has(data.status)) {
                receipt.resourceStatus = data.status;
                if (data.status === 'failed' && !receipt.workspaceErrorCode) receipt.workspaceStatusIssue = 'missing-error-code';
            }
            else {
                receipt.observedResourceStatus = data.status;
                receipt.resourceStatusClassification = 'unknown';
                process.exitCode = 1;
            }
        }
        // An unbound link is never offered as a destination for another run.
        if(!receipt.conversationLinkUsable)delete data.conversation_url;
        try { await record(triggers ? 'accepted' : 'response_received'); }
        catch (error) { warnings.push({ resource: 'checkpoint', phase: 'record', ...errorDetails(error) }); }
        finalResult = { receipt, data };
    } catch (error) {
        const details = errorDetails(error);
        const billing = receipt.httpStatus === 409 && details.apiCode === 'insufficient_workspace_credits'
            ? billingFailure(details.apiCode) : undefined;
        if (billing) receipt.billing = billing;
        const outcomeUnconfirmed = triggers && dispatched && !receipt.workspaceRunId && !billing &&
            (!receipt.httpStatus || (receipt.httpStatus >= 200 && receipt.httpStatus < 300) ||
                [408, 409, 425].includes(receipt.httpStatus) || receipt.httpStatus >= 500);
        if (!dispatched && error.name==='TimeoutError') receipt.timeoutPhase='before-api-dispatch';
        await record('error', { outcomeUnconfirmed, apiCode: details.apiCode,
            dispatch: receipt.httpStatus ? 'response-received' : dispatched ? 'attempted' : 'not-attempted' }).catch(() => {});
        finalResult = { kind: 'error', stage: 'workspace', receipt, outcomeUnconfirmed,
            dispatch: receipt.httpStatus ? 'response-received' : dispatched ? 'attempted' : 'not-attempted',
            ...(signal.aborted || receipt.timeoutPhase==='before-api-dispatch' ? { localDeadlineReached: true } : {}),
            ...(invocation.includeApiMessage ? { apiMessage: apiMessage(error, token) } : {}),
            ...details };
        process.exitCode = 1;
    } finally {
        await closeLocalResources(warnings, [['checkpoint', () => checkpoint?.close()]]);
        if (finalResult) await emit({ ...finalResult, ...(warnings.length ? { localWarnings: warnings } : {}) });
    }
}

function workspacePin(pin,channel,run) {
    return plainObject(pin) && pin.trigger_id===channel && pin.run_id===run &&
        Object.keys(pin).every(k=>['trigger_id','run_id','agent_id','conversation_sha256','created_at'].includes(k)) &&
        ['agent_id','conversation_sha256','created_at'].some(k=>Object.hasOwn(pin,k)) &&
        (pin.agent_id===undefined||workspaceAgent(pin.agent_id)) &&
        (pin.conversation_sha256===undefined||typeof pin.conversation_sha256==='string' && /^[a-f0-9]{64}$/.test(pin.conversation_sha256)) &&
        (pin.created_at===undefined||workspaceTime(pin.created_at));
}
const workspaceAgent=v=>typeof v==='string'&&/^agt_[\w-]{1,236}$/.test(v);
const workspaceTime=v=>Number.isSafeInteger(v)&&v>0&&v<=Date.now()/1000+300;
function workspaceConversationLink(value) {
    if(value==null)return 'not-reported';
    if(typeof value!=='string'||value.length>512||/[\s\\\p{Cc}]/u.test(value))return 'invalid';
    if(/^https:\/\/chatgpt\.com\/c\/[A-Za-z0-9_-]{1,240}\/?$/.test(value))return 'recognized';
    if(/^https:\/\/chatgpt\.com\/(?:[?#].*)?$/.test(value))return 'unavailable';
    return /^https:\/\/chatgpt\.com\/[a-zA-Z0-9_/-]+$/.test(value)?'unverified':'invalid';
}
function recordWorkspaceEvidence(receipt,data,prior={},trigger){
    const link=workspaceConversationLink(data.conversation_url);
    const digest=link==='recognized'?createHash('sha256').update(data.conversation_url.replace(/\/$/,'')).digest('hex'):null;
    const conflicts=[];
    const binding=(key,valid,expected)=>{
        const value=data[key];
        if(value==null && !Object.hasOwn(data,key))return 'not-reported';
        if(!valid(value))return 'invalid';
        return expected==null?'observed':value===expected?'matched':'mismatch';
    };
    receipt.workspaceAgentVerification=binding('agent_id',workspaceAgent,prior.agent_id);
    receipt.workspaceTimeVerification=binding('created_at',workspaceTime,prior.created_at);
    receipt.conversationLinkVerification=link==='recognized'&&prior.conversation_sha256?
        digest===prior.conversation_sha256?'matched':'mismatch':link;
    receipt.workspaceAnswer='unavailable-through-status';
    for(const [key,pin] of [['workspaceAgentVerification',prior.agent_id],['workspaceTimeVerification',prior.created_at],
        ['conversationLinkVerification',prior.conversation_sha256]]){
        const state=receipt[key];
        if(['invalid','unverified','mismatch','unavailable'].includes(state)||state==='not-reported'&&pin!==undefined)conflicts.push(key);
    }
    const accepted=trigger?receipt.resourceStatus==='accepted':workspaceStatuses.has(data.status)&&
        (data.error==null||data.status==='failed');
    if(conflicts.length){receipt.workspaceContextIssue=conflicts[0];process.exitCode=1;}
    const valid=accepted&&!conflicts.length;
    receipt.conversationLinkUsable=valid && !!digest && (trigger||!!prior.conversation_sha256);
    // Keep only the original bindings after conflicting observations. Do not
    // learn a replacement conversation by reading a mismatching status.
    const agent=prior.agent_id??(valid?data.agent_id:undefined);
    const created=prior.created_at??(valid?data.created_at:undefined);
    // Repeating an unbound status is not independent proof of its destination.
    const hash=prior.conversation_sha256??(valid&&trigger?digest:undefined);
    if(agent)receipt.workspaceAgentId=agent;
    if(created)receipt.workspaceCreatedAt=String(created);
    if(hash)receipt.workspaceConversationSha256=hash;
    if(agent||created||hash)receipt.expected={trigger_id:receipt.workspaceTriggerId,run_id:receipt.workspaceRunId,
        ...(hash?{conversation_sha256:hash}:{}),...(agent?{agent_id:agent}:{}),...(created?{created_at:created}:{})};
}

function checkRuntimeOperations(client) {
    for (const operation of operations.values()) resolveOperation(client, operation);
    if (typeof client.SaxesParser !== 'function') throw Error('The runtime is missing the required SVG XML parser.');
}

export async function runInvocation(client, invocation, emit = emitStdout, receiveSteer) {
    try {
        invocation = normalizeInvocation(invocation);
        invocation.request = requestBody(invocation);
        if([invocation,invocation.request].some(r=>r && (r.freeOnly!==undefined||r.free_only!==undefined)))
            throw Error('Use funding for an offline freeOnly assessment. This API has no spending reservation.');
    } catch (error) { return emitPreflight(invocation?.action, error, emit); }
    const { action } = invocation;
    if (knownCommands.has(action)) {
        if (action === 'version') return emit(release);
        let fileIdentity, portableMedia;
        if (action === 'doctor') {
            portableMedia=await portableStatus();
            if(!portableMedia.ready)process.exitCode=1;
            fileIdentity = await inspectRuntimeVolumes('doctor');
            if (!fileIdentity.ready) process.exitCode = 1;
            checkRuntimeOperations(client);
            checkSvgParser(client.SaxesParser);
        }
        await emit({ version: legatusVersion, sdk: client.runtimeVersion, endpoint, ...(action === 'catalog' ? {
            maintenance: { cli: 'node scripts/openai-agents.mjs update help', cachedMcp: 'update_status', guide: 'references/updates.md' },
            actions: operationCatalog(), catalogueRevision: operationCatalogueRevision(), invocation: { allowedFields: Object.keys(invocationFields), types: invocationFields, requestField: 'request' },
        } : {
            ready: fileIdentity.ready && portableMedia.ready, fileIdentity, portableMedia,
            ...(!portableMedia.ready ? {localCode:'MEDIA_REQUIRED',next:'Run node scripts/setup-portable-media.mjs install and check.'}:{}),
            loaded:await client.loadedRuntime(), tokenizerBackup:await qualifyBackup(client.runtimeRoot),
            ...(!fileIdentity.ready ? {localCode:'RUNTIME_FILE_IDENTITY',
                next:fileIdentity.installation.next ?? fileIdentity.temporary.next} : {}),
            actionCount: Object.keys(operationCatalog()).length, node: process.version, nodeExecutable: process.execPath,
            liveWebSocket: Boolean(client.WebSocketTransport), responsesWebSocketPilot: Boolean(client.WebSocketTransport),
            daybreak: describeDaybreak(), scope: 'local contracts only',
        }) });
        return;
    }

    if(action==='responses.lanes'){
        let produced=false;
        try{return await runLanes(client,invocation,async row=>{produced=true;await emit(row);});}
        catch(error){if(produced)throw error;return emitPreflight(action,error,emit);}
    }
    if (action === 'responses.steer') return runSteeredResponse(client, invocation, emit, receiveSteer);
    if (action === 'responses.pilot') {
        let dispatched = false;
        try { return await runResponsesPilot(client, client.apiKey, invocation, emit, () => { dispatched = true; }); }
        catch (error) {
            if (dispatched) throw error;
            return emitPreflight(action, error, emit);
        }
    }
    if (client?.legatusDispatch && !['live.audio','realtime.speech','realtime.translate'].includes(action)) {
        const dispatch = {};
        return client.legatusDispatch(dispatch, () => runApiInvocation(client, invocation, emit, dispatch));
    }
    return runApiInvocation(client, invocation, emit);
}

export function operationCatalog() {
    const startsJob = new Set([...responseCreates, 'responses.pilot', 'responses.steer', 'responses.lanes', 'batches.create', 'sessions.create', 'sessions.events.create',
        'automations.invocations.create', 'workspace.trigger']);
    const catalog = Object.fromEntries([...operations].map(([name, { kind, id, params, required, requiredArrays = [] }]) =>
            [name, { kind, id, parameters: params, required: [...required, ...requiredArrays],
                ...(requiredArrays.length ? { requestTypes: Object.fromEntries(requiredArrays.map(field => [field, 'array'])) } : {}),
                usesNetwork: true, mutatesRemoteState: [write, 'transfer', 'voice'].includes(kind) &&
                    !['embeddings.create', 'moderations.create', 'decisions.create', 'images.generate', 'images.edit', 'audio.transcriptions.create',
                        'provenance.create'].includes(name), startsJob: startsJob.has(name),
                ...(inputActions.has(name) ? { inputFile: name === 'containers.files.create' ? 'or file_id' : true } : {}),
                ...(fileOutputKinds.has(kind) ? { outputFile: true } : {}),
                ...(streamCapableActions.has(name) ? { optionalStream: true } : {}),
                ...(name === 'models.list' ? { bufferedEquivalent: 'openai-api.ps1 -Operation Models' } : {}) }]));
    Object.assign(catalog['realtime.translate'],{required:['model','language'],optional:['safetyIdentifier'],
        transport:'WebSocket',quality:'experimental',inputAudio:'24 kHz mono PCM16LE .pcm, 300 s maximum',
        outputAudio:'translated 24 kHz mono PCM16LE .pcm, transcript deltas if supplied',automaticReplay:false});
    Object.assign(catalog['realtime.speech'],{required:['model','input','voice'],transport:'WebSocket',quality:'experimental',
        output:'24 kHz mono signed PCM16 little endian, .pcm or locally wrapped .wav',exampleRequest:{model:'gpt-realtime-2.1-mini',voice:'marin',input:'Example'}});
    Object.assign(catalog['audio.speech.create'],{legacy:true,replacement:'realtime.speech',
        modelDates:{'tts-1':'2027-01-06','tts-1-hd':'2027-01-06','tts-1-1106':null,'tts-1-hd-1106':null,
            'gpt-4o-mini-tts':'2027-01-06','gpt-4o-mini-tts-2025-03-20':'2027-01-06','gpt-4o-mini-tts-2025-12-15':'2027-01-06'}});
    for(const action of ['models.retrieve','models.list']) catalog[action].observation='receipt.modelLifecycle';
    Object.assign(catalog['models.list'],{page:'receipt.pagination.nextPage',
        parameters:['limit','order','after'],localOptions:{max_pages:'1..100 (default 1)'}});
    catalog['admin.projects.rates.list'].observation='receipt.rateLimits.entries[].counters';
    for(const action of ['sessions.outcomeevaluations.list','sessions.outcomeevaluations.retrieve']){
        catalog[action].idRole=action.endsWith('.list')?'outcome_id':'evaluation_id';
        catalog[action].observation='receipt.evaluations';
    }
    catalog['environments.create'].localOptions = ['idempotencyKey'];
    catalog['environments.create'].lifetime='Prewarm 300 seconds before first attachment. Verify with prewarm.plan. Key retention 24h.';
    catalog['containers.retrieve'].idleLimit='receipt.containerLifetime, minutes after last_active_at';
    catalog['sessions.events.create'].localOptions = ['idempotencyKey'];
    for (const name of responseCounts) Object.assign(catalog[name], {
        localOptions: ['stableInstructions', 'countFromResponse'],
        countFromResponse: { source: 'standard Responses create request', receipt: 'receipt.inputCountRequest',
            omittedFields: [...inputCountOmissions] },
        bufferedEquivalent: 'openai-api.ps1 -Operation InputTokens (count-ready JSON; HTTP default, explicit CLI fallback)',
    });
    catalog['workspace.trigger'] = { kind: write, id: true, parameters: true, required: ['input'],
        optional: ['conversation_key'], localOptions: ['idempotencyKey'], credential: 'workspace-access-token',
        conversationLink: 'receipt.conversationLinkVerification' };
    catalog['workspace.status'] = { kind: read, id: true, parameters: true, required: ['run_id'], credential: 'workspace-access-token',
        optional:['expected'],localBinding:'Copy receipt.expected unchanged from the same run. Only run_id enters the URL.',
        conversationLink:'receipt.conversationLinkVerification',answer:'not returned by this endpoint',
        statusIssue: 'receipt.workspaceStatusIssue' };
    catalog['responses.pilot'] = { kind: 'pilot', id: false, parameters: true, required: ['model'],
        optional: ['turns', 'order', 'recoveryProject'], persistsRemoteResponse:'only with explicit recoveryProject', localOptions: pilotOptions, timeoutRangeSeconds: [1, 3600],
        mutatesRemoteState:true,storagePolicy:pilotStorage,
        syntheticOnly: true, syntheticInput: true, providerMetered: true };
    catalog['responses.lanes']={kind:write,id:false,parameters:true,required:['waves'],localOptions:pilotOptions,
        transport:'Responses WebSocket',timeoutRangeSeconds:[1,3600],mutatesRemoteState:true,providerMetered:true,automaticReplay:false,
        storagePolicy:{condition:'request.waves[][].response.store',otherwise:false},preview:'lanes.plan',
        exampleRequest:{waves:[[{key:'root',stream_id:'main',response:{model:'gpt-6.3-astra',input:'One line',max_output_tokens:128}}]]}};
    catalog['responses.steer'] = { kind: write, id: false, parameters: true, required: ['response'],
        optional: ['steer_input'], localOptions: steerOptions, transport: 'Responses WebSocket',
        interactive: 'Node entry with --interactive-steer and newline-delimited JSON input',
        mutatesRemoteState: true, persistsRemoteResponse: 'requested with response.store=true',
        unsupportedResponseFields: steeringUnsupportedFields,
        modelFamily: steeringModelFamily,
        incompatibleResponseOptions: ['bound conversation', 'automatic context compaction'],
        input: 'nonempty text or user messages with text, image or file content' };
    for (const action of ['responses.create', 'responses.multiagent.create']) {
        catalog[action].cacheDiagnostics = { request: 'prompt_cache_options.comparison_response_id', receipt: 'promptCache' };
    }
    for (const action of responseRetrieves) {
        catalog[action].cacheDiagnostics={localOption:'expectedCacheBaseline',receipt:'promptCache'};
        catalog[action].streamContinuation = { request: 'starting_after', requires: { stream: true } };
    }
    for (const action of ['automations.pause', 'automations.resume', 'responses.cancel', 'responses.multiagent.cancel', 'batches.cancel']) {
        catalog[action].effectReceipt = 'receipt.actionEffect.state';
    }
    for (const action of ['files.list', 'sessions.list', 'vectorstores.files.list']) {
        catalog[action].filterReceipt = 'receipt.listFilterVerification';
    }
    for (const action of Object.keys(catalog).filter(a=>a.startsWith('responses.multiagent.'))) {
        catalog[action].beta = 'responses_multi_agent=v1';
    }
    // Use the same authority as dispatch, including new organization reads.
    for (const action of adminActions) catalog[action].credential='openai-admin-api-key';
    for (const action of adminUsageActions) {
        Object.assign(catalog[action], { required: ['start_time'], page: 'receipt.pagination.nextPage' });
    }
    for (const action of [...settingsActions,...rulesActions,...limitActions,'admin.watermark.retrieve'])
        catalog[action].scope=catalog[action].id?'project':'organization';
    Object.assign(catalog['sessions.artifacts.recover'],{required:['environment_id','turn_id','path'],
        localOptions:['request.expected_sha256','request.expected_bytes','request.max_pages','request.subagent_id'],
        exampleRequest:{environment_id:'env_example',turn_id:'turn_example',path:'/workspace/outputs/review.txt'},
        observation:'receipt.artifactSelection',identity:'session_id'});
    catalog['sessions.artifacts.content'].localOptions=['request.expected_sha256','request.expected_bytes'];
    catalog['sessions.traces.list'].observation='receipt.traceObservation';
    catalog['skills.versions.content.retrieve'].localOptions=['request.expected_sha256'];
    for (const action of adminAlertActions) {
        Object.assign(catalog[action], { idShape: 'alertnotif_…', scope: 'notification owner', observation: 'receipt.healthAlert' });
    }
    catalog['environments.files.list'].page = 'receipt.pagination.nextPage';
    catalog['environments.files.create'].required = ['path'];
    catalog['environments.files.create'].input = 'Use inline base64 data or a Files API file_id with a destination inside /workspace.';
    catalog['vectorstores.create'].remoteWorkWhen = { request: 'file_ids', minItems: 1 };
    for (const action of ['sessions.create', 'sessions.update', 'sessions.retrieve']) {
        catalog[action].spendControl = { unit: 'USD cents', receipt: 'sessionBudget',
            ...(action === 'sessions.retrieve' ? {} : { request: 'spend_control.limit' }) };
    }
    for (const action of ['images.generate', 'images.edit']) {
        catalog[action].currentModels = ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'];
        catalog[action].outputFormats = Object.keys(imageOutputFormats);
        catalog[action].outputFile = 'optional, one image with explicit output_format';
    }
    for (const action of ['live.create', 'live.audio']) {
        catalog[action].currentModels = ['gpt-live-1.2','gpt-live-1.1'];
        catalog[action].speechEagerness=['low','medium','high'];
        catalog[action].deprecatedModels = { 'gpt-live-1': { shutdown: '2027-06-01', replacement: 'gpt-live-1.1' } };
    }
    catalog['uploads.transfer'].required = ['purpose', 'mime_type'];
    catalog['decisions.create'].required = ['model', 'input', 'questions'];
    catalog['decisions.create'].questionContract = { minItems: 1, maxItems: 400, required: ['type', 'instructions'],
        variants: { predicate: {}, choice: { choices: { minItems: 2, maxItems: 255, uniqueTypedValues: true } },
            score: { levels: { minItems: 2, maxItems: 10 } } },
        instructionParts: ['input_text', 'input_image', 'input_json'] };
    catalog['audio.transcriptions.create'].localOptions = ['inputFile','inputMediaType'];
    catalog['audio.transcriptions.create'].inputDuration = 'receipt.transcriptSourceAudio for measurable linear WAV/RF64';
    catalog['live.create'].required = ['transport'];
    catalog['live.audio'].mediaGuard = 'PCM starts only after session.started confirms model, format, store (default false) and requested options including voice and forwarding. Configuration conflict stops further input.';
    catalog['live.create'].requestShape = { transport: { type: 'webrtc', sdp: 'string', dcid:'0..65534 (optional, negotiated channel only)' },
        session: { model: 'string', wake_policy: { type: 'speech (optional)' }, idle_timeout_s: '5..60 (optional)' } };
    Object.assign(catalog['images.edit'],{mutatesRemoteState:true,
        storage:'JSON defaults to store:false. Use previous_request_id for a stored edit, encrypted_edit_state with a matching image for ZDR.'});
    catalog['images.edit'].localOptions = ['inputFile', 'inputMediaType', 'markupFile'];
    catalog['images.edit'].inputFile = 'local input file, previous_request_id or request.images with 1–16 file_id or HTTPS image_url references';
    catalog['images.edit'].localImageByteLimits = { inputFile: maxEditImageBytes, markupFile: maxMarkupBytes };
    catalog['batches.wait'].localOptions = ['outputDirectory', 'pollSeconds', 'verifyInputIds'];
    const daybreak = describeDaybreak();
    for (const action of [...daybreak.createActions, ...daybreak.updateActions]) {
        catalog[action].daybreak = { field: daybreak.field, programs: daybreak.programs,
            projectAccess: daybreak.projectAccess, matrix: daybreak.matrix,
            ...(action === 'sessions.update' ? { appliesTo: 'subsequent-turns', nullRestoresDefault: true } : {}) };
    }
    for (const [name, entry] of Object.entries(catalog)) {
        if(automationEffect(name))entry.futureWork=automationEffect(name);
        entry.schemaCoverage = 'partial';
        const example = bodyExamples.get(name);
        if (example) {
            entry.bodyRequired = Object.keys(example);
            entry.required.push(...entry.bodyRequired);
            entry.exampleRequest = { ...example };
            // Provenance of these hand-checked examples, not a runtime version requirement.
            entry.schemaSource = 'openai@7.82.1';
            if (entry.inputFile === true) entry.launcherSupplies = { file: 'inputFile' };
        }
        describeRequest(name,entry,uploadFields.get(name));
        expandedCatalog(name,entry);
        callCatalog(name,entry);
        entry.provider=providerRoute(name);
        entry.usesNetwork ??= true;
        entry.mutatesRemoteState ??= name === 'workspace.trigger';
        entry.startsJob ??= startsJob.has(name);
        entry.startsRemoteWork = entry.startsJob || providerWorkActions.has(name) || Boolean(entry.remoteWorkWhen);
        entry.credential ??= 'openai-project-api-key';
        entry.credentialSources = entry.credential === 'workspace-access-token'
            ? { node: 'OPENAI_WORKSPACE_AGENT_ACCESS_TOKEN', powershell: 'WorkspaceToken parameter, environment, or configured Windows store' }
            : entry.credential === 'openai-admin-api-key'
                ? { node: 'OPENAI_ADMIN_KEY', powershell: 'OPENAI_ADMIN_KEY process environment only' }
                : { node: 'OPENAI_API_KEY', powershell: 'environment or Windows Credential Manager according to CredentialSource' };
        if(entry.credential==='openai-project-api-key'&&!['responses.pilot','responses.steer','responses.lanes','live.audio','realtime.speech','realtime.translate'].includes(name))
            entry.credentialSources.workloadIdentity='Explicit LEGATUS_WIF_* project and token provider for SDK HTTP only';
        entry.cost = 'provider-dependent';
    }
    return catalog;
}

let catalogueRevision;
export function operationCatalogueRevision() {
    catalogueRevision ??= createHash('sha256').update(JSON.stringify(operationCatalog())).digest('hex').slice(0, 16);
    return catalogueRevision;
}

async function runApiInvocation(client, invocation, emit, apiDispatch) {
    const { action, id, inputFile, outputFile, checkpointPath, eventFile, stopOnTurn, turnId } = invocation;
    let parsed, method, call;
    try {
        parsed = parseInvocation(invocation);
        method = resolveOperation(client, parsed.operation);
        if(parsed.operation.call)call=await planCall(action,id,structuredClone(parsed.params),client);
    } catch (error) { return emitPreflight(action, error, emit); }
    const { operation, streaming, responseStream, params, daybreak, inputCountRequest } = parsed;
    const creatingSession = action === 'sessions.create';
    const trackedCreation = creatingSession && Boolean(daybreak);
    const startingAfter = params.starting_after;
    if (responseStream && startingAfter !== undefined && (!responseRetrieves.has(action) || !streaming ||
        !Number.isSafeInteger(startingAfter) || startingAfter < 0)) {
        return emitPreflight(action, Error('starting_after requires streamed responses.retrieve or responses.multiagent.retrieve and a nonnegative sequence number.'), emit);
    }
    const transcript = responseStream && streaming ? trackResponseStream(startingAfter) : null;
    const streamContent = transcript && trackResponseContent({ resumed: startingAfter !== undefined });
    const suppliedClientId = invocation.clientRequestId;
    const clientRequestId = suppliedClientId || randomUUID();
    const sessionId = idsFor(action, id, params);
    const idempotencyKey = ['sessions.events.create','environments.create'].includes(action) ? invocation.idempotencyKey || randomUUID() : undefined;
    const receipt = { action, clientRequestId, sessionId, idempotencyKey, requestedId: id || undefined,
        ...(automationEffect(action)?{futureWork:automationEffect(action)}:{}),
        projectHint: safeToken(invocation.projectHint), credentialRoute: adminActions.has(action) ? 'openai-admin-api-key' : client?.legatusIdentity?'workload-identity':'openai-project-api-key',
        sourceMethod: operation.extended||operation.call?(operation.kind==='write'?'POST':'GET'):operation.kind === 'wait' || adminActions.has(action) ||
            (operation.kind === read && ['list', 'retrieve'].includes(operation.method))
            ? 'GET' : (responseCreates.has(action) || action==='sessions.create' || responseCounts.has(action)) ? 'POST' : undefined,
        ...(adminUsageActions.has(action) ? { usageQuery: { startTime: params.start_time, endTime: params.end_time,
            bucketWidth: params.bucket_width ?? '1d',
            groupedBy: params.group_by, projectIds: params.project_ids,
            ...(action==='admin.usage.costs'?{apiSource:params.api_source,page:params.page??null,
                filters:Object.fromEntries(Object.keys(params).filter(k=>!['start_time','end_time','bucket_width','group_by',
                    'project_ids','page','limit','api_source'].includes(k)).map(k=>[k,true]))}:{}) } } : {}),
        ...(responseCreates.has(action) ? { requestedModel: safeModel(params.model),storageIntent:storageIntent(action,params),
            ...(params.model != null && !safeModel(params.model) ? {modelIdentity:{state:'invalid-request'}} : {}), requestedEffort: safeToken(params.reasoning?.effort),
            storeRequested: typeof params.store === 'boolean' ? params.store : undefined,
            inputCoverage: describeFileInputs(params.input) } : {}),
        ...(action === 'images.edit' ? {imageEdit:{transport:inputFile?'multipart':'json',storage:'unverified',
            continuation:params.previous_request_id?'stored':params.encrypted_edit_state?'encrypted':'initial'}}:{}),
        ...(action === 'images.edit' && typeof params.store === 'boolean' ?
            { storeRequested: params.store } : {}),
        ...(creatingSession ? { requestedModel: safeModel(params.agent?.model), requestedEffort: safeToken(params.agent?.reasoning?.effort) } : {}),
        ...(daybreak ? { daybreak } : {}),
        ...(inputCountRequest ? { inputCountRequest } : {}),
        inputFileId: action === 'batches.create' ? identifier(params.input_file_id) : undefined,
        containerId: identifier(params.container_id) || (action.startsWith('containers.') &&
            !operation.required.includes('container_id') ? id || undefined : undefined),
        uploadId: action.startsWith('uploads.') ? id || undefined : undefined };
    const deadlineAt = performance.now() + invocation.timeoutSeconds * 1000;
    const signal = AbortSignal.timeout(invocation.timeoutSeconds * 1000);
    const checkDispatch = () => checkDispatchDeadline(signal, deadlineAt);
    // SDK serialization and identity exchange may also take time after preflight.
    if (apiDispatch) apiDispatch.before = checkDispatch;
    function mediaTiming(started, phase) {
        const now = performance.now();
        if (!signal.aborted && now <= deadlineAt) return;
        receipt.mediaDeadline = { phase, timeoutSeconds:invocation.timeoutSeconds,
            elapsedMs: Math.round(now-started), overrunMs: Math.max(0, Math.ceil(now-deadlineAt)),
            localOnly:true, retry:false };
    }
    const options = { headers: { 'X-Client-Request-Id': clientRequestId }, signal, maxRetries: 0 };
    if (idempotencyKey) {
        receipt.requestSha256 = createHash('sha256').update(JSON.stringify({action,id,params})).digest('hex');
        params['Idempotency-Key'] = idempotencyKey;
    }
    const environment = params.environment;
    if (action==='sessions.create' && environment?.environment_id) {
        receipt.environmentReuse = { requestedId:identifier(environment.environment_id),
            isolation:'shared-state-possible', binding:'unconfirmed', verifyBeforeReuse:true };
    }

    let checkpoint;
    let dispatch = 'not-attempted';
    let upload;
    let uploadEvidence;
    let inputHandle;
    let eventOutput;
    let eventOutputFailed = false;
    let releaseOutputs;
    let observedEventPrefix = 0;
    let stage = 'prepare';
    let finalResult;
    const warnings = [];
    let eventsSinceSync = 0;
    const eventHash = createHash('sha256');
    let eventBytes = 0;
    async function record(phase, fields = {}) {
        if (!checkpoint) return;
        await checkpoint.writeFile(JSON.stringify({ ...receipt, ...fields, phase, at: new Date().toISOString() }) + '\n');
        await checkpoint.sync();
    }
    async function recordResult(phase, fields) {
        try { await record(phase, fields); }
        catch (error) { warnings.push({ resource: 'checkpoint', phase, ...errorDetails(error) }); }
    }
    async function emitEvent(event, terminal, observation) {
        const withheld = observation?.deliver === false;
        const disposition = observation?.disposition;
        const eventRecord = { ...(transcript && startingAfter!==undefined ? {responseId:id,startingAfter}:{}), kind: withheld ? 'stream-observation' : 'event', event,
            ...(responseStream && responseTerminal.has(event.type) && receipt.responseOutputVerification
                ? { responseOutputVerification: receipt.responseOutputVerification } : {}),
            ...(responseStream && responseTerminal.has(event.type) && receipt.responseOutputKinds
                ? { responseOutputKinds: receipt.responseOutputKinds } : {}),
            ...(disposition && disposition !== 'in-order' ? { streamDisposition: disposition } : {}) };
        if (!eventOutput) {
            if (!withheld) await emit(eventRecord);
            return !withheld;
        }
        if (eventOutputFailed) return false;
        try {
            const line = Buffer.from(JSON.stringify(eventRecord) + '\n');
            await eventOutput.writeFile(line);
            if (transcript) {
                eventHash.update(line);
                eventBytes += line.length;
            }
            observedEventPrefix++;
            if (terminal) await eventOutput.sync();
            return !withheld;
        } catch (error) {
            eventOutputFailed = true;
            warnings.push({ resource: 'events', phase: 'append', ...errorDetails(error) });
            return false;
        }
    }

    async function syncResponseEvents() {
        if (!eventOutput || eventOutputFailed || !transcript || !eventsSinceSync) return;
        try {
            await eventOutput.sync();
            transcript.synced();
            if (checkpointPath && path.dirname(path.resolve(checkpointPath)) === path.dirname(path.resolve(eventFile))) {
                receipt.eventJournal = { basename: path.basename(eventFile), prefixBytes: eventBytes,
                    sha256: eventHash.copy().digest('hex') };
            }
            eventsSinceSync = 0;
        } catch (error) {
            eventOutputFailed = true;
            warnings.push({ resource: 'events', phase: 'sync', ...errorDetails(error) });
        }
    }

    try {
        const batchOutput = operation.kind === 'wait' ? invocation.outputDirectory : undefined;
        requireOrdinaryWindowsPath(batchOutput);
        const artifacts = [outputFile, ...batchDestinations(batchOutput).map(file => file.path)].filter(Boolean);
        if (inputFile) {
            requireOrdinaryWindowsPath(inputFile);
            inputHandle = await open(inputFile, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
            const uploadField = uploadFields.get(action);
            if (uploadField) {
                if (Object.hasOwn(params, uploadField)) throw Error('Supply local upload data through -InputFile.');
                const inputInfo = await inputHandle.stat({ bigint: true });
                const byteLimit = action === 'provenance.create' ? 50 * 1024 * 1024
                    : action === 'uploads.parts.create' ? uploadPartBytes : maxUploadBytes;
                if (!inputInfo.isFile() || inputInfo.size < 1n || inputInfo.size > BigInt(byteLimit)) {
                    throw Error('Select a nonempty regular file within the operation’s local byte limit.');
                }
                const type = action==='audio.transcriptions.create'?transcriptType(inputFile,invocation.inputMediaType):
                    invocation.inputMediaType || (['provenance.create', 'images.edit'].includes(action)
                    ? provenanceMedia.get(path.extname(inputFile).toLowerCase()) : undefined);
                if (action === 'images.edit' && !['image/png', 'image/jpeg', 'image/webp'].includes(type)) {
                    throw Error('Image editing accepts a PNG, JPEG or WebP input file.');
                }
                if (action === 'provenance.create' && !type) throw Error('Specify -InputMediaType for this provenance file.');
                if (action === 'images.edit') {
                    const image = await preparedImage(client, inputFile, inputHandle, inputInfo, type, maxEditImageBytes, signal);
                    params[uploadField] = image.upload;
                    uploadEvidence = { sourceBytes: image.bytes, sourceSha256: image.sha256, imageInput: image.validation };
                } else {
                    const expectedBytes = Number(inputInfo.size);
                    if (action==='audio.transcriptions.create' && params.model==='gpt-4o-transcribe-diarize' &&
                        params.chunking_strategy==null && (await measureTranscriptAudio(inputHandle,expectedBytes,signal)).seconds>30)
                        throw Error('Use chunking_strategy with diarization for audio longer than 30 seconds.');
                    upload = inputHandle.createReadStream({ start: 0, end: expectedBytes - 1, autoClose: false });
                    async function* observedUpload() {
                        const hash = createHash('sha256');
                        let bytes = 0;
                        for await (const chunk of upload) {
                            bytes += chunk.length;
                            hash.update(chunk);
                            yield chunk;
                        }
                        const transcriptSourceAudio = action === 'audio.transcriptions.create'
                            ? await measureTranscriptAudio(inputHandle, bytes, signal) : undefined;
                        const current = await inputHandle.stat({ bigint: true });
                        if (bytes !== expectedBytes || current.size !== inputInfo.size ||
                            current.mtimeNs !== inputInfo.mtimeNs || current.ctimeNs !== inputInfo.ctimeNs) {
                            throw Error('Upload input changed or was incomplete during transfer.');
                        }
                        uploadEvidence = { sourceBytes: bytes, sourceSha256: hash.digest('hex'),
                            ...(action==='audio.transcriptions.create'&&type?{uploadMediaType:type}:{}),
                            ...(transcriptSourceAudio ? { transcriptSourceAudio } : {}) };
                    }
                    const file = client.constructor.toStreamingFile(observedUpload(), path.basename(inputFile), type ? { type } : undefined);
                    params[uploadField] = uploadField === 'files' ? [file] : file;
                }
            }
        }
        if (invocation.markupFile) receipt.markup = await addImageMarkup(client, invocation.markupFile, params, signal);
        // Validate the actual application payload after launcher substitutions.
        checkRequestFields(action,params,Boolean(inputFile));
        if(inputFile && uploadFields.has(action) && !params[uploadFields.get(action)])
            throw Error('Missing local upload content.');
        let targets;
        [checkpoint, eventOutput, targets, releaseOutputs] = await preflightLocalOutputs(checkpointPath, eventFile, artifacts, warnings);
        checkDispatch();
        if (operation.kind === 'transfer') {
            const data = await transferUpload(client, inputHandle, inputFile, params, options, async (name, makeRequest) => {
                checkDispatch();
                stage = name;
                dispatch = 'attempted';
                delete receipt.httpStatus;
                delete receipt.headers;
                const response = await makeRequest().asResponse();
                dispatch = 'response-received';
                receipt.httpStatus = response.status;
                receipt.headers = headersOf(response.headers);
                await recordResult('http_received');
                assertRepresentation(response, name === 'upload_create' ? [200, 201] : [200]);
                return readJsonResponse(response);
            }, receipt, (phase, extra) => phase === 'upload_completed' ? recordResult(phase, extra) : record(phase, extra));
            finalResult = { receipt, data };
            return;
        }
        if(action==='realtime.translate'){
            stage='realtime-translation';
            await record('translation_connecting');
            checkDispatch();
            const data=await translate(client.WebSocketTransport,client.apiKey,params,inputHandle,signal,receipt,
                targets.get(outputFile),outputFile,()=>{checkDispatch(); dispatch='attempted';},mediaTiming);
            receipt.nextStep='inspect-audio-and-translation';
            await recordResult('translation_published',{bytes:data.bytes,sha256:data.sha256});
            finalResult={receipt,data};
            return;
        }
        if(action==='realtime.speech'){
            stage='realtime-speech';
            await record('speech_connecting');
            checkDispatch();
            const data=await renderSpeech(client.WebSocketTransport,client.apiKey,params,signal,receipt,
                targets.get(outputFile),outputFile,()=>{checkDispatch(); dispatch='attempted';},mediaTiming);
            const review=receipt.speechUsageVerification?.state==='unverified';
            receipt.nextStep=review?'review':'inspect-audio';
            if(review)process.exitCode=1;
            await recordResult('speech_published',{bytes:data.bytes,sha256:data.sha256});
            finalResult={receipt,data};
            return;
        }
        if (operation.kind === 'voice') {
            stage = 'live-audio';
            const data = await runLiveAudio(client.WebSocketTransport, client.apiKey, inputHandle, outputFile,
                params, signal, receipt, async (phase, extra) => {
                    if (phase === 'live_connection_attempted') { checkDispatch(); dispatch = 'attempted'; return; }
                    if (phase === 'live_closed') return recordResult(phase, extra);
                    await record(phase, extra);
                }, targets.get(outputFile),mediaTiming);
            if(receipt.mediaDeadline) await recordResult('audio_finalized',{outputPublished:data.outputPublished});
            finalResult = { receipt, data };
            if (!data.sessionClosed) {
                receipt.outcomeUnconfirmed = true;
                process.exitCode = 1;
            }
            if (!data.inputComplete || !data.outputComplete || data.usageError) process.exitCode = 1;
            if(data.usageError || receipt.liveDelegations?.state==='review')receipt.nextStep='review';
            return;
        }
        if (operation.kind === 'wait') {
            await record('wait_started');
            checkDispatch();
            const result = await waitForBatch(client, invocation, options, receipt, (phase, fields) =>
                phase === 'downloaded' ? record(phase, fields) : recordResult(phase, fields), state => {
                if (state==='attempted') checkDispatch();
                stage = 'batch-wait';
                dispatch = state;
            }, warnings, targets);
            await recordResult('batch_wait_ended', { outcome: result.outcome, artifactVerification: result.artifactVerification?.state });
            finalResult = { receipt, data: result };
            if (result.outcome !== 'completed') process.exitCode = 1;
            return;
        }
        if(action==='sessions.artifacts.recover'){
            stage='artifact-selection';
            await record('dispatch_pending');
            const call=async(name,resource,query)=>{
                const fn=resolveOperation(client,operations.get(name));
                checkDispatch();
                dispatch='attempted';
                const response=await fn(resource,query,{...options,headers:{'X-Client-Request-Id':randomUUID()}}).asResponse();
                dispatch='response-received';
                receipt.httpStatus=response.status;
                receipt.headers=headersOf(response.headers);
                assertRepresentation(response,[200]);
                return name.endsWith('.content')?response:readJsonResponse(response);
            };
            const saved=await recoverArtifact(id,params,call,async(artifact,session,expectedBytes,expectedDigest)=>{
                stage='download';
                if(expectedBytes>maxDownloadBytes)throw Error('Artifact exceeds the local download budget.');
                const response=await call('sessions.artifacts.content',artifact,{session_id:session});
                return saveDownload(response,outputFile,signal,{target:targets.get(outputFile),expectedBytes,expectedDigest});
            },receipt,recordResult);
            await recordResult('downloaded',{bytes:saved.bytes,sha256:saved.sha256});
            finalResult={receipt,data:saved};
            return;
        }
        const skillZip=action==='skills.versions.content.retrieve'||action==='skills.content.retrieve';
        const artifactContent=action==='sessions.artifacts.content';
        const wireParams=skillZip?{skill_id:params.skill_id}:artifactContent?{session_id:params.session_id}:params;
        if(call) Object.assign(options.headers,call.headers);
        if(call?.dcid!==undefined)options.query={...options.query,dcid:call.dcid};
        const args = call?[...(operation.id?[id]:[]),...(operation.method==='hangup'?[]:[call.body]),options]:
            action==='models.list' ? [{...options,query:modelQuery(params)}] :
            [...(operation.id ? [id] : []), ...(operation.params&&action!=='skills.content.retrieve' ? [wireParams] : []), options];
        await record('dispatch_pending');
        checkDispatch();
        stage = 'request';
        if(action==='environments.create'&&params.environment?.type==='openai_hosted')
            receipt.prewarm={submittedAt:new Date().toISOString(),unattachedSeconds:300,keyRetentionSeconds:86400};
        dispatch = 'attempted';
        if (daybreak) daybreak.acceptanceState = 'unconfirmed';
        const transport = {};
        let request, response;
        try {
            response = await transportObservation.run(transport, () => {
                request = method(...args);
                return request.asResponse();
            });
        } catch (error) {
            if (transport.failure && !Number.isInteger(error?.status)) {
                // Transport evidence alone cannot confirm the effect of a write.
                receipt.httpErrorObservation = transport.failure;
            }
            throw error;
        }
        dispatch = 'response-received';
        Object.assign(receipt, {
            httpStatus: response.status, headers: headersOf(response.headers),
            headerObservedAt: new Date().toISOString(), headerScope: 'response-observation',
        });
        if(adminActions.has(action)&&/^org[-_][\w-]{1,190}$/.test(receipt.headers['openai-organization']??''))
            receipt.organizationId=receipt.headers['openai-organization'];
        if(!adminActions.has(action)&&/^proj_[\w-]{1,190}$/.test(response.headers.get('OpenAI-Project')??''))
            receipt.projectId=response.headers.get('OpenAI-Project');
        await recordResult('http_received');
        const successStatuses = operation.emptyStatus === 202 ? [202]
            : operation.kind === read || streaming || [download, render].includes(operation.kind) ? [200]
            : operation.emptyStatus ? [200, operation.emptyStatus] : [200, 201];
        assertRepresentation(response, successStatuses);
        if(call){
            stage='call-control';
            const data=await receiveCall(response,call,receipt,readJsonResponse,signal);
            await recordResult('call_control_received');
            finalResult={receipt,data};
            return;
        }
        if (daybreak && response.ok) daybreak.acceptanceState = 'accepted';
        if ([download, render].includes(operation.kind)) {
            stage = 'download';
            const speech = action === 'audio.speech.create' ? speechOutput(response, params) : undefined;
            const saved = await saveDownload(response, outputFile, signal, {
                skillZip, expectedDigest:skillZip||artifactContent?params.expected_sha256:undefined,
                expectedBytes:artifactContent?params.expected_bytes:undefined,
                speech, recording: action === 'live.sessions.downloadrecording', target: targets.get(outputFile),
            });
            if(artifactContent) receipt.artifactSelection={state:'downloaded-by-id',sessionId:params.session_id,artifactId:id,
                length:params.expected_bytes===undefined?'unverified':'matched',content:params.expected_sha256?'matched':'unverified',localSha256:saved.sha256};
            if(skillZip) receipt.skillBundle={...saved.archive,skillId:params.skill_id??id,version:params.skill_id?id:null,
                selection:params.skill_id?'pinned':'provider-default',sha256:saved.sha256,
                comparison:params.expected_sha256?'matched':'unverified',execution:false};
            if (saved.media?.format === 'opus') {
                receipt.mediaCompletion = saved.media.completion;
                if (saved.media.completion !== 'ogg-eos-verified') process.exitCode = 1;
            }
            await recordResult('downloaded', { bytes: saved.bytes });
            finalResult = { receipt, data: saved };
            return;
        }

        if (!streaming) {
            stage = 'response-body';
            if (action === 'sessions.events.create') {
                receipt.eventAcceptance = 'unverified';
                if (response.status !== operation.emptyStatus) throw Error('Expected HTTP 202 for session event acceptance.');
            }
            let result = await readJsonResponse(response, response.status === operation.emptyStatus);
            if(action==='models.list'){
                const scope=()=>JSON.stringify([client.project,client.organization]);
                const selected=scope();
                result=await collectModels(params,result,response,async query=>{
                    if(scope()!==selected) throw Error('Model inventory client scope changed.');
                    const next=await transportObservation.run(transport,()=>method({...options,query}).asResponse());
                    assertRepresentation(next,[200]);
                    return {page:await readJsonResponse(next),response:next};
                },receipt);
            }
            if (action === 'sessions.events.create') {
                if (result !== null) throw Error('Session event acceptance returned an unexpected body.');
                receipt.eventAcceptance = 'accepted';
            }
            if (uploadEvidence?.transcriptSourceAudio) receipt.transcriptSourceAudio = uploadEvidence.transcriptSourceAudio;
            if (uploadEvidence?.uploadMediaType) receipt.uploadMediaType=uploadEvidence.uploadMediaType;
            captureResourceScope(action,params,result,receipt);
            const pagination = verifyResult(action, id, params, result, operation, receipt);
            if (pagination) receipt.pagination = pagination;
            if (action === 'moderations.create') {
                const reason = moderationIssue(result, moderationProfileFor(params));
                receipt.moderationVerification = reason ? { state: 'unverified', reason } : { state: 'verified' };
                if (reason) process.exitCode = 1;
            }
            if (trackedCreation) verifyDaybreakSession(daybreak, result);
            if (action !== 'files.create' && action !== 'models.retrieve') Object.assign(receipt, safeState(result));
            if (result?.object === 'vector_store' && receipt.vectorStoreVerification?.state === 'unverified') {
                receipt.observedResourceStatus = receipt.resourceStatus;
                delete receipt.resourceStatus;
                receipt.resourceStatusClassification = 'unverified';
            }
            if (receipt.resourceStatusClassification === 'unknown') process.exitCode = 1;
            recordActionEffect(action, result, receipt);
            if (result?.object === 'response') {
                recordResponseOutput(receipt, result, params);
                recordResponseScope(receipt, params, result);
            }
            if (['sessions.create', 'sessions.retrieve', 'sessions.update'].includes(action) || responseStream) {
                observeDaybreak(receipt, result, 'api-resource');
                if (action === 'sessions.update' && daybreak?.requestedProgram &&
                    receipt.daybreak.configurationState !== 'confirmed') process.exitCode = 1;
                if (creatingSession || receipt.daybreak && action.startsWith('sessions.')) {
                    if (safeModel(result?.agent?.model)) receipt.reportedModel = result.agent.model;
                    if (safeToken(result?.agent?.reasoning?.effort)) receipt.reportedEffort = result.agent.reasoning.effort;
                }
                if (responseStream) {
                    const safetyOutcome = responseSafetyOutcome(result);
                    if (safetyOutcome) receipt.safetyOutcome = safetyOutcome;
                }
            }
            if (upload) {
                if (!uploadEvidence) throw Error('The SDK did not establish a complete local upload source.');
                Object.assign(receipt, uploadEvidence);
                if (action === 'files.create') {
                    receipt.fileId = checkUploadedFile(result, receipt, uploadEvidence.sourceBytes,
                        { filename: path.basename(inputFile), purpose: params.purpose });
                    Object.assign(receipt, safeState(result));
                    if (receipt.resourceStatusClassification === 'unknown') process.exitCode = 1;
                }
            }
            if (result?.object === 'response' || responseCompactions.has(action)) {
                recordResponseUsage(receipt, result, responseCompactions.has(action));
            }
            if (responseStream) {
                tierEvidence(receipt,params,result);
                observeResponse(receipt,result,params);
            }
            if (creatingSession) {
                agentEvidence(receipt,params,result);
                if (receipt.agentConfiguration.issues.length) process.exitCode = 1;
            }
            if (responseStream) recordCacheDiagnostics(receipt, result, invocation.expectedCacheBaseline??params.prompt_cache_options?.comparison_response_id,responseRetrieves.has(action));
            if (['sessions.create', 'sessions.update', 'sessions.retrieve'].includes(action)) {
                recordSessionBudget(receipt, result, params.spend_control);
                if (['mismatch', 'not-reported'].includes(receipt.sessionBudget?.verification)) process.exitCode = 1;
            }
            if (result?.object === 'response') {
                recordResponseModel(receipt, result.model);
                receipt.responseCompletion = result.status === 'completed'
                    ? receipt.responseOutputVerification?.state === 'unverified' || receipt.responseUsageVerification?.state === 'unverified' ||
                        receipt.promptCache?.comparison.state==='review' || receipt.historyIssue || receipt.storeVerification === 'conflicting' ? 'review-required' : 'completed'
                    : responseStatuses.has(result.status) ? result.status : 'unconfirmed';
            } else if (safeModel(result?.model)) receipt.reportedModel = result.model;
            if (safeToken(result?.reasoning?.effort)) receipt.reportedEffort = result.reasoning.effort;
            if (result?.object === 'response' || ['sessions.create', 'sessions.update', 'sessions.retrieve'].includes(action)) {
                recordNextStep(receipt, result.status, result.object !== 'response');
            }
            if (action === 'sessions.create') {
                receipt.sessionId = identifier(result?.id);
                if (!receipt.sessionId) throw Error('Session identity missing from create response.');
            }
            if (imageActions.has(action)) {
                const requestedCount = params.n ?? 1;
                const completion = result.data.length === requestedCount ? 'complete' :
                    result.data.length < requestedCount ? 'partial' : 'count-mismatch';
                receipt.imageOutput = { requestedModel: safeModel(params.model), requestedFormat: safeToken(params.output_format),
                    requestedSize: safeToken(params.size), reportedSize: safeToken(result.size), sizes: [],
                    reportedFormat: safeToken(result.output_format), requestedCount, count: result.data.length, completion };
                const expectedFormat = params.output_format ?? result.output_format;
                const knownFormat = typeof expectedFormat === 'string' && Object.hasOwn(imageOutputFormats, expectedFormat);
                let formatVerification = 'unverified';
                if (params.output_format != null && result.output_format != null && params.output_format !== result.output_format) {
                    formatVerification = 'mismatch';
                } else if (!outputFile) {
                    try {
                        for (const image of result.data) {
                            const bytes = image.b64_json && Buffer.from(image.b64_json, 'base64');
                            const format = knownFormat ? expectedFormat : bytes && rasterFormat(bytes);
                            const details = bytes && format && verifyImageStructure(bytes, format, client.SaxesParser);
                            receipt.imageOutput.sizes.push(imageSizeEvidence(details, params.size, result.size));
                        }
                        if (knownFormat && result.data.every(image => image.b64_json)) formatVerification = 'verified';
                    } catch (error) {
                        formatVerification = 'mismatch';
                        receipt.imageOutput.formatDiagnostic = error.message;
                    }
                }
                receipt.imageOutput.formatVerification = formatVerification;
                if (completion !== 'complete' || formatVerification === 'mismatch' ||
                    receipt.imageOutput.sizes.some(size => size.state === 'mismatch')) process.exitCode = 1;
            }
            if (action === 'live.create') {
                receipt.requestedModel = safeModel(params.session?.model);
                receipt.reportedModel = safeModel(result?.session?.model);
                receipt.modelIdentity = modelIdentityObservation(params.session?.model, result?.session?.model);
                receipt.liveSessionId = identifier(result?.session?.id);
                if (!receipt.liveSessionId || result?.transport?.type !== 'webrtc' ||
                    typeof result.transport.sdp !== 'string' || !result.transport.sdp) {
                    throw Error('Live creation did not return a session and WebRTC answer.');
                }
                receipt.resourceStatus = 'negotiated';
                receipt.storeRequested=params.session?.store??false;
                liveEvidence(receipt,params,result);
            }
            if (action === 'uploads.create' || action === 'uploads.complete' || action === 'uploads.cancel') {
                const state = { 'uploads.create': 'pending', 'uploads.complete': 'completed', 'uploads.cancel': 'cancelled' }[action];
                checkUpload(result, id, action === 'uploads.create' ? params.bytes : undefined, state, receipt);
                receipt.uploadId = result.id;
                if (action === 'uploads.complete') receipt.fileId = checkCompletedFile(result, receipt);
                else checkUploadMetadata(result, action === 'uploads.create' ? params : undefined);
            }
            if (action === 'uploads.parts.create') {
                if (result?.object !== 'upload.part' || result.upload_id !== id || !identifier(result.id)) {
                    throw Error('Upload part did not identify the expected upload.');
                }
                receipt.partId = result.id;
            }
            if (action === 'provenance.create') {
                const mediaType = (invocation.inputMediaType ?? provenanceMedia.get(path.extname(inputFile).toLowerCase()))?.toLowerCase();
                const reason = provenanceIssue(result, mediaType);
                receipt.provenanceVerification = reason ? { state: 'unverified', reason } : { state: 'verified' };
                if (reason) process.exitCode = 1;
            }
            if (action === 'containers.create') receipt.containerId = identifier(result?.id);
            if (action === 'containers.files.create') receipt.containerFileId = identifier(result?.id);
            stage = 'output';
            if (imageActions.has(action) && outputFile) {
                const image = await saveImage(result, params.output_format, outputFile, signal, client.SaxesParser,
                    targets.get(outputFile), receipt.imageOutput);
                receipt.imageOutput.formatVerification = 'verified';
                await recordResult('image_saved', { bytes: image.bytes, format: image.format, sha256: image.sha256 });
                finalResult = { receipt, data: { image, usage: result.usage, svg_usage: result.svg_usage } };
                return;
            }
            if(acceptActions.has(action))receipt.resultBinding=resultBinding(action,
                action==='provenance.create'?{sourceSha256:receipt.sourceSha256,
                    mediaType:(invocation.inputMediaType??provenanceMedia.get(path.extname(inputFile).toLowerCase()))?.toLowerCase()}:params,result);
            await recordResult(response.status === 202 ? 'accepted' : 'response_received');
            finalResult = { receipt, data: result ?? null };
            if (['mismatch', 'not-reported'].includes(receipt.sessionBudget?.verification) ||
                (action === 'sessions.update' && daybreak?.requestedProgram &&
                    receipt.daybreak.configurationState !== 'confirmed')) finalResult.kind = 'result';
            return;
        }

        stage = 'stream';
        if (!streamMedia.test(response.headers.get('content-type') ?? '')) {
            throw Error('API returned an unexpected content type for an event stream.');
        }
        const data = client.readResponseEvents ? client.readResponseEvents(response, signal, receipt) : await request;
        await recordResult('stream_open');
        await emit({ kind: 'receipt', receipt });
        let end = 'stream-ended';
        let outcome;
        let lastTerminalTurn;
        let selectedTurnId = turnId;
        const evaluator=outcomeTracker(action==='sessions.create'?outcomePolicy(params.events):undefined);
        let createdSessionObserved = false;
        for await (const event of data) {
            if (responseStream) {
                if (event.response !== undefined && event.response?.object !== 'response') {
                    throw Error('Stream event did not identify a Response object.');
                }
                const state = { ...safeState(event.response), eventType: safeToken(event.type),
                    sequenceNumber: event.type !== 'keepalive' && Number.isSafeInteger(event.sequence_number)
                        && event.sequence_number >= 0 ? event.sequence_number : undefined };
                if (state.resourceId && (!state.resourceId.startsWith('resp_') || (id && state.resourceId !== id) ||
                    (receipt.resourceId && state.resourceId !== receipt.resourceId))) {
                    throw Error('Event response identity changed.');
                }
                if (state.resourceId && !receipt.resourceId) {
                    receipt.resourceId = state.resourceId;
                    await recordResult('response_observed', { resourceId: state.resourceId });
                }
                const previousCursor = receipt.streamIntegrity?.lastDurableContiguousSequence;
                const observation = transcript.observe(event);
                const latest = transcript.latest;
                if (latest !== undefined) receipt.sequenceNumber = latest;
                if (!observation.deliver) {
                    receipt.streamIntegrity = transcript.snapshot();
                    if (previousCursor !== receipt.streamIntegrity.lastDurableContiguousSequence) {
                        await recordResult('stream_progress', { cursorRetracted: true });
                    }
                    await emitEvent(event, false, observation);
                    if (eventOutput && ++eventsSinceSync >= 64) await syncResponseEvents();
                    continue;
                }
                const terminal = responseTerminal.has(event.type);
                if (terminal) {
                    if (event.type !== 'error' &&
                        (!state.resourceId?.startsWith('resp_') || state.resourceStatus !== event.type.slice('response.'.length))) {
                        throw Error('Terminal event did not identify the expected response and status.');
                    }
                }
                if (state.resourceStatus) receipt.resourceStatus = state.resourceStatus;
                streamContent.observe(event);
                if (event.response) recordResponseScope(receipt,params,event.response);
                if (terminal && event.response?.object === 'response' && state.resourceId) {
                    // Keep the terminal evidence even if the client stops before stream_ended.
                    recordResponseModel(receipt, event.response.model);
                    if (safeToken(event.response.reasoning?.effort)) receipt.reportedEffort = event.response.reasoning.effort;
                    recordResponseOutput(receipt, event.response, params);
                    receipt.streamContentVerification = streamContent.verify(event.response,
                        transcript.snapshot().state === 'contiguous-observed');
                    if (receipt.streamContentVerification.state === 'mismatch') {
                        recordResponseOutputVerification(receipt, receipt.streamContentVerification.reason);
                    }
                    recordResponseUsage(receipt, event.response);
                    tierEvidence(receipt,params,event.response);
                    observeResponse(receipt,event.response,params);
                    recordCacheDiagnostics(receipt, event.response, invocation.expectedCacheBaseline??params.prompt_cache_options?.comparison_response_id,responseRetrieves.has(action));
                    observeDaybreak(receipt, event.response, 'response-terminal-event');
                    const safetyOutcome = responseSafetyOutcome(event.response);
                    if (safetyOutcome) receipt.safetyOutcome = safetyOutcome;
                }
                if (event.type === 'error' && (event.code === 'cyber_policy' || event.error?.code === 'cyber_policy')) {
                    receipt.safetyOutcome = 'provider-cyber-policy';
                }
                if (await emitEvent(event, false, observation)) transcript.delivered(observation.cursor);
                if (eventOutput) eventsSinceSync++;
                if (terminal || eventsSinceSync >= 64) {
                    await syncResponseEvents();
                    receipt.streamIntegrity = transcript.snapshot();
                    if (!terminal && receipt.streamIntegrity.lastDurableContiguousSequence !== undefined) {
                        await recordResult('stream_progress');
                    }
                }
                if (terminal) {
                    receipt.streamBoundary = 'first-terminal-event';
                    await recordResult('terminal_event', state);
                    outcome = event.type;
                    end = 'terminal-event';
                    break;
                }
                continue;
            }
            let state;
            try { state = eventState(event); }
            catch (error) {
                await emitEvent(event, false);
                throw error;
            }
            const knownSession = receipt.sessionId;
            const turnSession = event.turn?.session_id;
            if ((state.sessionId && knownSession && state.sessionId !== knownSession) ||
                (turnSession !== undefined && (!identifier(turnSession) || turnSession !== (state.sessionId ?? knownSession)))) {
                throw Error('Event session identity changed.');
            }
            if (creatingSession && event.type === 'agent.session.created') {
                if (!state.sessionId || event.session?.object !== 'agent.session' || event.session.id !== state.sessionId) {
                    throw Error('The created event did not identify a session resource.');
                }
                agentEvidence(receipt,params,event.session);
                bindEnvironment(receipt,event.session.environment);
                if (trackedCreation) {
                    verifyDaybreakSession(daybreak, event.session);
                    observeDaybreak(receipt, event.session, 'session-created-event');
                }
                if (safeModel(event.session.agent?.model)) receipt.reportedModel = event.session.agent.model;
                if (safeToken(event.session.agent?.reasoning?.effort)) receipt.reportedEffort = event.session.agent.reasoning.effort;
                createdSessionObserved = true;
            }
            if (event.session && (event.session.spend_control !== undefined ||
                (creatingSession && event.type === 'agent.session.created' && params.spend_control !== undefined))) {
                recordSessionBudget(receipt, event.session, params.spend_control);
            }
            if (state.sessionId && !knownSession) {
                receipt.sessionId = state.sessionId;
                await recordResult('session_observed', state);
            } else if (creatingSession && event.type === 'agent.session.created') {
                await recordResult('session_observed', state);
            }
            if (creatingSession && createdSessionObserved && state.sessionId === receipt.sessionId && state.mainTurn &&
                state.turnId && !selectedTurnId &&
                ['agent.session.turn.created', 'agent.session.turn.in_progress'].includes(event.type)) {
                selectedTurnId = state.turnId;
                receipt.turnId = state.turnId;
                await recordResult('turn_selected', state);
            }
            const selectedTurn = creatingSession
                ? createdSessionObserved && state.sessionId === receipt.sessionId && state.mainTurn &&
                    Boolean(selectedTurnId && state.turnId === selectedTurnId)
                : Boolean(state.turnId && (state.sessionId || knownSession) &&
                    (turnId ? state.turnId === turnId : state.mainTurn));
            if (state.eventId) receipt.eventId = state.eventId;
            const terminalTurn = terminalTurnTypes.has(event.type);
            if (terminalTurn && event.turn?.status !== event.type.split('.').at(-1)) {
                throw Error('Event turn identity or status contradicts its terminal outcome.');
            }
            const terminalSession = terminalSessionTypes.has(event.type);
            if ((event.type === 'error' && (event.code === 'cyber_policy' || event.error?.code === 'cyber_policy')) ||
                (terminalTurn && selectedTurn && event.turn?.error?.code === 'cyber_policy')) {
                receipt.safetyOutcome = 'provider-cyber-policy';
            }
            const evaluationState=evaluator.observe(event,receipt.sessionId,terminalTurn&&selectedTurn,receipt);
            if (terminalTurn && selectedTurn) {
                receipt.turnId = state.turnId;
                lastTerminalTurn = { turnId: state.turnId, eventType: event.type };
            }
            if (terminalTurn || terminalSession) {
                if (terminalTurn && !selectedTurn) {
                    const { turnId: observedTurnId, ...observed } = state;
                    await recordResult('other_turn_observed', { ...observed, observedTurnId });
                } else await recordResult('terminal_event', state);
            }
            await emitEvent(event, terminalTurn || terminalSession);
            if (creatingSession && event.type === 'agent.session.created' &&
                ['mismatch', 'not-reported'].includes(receipt.sessionBudget?.verification)) {
                outcome = 'session-budget-unconfirmed';
                end = 'budget-verification';
                break;
            }
            if (event.type.startsWith('agent.session.outcome.')) await recordResult('evaluation_observed',state);
            if(evaluationState){
                end='evaluation';
                outcome='evaluation.'+evaluationState;
                receipt.nextStep=evaluationState==='pass'?'inspect-artifacts':'review-evaluation';
                if(evaluationState!=='pass') process.exitCode=1;
                break;
            }
            if(terminalTurn && selectedTurn && evaluator.waiting()){
                if(creatingSession && !turnId) selectedTurnId=undefined;
                continue;
            }
            if (terminalSession || (terminalTurn && selectedTurn && (stopOnTurn || action === 'sessions.create'))) {
                outcome = event.type;
                end = 'terminal-event';
                break;
            }
        }
        if(evaluator.waiting() && end!=='evaluation'){
            receipt.nextStep='reconcile-evaluation';
            process.exitCode=1;
        }
        if (end === 'stream-ended' && signal.aborted) end = 'timeout';
        await syncResponseEvents();
        if (transcript) receipt.streamIntegrity = transcript.snapshot();
        if (receipt.responseOutputVerification?.state === 'unverified') receipt.observedResponseOutcome = outcome;
        const usageUnverified = receipt.responseUsageVerification?.state === 'unverified';
        if (usageUnverified) receipt.observedResponseOutcome = outcome;
        const storeConflict = receipt.storeVerification === 'conflicting';
        if (receipt.historyIssue || storeConflict) receipt.observedResponseOutcome = outcome;
        finalResult = { kind: 'result', receipt, end, outcome: storeConflict ? 'response-storage-unverified'
            : receipt.historyIssue ? 'response-history-unverified'
            : receipt.responseOutputVerification?.state === 'unverified' ? 'response-output-unverified'
                : usageUnverified ? 'response-usage-unverified' : outcome ?? 'unconfirmed',
            lastTerminalTurn, eventFile: eventFile || undefined,
            ...(eventOutput ? { observedEventsSaved: !eventOutputFailed } : {}) };
        if(responseStream) receipt.delivery={providerOutcome:outcome??'unknown',
            outputShape:receipt.responseOutputVerification?.state??'unverified',
            stream:receipt.streamIntegrity?.state??'unknown',
            reconcile:receipt.streamIntegrity?.state!=='contiguous-observed'||finalResult.outcome!=='response.completed'};
        if (responseStream) recordNextStep(receipt, finalResult.outcome === 'response.completed' &&
            receipt.streamIntegrity?.state !== 'incomplete-history' ? 'completed' : undefined, false);
        if(receipt.reviewConfiguration || receipt.sessionBudgetReview) receipt.nextStep='review';
        await recordResult('stream_ended', { end, outcome: finalResult.outcome });
        if (eventOutputFailed || receipt.sessionBudgetReview || receipt.agentConfiguration?.issues?.length ||
            receipt.responseOutputVerification?.state === 'unverified' ||
            ['mismatch', 'not-reported'].includes(receipt.sessionBudget?.verification) || (responseStream && (outcome !== 'response.completed' ||
                receipt.streamIntegrity?.state === 'incomplete-history')) ||
            terminalSessionTypes.has(outcome) ||
            ((stopOnTurn || action === 'sessions.create') && !['evaluation.pass','agent.session.turn.completed'].includes(outcome))) process.exitCode = 1;
    } catch (error) {
        if (apiDispatch && !apiDispatch.started && dispatch === 'attempted') {
            dispatch = 'not-attempted';
            stage = 'preflight';
            delete receipt.prewarm;
            if (daybreak) daybreak.acceptanceState = 'not-attempted';
        }
        if (dispatch==='not-attempted' && (error.name==='TimeoutError' || signal.aborted)) {
            stage = 'preflight';
            receipt.timeoutPhase='before-api-dispatch';
            if (daybreak) daybreak.acceptanceState = 'not-attempted';
        }
        if (error.streamTypeConflict) receipt.streamTypeConflict = error.streamTypeConflict;
        await syncResponseEvents();
        if (!transcript && eventOutput && !eventOutputFailed && observedEventPrefix) {
            try { await eventOutput.sync(); }
            catch (failure) {
                eventOutputFailed = true;
                warnings.push({ resource: 'events', phase: 'sync', ...errorDetails(failure) });
            }
        }
        if (transcript) receipt.streamIntegrity = transcript.snapshot();
        const details = errorDetails(error);
        const retainedBatchHttp = operation.kind === 'wait' && !details.httpStatus && receipt.batchReadError;
        if (receipt.httpErrorObservation) receipt.timeoutPhase=signal.aborted || error.name?.includes('Timeout') ? 'reading-error-body':'error-body-unavailable';
        else if(dispatch!=='not-attempted'&&(signal.aborted||error.name?.includes('Timeout'))&&['live.audio','realtime.speech','realtime.translate'].includes(action))
            receipt.timeoutPhase=receipt.resourceStatus==='closed'||receipt.resourceStatus==='completed'?'local-audio-publication':'audio-transport';
        else if(!receipt.timeoutPhase && (signal.aborted || error.name?.includes('Timeout'))) receipt.timeoutPhase=receipt.httpStatus?'reading-response':'before-headers';
        if (retainedBatchHttp) {
            Object.assign(details, receipt.batchReadError, { httpStatus: receipt.httpStatus, headers: receipt.headers });
        }
        const observedHttp = details.httpStatus ?? (operation.kind === 'wait' && dispatch !== 'response-received'
            ? undefined : receipt.httpStatus);
        const mayHaveEffect = [write, render, 'transfer', 'voice'].includes(operation.kind) && dispatch !== 'not-attempted' &&
            !(operation.kind === 'voice' && receipt.resourceStatus === 'closed') &&
            (dispatch === 'response-received' || !observedHttp || observedHttp >= 500 || [408, 409, 425].includes(observedHttp) ||
                Boolean(receipt.uploadId && operation.kind === 'transfer'));
        const errorHeaderTime = Object.keys(details.headers).length
            ? (retainedBatchHttp ? receipt.headerObservedAt : new Date().toISOString()) : undefined;
        if (errorHeaderTime && !receipt.headerObservedAt) {
            receipt.headers = details.headers;
            receipt.headerObservedAt = errorHeaderTime;
            receipt.headerScope = 'failure-observation';
        }
        const failureCategory = classifyOpenAiFailure({ ...details, httpStatus: observedHttp }, { unconfirmed: mayHaveEffect });
        if (failureCategory === 'billing') receipt.billing = billingFailure(details.apiCode, details.apiType);
        if (daybreak && dispatch === 'attempted' && !mayHaveEffect &&
            Number.isInteger(observedHttp) && observedHttp >= 400) daybreak.acceptanceState = 'rejected';
        if (daybreak) receipt.daybreak = { ...receipt.daybreak, acceptanceState: daybreak.acceptanceState, failureCategory };
        if (failureCategory === 'provider-cyber-policy') receipt.safetyOutcome = 'provider-cyber-policy';
        const disabledTools=observedHttp===400&&
            (responseCreates.has(action)||responseCounts.has(action)||responseCompactions.has(action))&&
            Array.isArray(params.input)&&params.input.some(item=>item?.type==='configuration_update'&&item.tools)&&
            /updates to ['"]?tools['"]? are not enabled for this organization/i.test(String(error.error?.message??error.message));
        if(disabledTools)receipt.dynamicTools={state:'organization-not-enabled',autoRetry:false};
        const next = disabledTools?'Use a separate fixed-tools trial if suitable. No automatic replay.':
            ['model-program-mismatch', 'program-unsupported'].includes(failureCategory)
            ? 'Check the selected model and program in the current Daybreak API matrix.'
            : failureCategory === 'project-access-not-enabled'
                ? 'Check approval, the named API project setting and the credential used for this request.'
                : undefined;
        const failure = { kind: 'error', receipt, stage, dispatch, outcomeUnconfirmed: mayHaveEffect,
            ...identityFailure(error),
            ...(operation.kind === 'wait' ? { readOnly: true } : {}),
            ...(daybreak || failureCategory !== 'other' ? { failureCategory } : {}),
            ...(next ? { next } : {}),
            ...(errorHeaderTime ? { headerObservedAt: errorHeaderTime, headerScope: 'failure-observation' } : {}),
            ...(invocation.includeApiMessage&&!operation.call&&action!=='realtime.translate' ? { apiMessage: apiMessage(error) } : {}),
            ...(stage === 'download' ? { localArtifact: { state: 'not-confirmed', publication: error.publication,
                next: operation.kind === download ? 'Recover the requested artifact by ID' : 'Inspect the provider and local outcome before repeating' } } : {}),
            ...(signal.aborted || receipt.timeoutPhase==='before-api-dispatch' ? { localDeadlineReached: true } : {}),
            ...(eventOutput ? { eventFile, observedEventsSaved: false,
                ...(!eventOutputFailed && observedEventPrefix ? { savedEventPrefixCount: observedEventPrefix } : {}) } : {}),
            ...(streaming && dispatch !== 'not-attempted'
                ? { [responseStream ? 'responseOutcome' : 'turnOutcome']: 'unconfirmed' } : {}), ...details };
        const localCode = safeToken(error.code);
        if (localCode === 'daybreak_correlation_mismatch' || localCode === 'invalid_stream_utf8' || localCode === 'stream_event_type_conflict' ||
            localCode === 'unexpected_http_representation' ||
            localCode?.startsWith('ARTIFACT_')) failure.localCode = localCode;
        else if (stage === 'prepare' || (stage === 'stream' && error.message === 'Event session identity changed.')) {
            failure.localCode = localCode ?? 'local_check_failed';
        }
        await record('error', { stage, dispatch, httpStatus: observedHttp, apiCode: details.apiCode,
            apiType: details.apiType, outcomeUnconfirmed: mayHaveEffect, localCode: failure.localCode,
            ...(daybreak || failureCategory !== 'other' ? { failureCategory } : {}),
            ...(errorHeaderTime ? { headers: details.headers, headerObservedAt: errorHeaderTime, headerScope: 'failure-observation' } : {}),
        }).catch(() => {});
        finalResult = failure;
        process.exitCode = 1;
    } finally {
        await closeLocalResources(warnings, [
            ['upload', () => upload?.destroy()], ['input', () => inputHandle?.close()],
            ['events', () => eventOutput?.close()], ['checkpoint', () => checkpoint?.close()],
            ['output-reservation', () => releaseOutputs?.()],
        ]);
        if (finalResult?.kind === 'result' && eventOutput && warnings.some(warning => warning.resource === 'events')) {
            finalResult.observedEventsSaved = false;
            process.exitCode = 1;
        }
        if (finalResult) await emit({ ...finalResult, ...(warnings.length ? { localWarnings: warnings } : {}) });
    }
}

async function resolveRuntimePackage(root, lockfile, name, resolver, requests) {
    const directory = path.join(root, 'node_modules', name);
    const expected = lockfile.packages?.['node_modules/' + name]?.version;
    const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
    if (!expected || expected !== metadata.version || metadata.name !== name ||
        path.relative(directory, await realpath(directory))) {
        throw Error('Installed ' + name + ' does not match the runtime lock.');
    }
    return Promise.all(requests.map(async specifier => {
        const entry = await realpath(resolver.resolve(specifier));
        const relative = path.relative(directory, entry);
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
            throw Error('Resolved ' + name + ' is outside its locked runtime directory.');
        }
        return entry;
    }));
}

export async function buildClient(apiKey, sdkRoot, fetcher = fetch, adminAPIKey = null, workloadIdentity, project = null) {
    const root = await realpath(sdkRoot);
    const localRequire = createRequire(path.join(root, 'package.json'));
    const lockBytes=await readFile(path.join(root, 'package-lock.json'));
    const lockfile=JSON.parse(lockBytes.toString('utf8'));
    // Compare the candidate with its own lock, not the current release's SDK number.
    // The versioned PowerShell runtime may deliberately select an older or newer candidate.
    const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    for (const name of ['openai', 'saxes']) {
        const pin = manifest.dependencies?.[name];
        if (!pin || pin !== lockfile.packages?.['']?.dependencies?.[name] ||
            pin !== lockfile.packages?.['node_modules/' + name]?.version)
            throw Error('Runtime manifest and lock disagree for ' + name + '. Reinstall the selected SDK bundle.');
    }
    const [sdk, version, framing] = await resolveRuntimePackage(root, lockfile, 'openai', localRequire,
        ['openai', 'openai/version', 'openai/core/streaming']);
    const [parser] = await resolveRuntimePackage(root, lockfile, 'saxes', localRequire, ['saxes']);
    await resolveRuntimePackage(root, lockfile, 'xmlchars', createRequire(parser),
        ['xmlchars/xml/1.0/ed5', 'xmlchars/xml/1.1/ed2', 'xmlchars/xmlns/1.0/ed3']);
    const installed = localRequire(version).VERSION;
    if (installed !== lockfile.packages['node_modules/openai'].version) throw Error('Installed SDK version does not match its lock.');
    const { OpenAI } = localRequire(sdk);
    const { _iterSSEMessages } = localRequire(framing);
    const { SaxesParser } = localRequire(parser);
    if (typeof SaxesParser !== 'function') throw Error('The runtime is missing the required SVG XML parser.');
    if (typeof _iterSSEMessages !== 'function') throw Error('The locked SDK is missing the required SSE framing reader.');
    // The pinned SDK shares one token exchange among concurrent callers, but
    // starts its own request timeout after that exchange. Bound each waiter
    // independently. Never bind a shared exchange to the first caller's signal.
    const authContext=workloadIdentity?new AsyncLocalStorage():null;
    let group;
    class WorkloadClient extends OpenAI {
        async bearerAuth(options){
            const signal=options.signal;
            signal?.throwIfAborted();
            const wave=group??={waiters:0,controller:new AbortController()};
            wave.waiters++;
            let cancel;
            const onAbort=()=>cancel(signal.reason);
            const cancelled=signal&&new Promise((_,reject)=>{
                cancel=reject;
                signal.addEventListener('abort',onAbort,{once:true});
            });
            try{
                const task=authContext.run({wave},()=>super.bearerAuth(options));
                return await (signal?Promise.race([task,cancelled]):task);
            }finally{
                signal?.removeEventListener('abort',onAbort);
                if(!--wave.waiters){
                    group=undefined;
                    if(signal?.aborted)wave.controller.abort();
                }
            }
        }
    }
    const Client=workloadIdentity?WorkloadClient:OpenAI;
    const client = new Client({
        apiKey, baseURL: endpoint, adminAPIKey, organization: null, project, webhookSecret: null, workloadIdentity,
        maxRetries: 0, logLevel: 'off', fetch: async (url, init) => {
            const target = new URL(url);
            if(workloadIdentity&&target.href==='https://auth.openai.com/oauth/token'&&init.method==='POST'){
                const {wave}=authContext.getStore()??{};
                const limit=AbortSignal.timeout(15000);
                const signal=wave?AbortSignal.any([limit,wave.controller.signal]):limit;
                signal.throwIfAborted();
                const response=await fetcher(url,{...init,signal,redirect:'error'});
                if(signal.aborted){
                    response.body?.cancel().catch(()=>{});
                    signal.throwIfAborted();
                }
                if(!response.ok)throw Error('Workload token exchange failed. No key fallback.');
                return response;
            }
            if (target.origin !== 'https://api.openai.com' || !target.pathname.startsWith('/v1/')) {
                throw Error('Unexpected API destination.');
            }
            const scope = dispatchObservation.getStore();
            if(workloadIdentity)init.signal?.throwIfAborted();
            if (scope?.client === client) {
                if (scope.dispatch.before) {
                    try {
                        init.signal?.throwIfAborted();
                        await scope.dispatch.before(target, init.method);
                    } catch (error) {
                        scope.error = error;
                        throw error;
                    }
                }
                if(workloadIdentity)init.signal?.throwIfAborted();
                scope.dispatch.started = true;
            }
            const response = await fetcher(url, { ...init, redirect: 'error' });
            const requestedProject=new Headers(init.headers).get('OpenAI-Project')??project;
            if(response.ok&&requestedProject&&response.headers.has('OpenAI-Project')&&
                response.headers.get('OpenAI-Project')!==requestedProject){
                await response.body?.cancel().catch(()=>{});
                const fault=Error('Response project conflicts with the selected project. Reconcile before retrying.');
                fault.code='legatus_project_conflict';
                if(scope?.client===client)scope.error=fault;
                throw fault;
            }
            const transport = transportObservation.getStore();
            if (transport && !response.ok) transport.failure = {
                status: response.status, headers: headersOf(response.headers), observedAt: new Date().toISOString()
            };
            if (!response.body || (response.ok && !streamMedia.test(response.headers.get('content-type') ?? ''))) return response;
            let bytes = 0;
            const bounded = response.body.pipeThrough(new TransformStream({ transform(chunk, controller) {
                bytes += chunk.byteLength;
                if (bytes > maxResponseBytes) throw Error('API stream or error exceeded the 64 MiB local output budget.');
                controller.enqueue(chunk);
            } }));
            return new Response(bounded, { status: response.status, statusText: response.statusText, headers: response.headers });
        },
    });
    client.runtimeVersion = installed;
    client.runtimeRoot = root;
    // Keep diagnostics off the serialized client and out of requests.
    Object.defineProperty(client,'loadedRuntime',{value:async()=>{
        const [validator]=await resolveRuntimePackage(root,lockfile,'ajv',localRequire,['ajv']);
        if(!manifest.dependencies?.ajv || manifest.dependencies.ajv!==lockfile.packages['node_modules/ajv'].version ||
            manifest.dependencies.ajv!==lockfile.packages[''].dependencies.ajv)throw Error('Ajv manifest and lock disagree.');
        const deps=['fast-deep-equal','fast-uri','json-schema-traverse','require-from-string'];
        const children=Object.keys(lockfile.packages['node_modules/ajv'].dependencies??{});
        if(children.length!==deps.length || deps.some(name=>!children.includes(name)))
            throw Error('Review the installed schema dependency layout.');
        for(const name of deps)await resolveRuntimePackage(root,lockfile,name,createRequire(validator),[name]);
        const Ajv=localRequire(validator).default;
        const validate=new Ajv({logger:false}).compile({type:'integer'});
        if(!validate(1)||validate('1'))throw Error('Local schema control failed.');
        const packages=Object.fromEntries([['openai',sdk],['saxes',parser],['ajv',validator]].map(([name,entry])=>
            [name,{entry,version:lockfile.packages['node_modules/'+name].version,loaded:Boolean(localRequire.cache[entry])}]));
        return {root,lockSha256:createHash('sha256').update(lockBytes).digest('hex'),
            node:process.versions.node,libuv:process.versions.uv,platform:process.platform,arch:process.arch,
            executable:process.execPath,packages};
    }});
    client.legatusIdentity=Boolean(workloadIdentity);
    client.legatusDispatch = async (dispatch, invoke) => {
        const scope = { client, dispatch };
        try { return await dispatchObservation.run(scope, async () => invoke()); }
        catch (error) { throw scope.error ?? error; }
    };
    client.readResponseEvents = async function* (response, signal, receipt, limits={}) {
        const start=performance.now();
        const timing={bytes:0,events:0,progressEvents:0,firstByteMs:null,lastProgressMs:null};
        const maxEvents=limits.maxEvents??100000;
        const maxFrameBytes=limits.maxFrameBytes??maxResponseBytes;
        if(![maxEvents,maxFrameBytes].every(v=>Number.isSafeInteger(v)&&v>0)||maxFrameBytes>maxResponseBytes||maxEvents>100000)
            throw Error('Invalid event limits.');
        const incoming=count=>{
            if(count&&timing.firstByteMs===null)timing.firstByteMs=performance.now()-start;
            timing.bytes+=count;
        };
        const controller = new AbortController();
        const abort = () => controller.abort(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
        try {
            const source = response.body ? { body: checkedSseBytes(response.body, signal, incoming, maxFrameBytes) } : response;
            for await (const frame of _iterSSEMessages(source, controller)) {
                if (frame.data === '[DONE]') break;
                if(++timing.events>maxEvents)throw Error('API event count exceeds the local budget.');
                const event = parseApiJson(frame.data, { preserveNumbers: true });
                if(event?.type&&!['keepalive','ping','heartbeat'].includes(event.type)){
                    timing.progressEvents++;
                    timing.lastProgressMs=performance.now()-start;
                }
                if (frame.event && frame.event !== 'message' && plainObject(event) && event.type !== undefined &&
                    frame.event !== event.type) {
                    throw Object.assign(Error('SSE event name disagrees with the JSON event type.'), {
                        code: 'stream_event_type_conflict',
                        streamTypeConflict: { eventName: safeToken(frame.event) ?? null, jsonType: safeToken(event.type) ?? null },
                    });
                }
                yield frame.event === 'error' && plainObject(event) && event.type === undefined
                    ? { ...event, type: 'error' } : event;
            }
            signal.throwIfAborted();
        } finally {
            timing.elapsedMs=performance.now()-start;
            if(signal.aborted)timing.atDeadline=timing.firstByteMs===null?'first-byte':
                !timing.progressEvents?'first-event':'after-progress';
            if(receipt)receipt.streamTiming=timing;
            controller.abort();
            signal.removeEventListener('abort', abort);
        }
    };
    client.SaxesParser = SaxesParser;
    client.WebSocketTransport = globalThis.WebSocket;
    return client;
}

function checkedSseBytes(body, signal, incoming, maxFrameBytes) {
    const reader = body.getReader();
    let lineSize=0,frameSize=0;
    const abortRead=()=>void reader.cancel(signal.reason).catch(()=>{});
    signal.addEventListener('abort',abortRead,{once:true});
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let chunk = new Uint8Array();
    let offset = 0;
    let previousCR = false;
    let released = false;
    function release(cancel = false) {
        if (released) return;
        released = true;
        signal.removeEventListener('abort',abortRead);
        if (cancel) void reader.cancel().catch(() => {});
        reader.releaseLock();
    }
    function validate(bytes, stream) {
        try { decoder.decode(bytes, { stream }); }
        catch { throw Object.assign(Error('API event stream contains invalid UTF-8.'), { code: 'invalid_stream_utf8' }); }
    }
    return new ReadableStream({
        async pull(controller) {
            try {
                for (;;) {
                    if (offset === chunk.length) {
                        signal.throwIfAborted();
                        const next = await reader.read();
                        signal.throwIfAborted();
                        if (released) return;
                        if (next.done) {
                            validate(undefined, false);
                            release();
                            controller.close();
                            return;
                        }
                        chunk = next.value;
                        incoming(chunk.length);
                        offset = 0;
                    }
                    if (!chunk.length) continue;
                    if (previousCR && chunk[offset] === 10) offset++;
                    previousCR = false;
                    if (offset < chunk.length) break;
                }
                // Yield complete lines before validating later bytes in the same packet.
                let end = offset;
                while (end < chunk.length && chunk[end] !== 10 && chunk[end] !== 13) end++;
                let bytes = chunk.subarray(offset, end < chunk.length ? end + 1 : end);
                lineSize+=end-offset;
                offset += bytes.length;
                frameSize+=bytes.length;
                if(frameSize>maxFrameBytes)throw Error('API event frame exceeds the local budget.');
                if(end<chunk.length){
                    if(!lineSize)frameSize=0;
                    lineSize=0;
                }
                validate(bytes, true);
                // SSE treats LF, CRLF and CR alike. Normalize across packet boundaries before framing.
                if (chunk[end] === 13) {
                    previousCR = true;
                    bytes = new Uint8Array(bytes);
                    bytes[bytes.length - 1] = 10;
                }
                controller.enqueue(bytes);
            } catch (error) {
                if (released) return;
                release(true);
                throw error;
            }
        },
        cancel() { release(true); },
    }, { highWaterMark: 0 });
}

async function readStdin() {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
        size += chunk.length;
        if (size > 36 * 1024 * 1024) throw Error('Local invocation exceeded its byte budget.');
        chunks.push(chunk);
    }
    return parseApiJson(Buffer.concat(chunks));
}

// Read at most one bounded NDJSON frame at a time for a duplex steering client.
async function* interactiveInput() {
    let pending = Buffer.alloc(0);
    for await (const bytes of process.stdin) {
        pending = Buffer.concat([pending, bytes]);
        let end;
        while ((end = pending.indexOf(10)) >= 0) {
            if (end > 18 * 1024 * 1024) throw Error('Interactive JSON frame exceeds 18 MiB.');
            const line = pending.subarray(0, end);
            pending = pending.subarray(end + 1);
            if (line.length) yield parseApiJson(line);
        }
        if (pending.length > 18 * 1024 * 1024) throw Error('Interactive JSON frame exceeds 18 MiB.');
    }
    if (pending.length) throw Error('End interactive input frames with a newline.');
}

const entry = process.argv[1];
const isMain = import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry) === fileURLToPath(import.meta.url));
if (isMain && process.argv[2] === 'update') {
    // An upstream revision may require this module's catalogue before this
    // top-level await completes. Pass the live function through the CLI.
    await (await import('./update/cli.mjs')).cli(process.argv.slice(3),undefined,undefined,operationCatalog);
} else if (isMain) {
    let invocationStarted = false;
    const interactive = process.argv.at(-1) === '--interactive-steer';
    try {
        const selected = process.argv[2] === '--interactive-steer' ? undefined
            : process.argv[2] === '--version' ? 'version' : process.argv[2];
        const quickCheck = process.argv.length === 3 && knownCommands.has(selected);
        const frames = interactive ? interactiveInput() : null;
        const invocation = normalizeInvocation(quickCheck ? { action: selected } :
            interactive ? (await frames.next()).value : await readStdin());
        if (interactive && invocation.action !== 'responses.steer') throw Error('Interactive input is only for responses.steer.');
        // The PowerShell launcher and the installer pass the SDK path in argv and the action on stdin.
        // Offline diagnostics must also work during repair when the updater is unavailable.
        if (!['version', 'doctor', 'qualify'].includes(invocation.action)) {
            const notifier = await import('./update/notice.mjs').catch(() => null);
            if (notifier) await notifier.startup();
            else process.stderr.write('Legatus update notifications unavailable. Check the installed updater.\n');
        }
        const receiveSteer = interactive ? async () => {
            const { value } = await frames.next();
            if (!plainObject(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'steer_input')) {
                throw Object.assign(Error('Expected a steer_input frame.'), { code: 'invalid_interactive_steer' });
            }
            return value.steer_input;
        } : undefined;
        const sdkRoot = path.resolve((quickCheck ? undefined : selected) || fileURLToPath(new URL('./agents-sdk/', import.meta.url)));
        const apiKey = process.env.OPENAI_API_KEY;
        const adminKey = process.env.OPENAI_ADMIN_KEY;
        delete process.env.OPENAI_ADMIN_KEY;
        const workspaceToken = process.env.OPENAI_WORKSPACE_AGENT_ACCESS_TOKEN;
        delete process.env.OPENAI_API_KEY;
        delete process.env.OPENAI_WORKSPACE_AGENT_ACCESS_TOKEN;
        if (invocation.action === 'version') {
            await runInvocation(null, invocation, emitStdout);
        } else if (workspaceActions.has(invocation.action)) {
            invocationStarted = true;
            await runWorkspace(workspaceToken, invocation);
        } else if (!knownCommands.has(invocation.action) && !['responses.pilot', 'responses.steer','responses.lanes'].includes(invocation.action) && !operations.has(invocation.action)) {
            await emitPreflight(invocation.action, Error('Unknown action. Use catalog for the local operation list.'), emitStdout);
        } else {
            const admin = adminActions.has(invocation.action);
            if (admin && !/^sk-[A-Za-z0-9_-]{16,}$/.test(adminKey ?? '')) {
                throw Error('A separate OPENAI_ADMIN_KEY is required in the process environment.');
            }
            const identity=!admin && !knownCommands.has(invocation.action) ? identityConfig():undefined;
            if(identity && (['responses.pilot','responses.steer','responses.lanes','live.audio','realtime.speech','realtime.translate'].includes(invocation.action) ||
                !/^proj_[\w-]{1,190}$/.test(process.env.LEGATUS_WIF_PROJECT??'')))
                throw Error('Workload identity needs a pinned project and a supported SDK HTTP operation.');
            if (!identity && !admin && !knownCommands.has(invocation.action) && !/^sk-[A-Za-z0-9_-]{16,}$/.test(apiKey ?? '')) {
                throw Error('A usable OPENAI_API_KEY is required in the process environment.');
            }
            const client = await buildClient(admin || identity ? null : (apiKey || 'offline-check'), sdkRoot, fetch, admin ? adminKey : null,
                identity,identity?process.env.LEGATUS_WIF_PROJECT:null);
            invocationStarted = !knownCommands.has(invocation.action);
            if (invocation.action === 'qualify') {
                checkRuntimeOperations(client);
                const portableMedia=await portableStatus({probe:true});
                if(!portableMedia.ready)throw Error('Required portable media sample failed. Run node scripts/setup-portable-media.mjs check.');
                await emitStdout({version:legatusVersion, sdk:client.runtimeVersion, portableMedia, loaded:await client.loadedRuntime(), tokenizerBackup:await qualifyBackup(sdkRoot), ...await qualifyRuntime(buildClient,sdkRoot,runInvocation)});
            } else {
                await runInvocation(client, invocation, emitStdout, receiveSteer);
            }
        }
    } catch (error) {
        const localMessage = error instanceof SyntaxError ? 'Invalid JSON invocation.' : error.message;
        await emitStdout({ kind: 'error', stage: invocationStarted ? 'invocation' : 'preflight',
            dispatch: invocationStarted ? 'unknown' : 'not-attempted',
            outcomeUnconfirmed: invocationStarted, message: localMessage, ...identityFailure(error),
            ...(error.qualificationCleanup && {cleanup:error.qualificationCleanup}) });
        process.exitCode = 1;
    } finally {
        if (interactive) process.stdin.destroy();
    }
}
