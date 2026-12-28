import { auditSchema, validateAudit, idPattern, findingId, reviewAudit, compareTrials, reviewJudges } from './openai-evaluation.mjs';
export { auditSchema, validateAudit, reviewAudit, compareTrials, reviewJudges };
import { lifecycle } from './openai-observations.mjs';
import { visibleText } from './openai-stream-integrity.mjs';
import { rateBands, responseUsageIssue, tokenCharge } from './openai-response-usage.mjs';
import { lstat, open } from 'node:fs/promises';
import { constants, existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseApiJson, exactZonedTime as zonedTime } from './openai-json.mjs';
import { legatusVersion, operationCatalog, operationCatalogueRevision } from './openai-agents.mjs';
import { parseBatchJson, planBatchRecovery, checkBatchContent } from './openai-batch-recovery.mjs';
import { reviewAtHostTime } from './openai-funding.mjs';

const maxDocumentBytes = 16 * 1024 * 1024;

export class LocalTextError extends Error {
    constructor(code, message, details) {
        super(message);
        this.code = code;
        this.details = details;
    }
}

export async function localText(filename, maximum = maxDocumentBytes, expectedFile) {
    if (typeof filename !== 'string' || !filename) throw Error('Select a local file.');
    const noFollow = expectedFile ? (constants.O_NOFOLLOW ?? 0) : 0;
    const file = await open(filename, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
    try {
        const initial = await file.stat({ bigint: true });
        const sameFile = info => info.isFile() && info.dev === initial.dev && info.ino !== 0n && info.ino === initial.ino;
        if (expectedFile && !sameFile(expectedFile)) {
            throw new LocalTextError('file_changed', 'Selected result file identity changed before reading.');
        }
        if (!initial.isFile()) throw new LocalTextError('not_regular_file', 'Select a regular result file.');
        if (initial.size > BigInt(maximum)) {
            throw new LocalTextError('file_too_large', 'File is outside the local size limit.', { limitBytes: maximum });
        }
        const size = Number(initial.size);
        const content = Buffer.alloc(size + 1);
        let bytesRead = 0;
        while (bytesRead < content.length) {
            const next = await file.read({ buffer: content, offset: bytesRead,
                length: content.length - bytesRead, position: bytesRead });
            if (!next.bytesRead) break;
            bytesRead += next.bytesRead;
        }
        const final = await file.stat({ bigint: true });
        if (bytesRead !== size || final.size !== initial.size || final.mtimeNs !== initial.mtimeNs || final.ctimeNs !== initial.ctimeNs ||
            (expectedFile && !sameFile(await lstat(filename, { bigint: true })))) {
            throw new LocalTextError('file_changed', 'File changed while reading.');
        }
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(content.subarray(0, bytesRead));
        } catch {
            throw new LocalTextError('invalid_utf8', 'The result file is not valid UTF-8.');
        }
    } finally {
        await file.close();
    }
}

import {withLifecycle,watchRecipes,scanFunding,planningDates} from './openai-watch.mjs';
import {context as updateContext} from './update/core.mjs';
import {selectedCli} from './update/inventory.mjs';
import {prepareAgent,reviewCosts,reviewEvents,reviewWebhook,reviewRecipes,decimalSum} from './openai-review.mjs';
const recipes = {
    'cli.preview':['Inspect a redacted Responses preview or local schema check in the installed OpenAI CLI.',''],
    'audio.verify':['Inspect a local audio file, optionally decode its exact bytes with FFmpeg.','verify audio ověř zvuk'],
    'audio.captions':['Render local SRT or WebVTT from a saved timed transcript.','subtitles titulky časování'],
    'audio.estimate':['Separate audio context tokens, pricing units and decoded size limits for Responses.',''],
    'agent.review':['Preview, approve or collect a revision-bound CI diagnosis or pull request review.',''],
    'costs.collect':['Read all available Agents API cost pages for one organization, project and period.',''],
    'cache.compare':['Compare paired tool trials against an independent answer and matched usage.',''],
    'webhook.reconcile':['Verify the signed delivery, record it and read the latest remote status.',''],
    'remote.recover':['Read an API ID and save the completed handoff in local project state.',''],
    'daybreak.access':['Check dated organization, project and model eligibility evidence locally.',''],
    'recipes.watch':['Monitor model, endpoint, region and tier notices for active recipes.','model retirement alerts'],
    'live.video':['Stream authorized audio and video tracks through a host WebRTC exchange.','live video h264'],
    'funding.scan':['Refresh balance reader discovery, no account requests.','discover credit support'],
    'agent.prepare': ['Prepare a pinned read-only GitHub CI diagnosis or pull request review locally.', ''],
    'costs.review': ['Reconcile complete signed Agents API costs by project and family.', ''],
    'events.review': ['Check nested Codex command and search events alongside Plugin Eval.', ''],
    'webhook.review': ['Check delivery status or verify a signed event without dispatch.', ''],
    'recipes.review': ['Check model dates, endpoint migrations and inherited service tiers.', ''],
    'admin.spend.retrieve': ['Read the organization monthly hard spend limit in cents. This is not a balance.', 'organization spend limit'],
    'admin.projects.spend.retrieve': ['Read one project monthly hard spend limit in cents.', 'project spend limit'],
    'admin.projects.rates.list': ['List project rate limits by model. Follow the verified cursor.', 'project rate limits'],
    'admin.projects.watermark.retrieve': ['Read the project watermark setting and its source.', ''],
    'admin.watermark.retrieve': ['Read the organization text watermark settings.', ''],
    'admin.projects.tier.retrieve': ['Read the default project service tier.', ''],
    'admin.projects.modelpermissions.retrieve': ['Read the project model allow or deny list.', ''],
    'admin.projects.hostedtoolpermissions.retrieve': ['Inspect hosted tool permissions for a project.', ''],
    'admin.projects.keyexpiry.retrieve': ['Read project API key expiration policy.', ''],
    'admin.projects.retention.retrieve': ['Read project data retention settings.', ''],
    'admin.projects.health.rules.list': ['List project Health alert rules.', ''],
    'admin.health.rules.list': ['List organization Health alert rules.', ''],
    'vectorstores.batches.files': ['List files in one vector store indexing batch and inspect failures.', ''],
    'vectorstores.batches.retrieve': ['Check indexing status and counts before relying on an empty search.', ''],
    'skills.versions.content.retrieve': ['Download one skill ZIP by numeric version and optionally compare its digest.', ''],
    'models.list': ['List models visible to the selected project key.', 'list models model availability seznam modelů'],
    'responses.inputtokens': ['Count input tokens with API framing from a count request or a prepared Responses create request.', 'token count tokens input count tokenizer preflight spočítat počet tokenů'],
    'batches.retrieve': ['Check the current state of a known batch.', 'batch status resume recover verify dávka dávky stav ověř obnov'],
    'batches.cancel': ['Request cancellation of an existing Batch.', 'cancel stop zruš zastav dávku'],
    'batches.wait': ['Wait and collect results from an existing batch.', 'batch wait collect download resume recover dávka obnov čekat výsledky'],
    'batch.plan': ['Match downloaded Batch results to the original input and prepare confirmed expired rows.', 'batch partial retry resume recover dávka dávku obnov nedokončenou'],
    'jobs': ['Inspect local job checkpoints and suggested follow-up actions.', 'job checkpoint resume recover audit úloha stav obnov'],
    'files.content': ['Download original bytes using a confirmed File ID.', 'file evidence original download attachment artifact soubor stáhnout'],
    'responses.retrieve': ['Retrieve a known stored response.', 'resume recover stored response retrieve stav obnov odpověď'],
    'responses.cancel': ['Request cancellation of a background Response.', 'cancel stop zruš zastav odpověď'],
    'responses.create': ['Submit a fresh Responses task. Foreground and eligible Background use the same action.', 'audit inference background launch odloženě zadání prompt cache diagnostics comparison baseline prefix'],
    'responses.steer': ['Change the direction of an active Responses WebSocket and track the continuation.', 'steering direction live mid-turn websocket průběžná změna zadání'],
    'responses.multiagent.create': ['Start a remote Responses run with eligible subagents.', 'multiagent parallel delegation server-side remote rozdělení práce'],
    'responses.multiagent.retrieve': ['Read the stored result of a Multi-agent Responses run.', 'multiagent recovery retrieve remote obnovit'],
    ...Object.fromEntries(['audio_speeches','audio_transcriptions','code_interpreter_sessions','decisions','embeddings',
        'file_search_calls','images','moderations','vector_stores','web_search_calls'].map(name=>[
        'admin.usage.'+name,['Read metered '+name.replaceAll('_',' ')+' usage with a separate Admin API key.','usage organization project admin využití']])),
    'admin.usage.costs': ['Read recorded costs with a separate Admin API key.', 'billing costs charges organization project admin útrata náklady'],
    'admin.usage.completions': ['Read metered completion usage grouped by project, model or API source.', 'usage tokens organization project admin využití'],
    'sessions.update': ['Update an existing Agents session, including an explicitly requested spend limit.', 'agent budget spending limit USD cents rozpočet relace'],
    'images.edit': ['Edit an image, optionally guided by a local PNG overlay.', 'image edit markup gif svg obrázek'],
    'realtime.speech': ['Generate speech from text via Realtime to a new raw PCM file. Check wording.', 'voice speech tts řeč hlas'],
    'audio.speech.create': ['Legacy Speech API. Listed TTS models retire January 6, 2027.', 'legacy speech'],
    'sessions.outcomeevaluations.list': ['List evaluations for an outcome with its session_id.', 'goals outcomes evaluations hodnocení'],
    'sessions.outcomeevaluations.retrieve': ['Read one evaluation with session_id and outcome_id.', 'goals verdict posudek'],
    'audio.transcriptions.create': ['Transcribe a local recording.', 'stt transcribe speech přepis nahrávky'],
    'images.generate': ['Generate images, including supported SVG and GIF outputs.', 'image generation GIF SVG obrázek'],
    'live.create': ['Negotiate a Live WebRTC session, with optional standby.', 'voice Live WebRTC speech standby audio'],
    'live.audio': ['Run a bounded local PCM exchange with GPT-Live.', 'voice audio speech Live PCM'],
    'responses.delegate': ['Coordinate heavy background submissions, check startup and recover results from a shared local pool.', 'delegation quota tpm queue startup peak audit fronta rozběh limity delegace'],
    'sessions.retrieve': ['Check the recorded managed Agents session.', 'agent session status verify resume recover obnov ověř stav relace relaci'],
    'sessions.create': ['Start a managed Agents session, optionally streaming events.', 'start managed agent session stream založit relaci'],
    'sessions.events.stream': ['Watch an existing managed Agents session and optionally save events.', 'agent stream turn follow session čekat relace'],
    'vectorstores.search': ['Search an existing vector store.', 'vector store search vyhledej hledej hledat vyhledat'],
    'responses.pilot': ['Opt in to a metered synthetic HTTP/SSE and Responses WebSocket pilot.', 'websocket pilot benchmark latency comparison test'],
    'workspace.status': ['Look up an accepted Workspace Agent run.', 'workspace run status verify stav'],
    'decisions.create': ['Submit named predicate, choice or score questions.', 'decisions triage classify predicate choice score třídit'],
    'uploads.transfer': ['Upload a large file in ordered parts. Leave optional MD5 disabled until #597 is fixed and retested.', 'uploads large multipart file nahrát velký soubor'],
    'audit.schema': ['Return the structured audit finding schema.', 'audit schema structured findings schéma nálezy'],
    'audit.validate': ['Validate a saved audit report and its findings.', 'audit validate report findings zkontrolovat nálezy'],
    estimate: ['Estimate token cost, context headroom and current capacity.', 'estimate cost costs token tokens context window headroom capacity quota odhad cena náklady kontext rezerva kapacita'],
    funding: ['Review balances, allowances and availability in supplied provider observations.', 'funding credits balance promo allowance grant kredit zůstatek'],
    'admin.health.alerts.retrieve': ['Read a recorded organization Health alert notification.', 'health alert diagnostics billing'],
    'admin.projects.health.alerts.retrieve': ['Read a recorded project Health alert notification.', 'health alert diagnostics billing'],
    'audit.review': ['Check claims and required excerpt groups against a separate audit key.', 'audit evidence claim support důkaz nález'],
    'batch.check': ['Check exact text from a saved Responses Batch against an independent plan.', 'batch verify results output text kontrola výsledků'],
    'judges.review': ['Compare graders, sample agreements and disagreements and bound error costs.', 'evaluate judge labels rubrics hodnocení'],
    'trials.compare': ['Compare paired trials, event order, recipient observations, families and costs.', 'compare trials benchmark srovnání pokusů'],
    benchmark: ['Compare saved finding IDs and references. Use audit.review for claims.', 'benchmark evaluate tests měření případy'],
};

const examples = {
    'agent.prepare': '& $node $workbench agent.prepare $planPath',
    'costs.review': '& $node $workbench costs.review $planPath',
    'events.review': '& $node $workbench events.review $planPath',
    'webhook.review': '& $node $workbench webhook.review $planPath',
    'recipes.review': '& $node $workbench recipes.review $planPath',
    'models.list': '& $api models.list',
    'responses.inputtokens': '& $api responses.inputtokens -RequestPath $requestJsonPath',
    'audit.review': '& $node $workbench audit.review $trustedKeyPath $recordPath',
    'batch.check': '& $node $workbench batch.check $trustedPlanPath $inputJsonlPath $outputJsonlPath',
    'judges.review': '& $node $workbench judges.review $judgmentsPath',
    'trials.compare': '& $node $workbench trials.compare $trialsPath',
    'batch.plan': '& $node $workbench batch.plan $planJsonPath',
    jobs: '& $jobs $jobDirectory -WithNext',
    'batches.retrieve': '& $api batches.retrieve -Id $batchId',
    'batches.wait': '& $api batches.wait -Id $batchId -OutputDirectory $existingResultsDirectory',
    'files.content': '& $api files.content -Id $fileId -OutputFile $newFilePath',
    'responses.retrieve': '& $api responses.retrieve -Id $responseId',
    'responses.create': '& $api responses.create -RequestPath $requestJsonPath',
    'responses.steer': '& $api responses.steer -RequestPath $steerRequestJsonPath',
    'responses.multiagent.create': '& $api responses.multiagent.create -RequestPath $requestJsonPath',
    'responses.multiagent.retrieve': '& $api responses.multiagent.retrieve -Id $responseId',
    'admin.usage.costs': '& $api admin.usage.costs -RequestPath $adminQueryJsonPath',
    'admin.usage.completions': '& $api admin.usage.completions -RequestPath $adminQueryJsonPath',
    'responses.delegate': '& $delegate Submit -Request $request',
    'sessions.retrieve': '& $api sessions.retrieve -Id $sessionId',
    'sessions.events.stream': '& $api sessions.events.stream -Id $sessionId -StopOnTurn',
    'workspace.status': '& $api workspace.status -Id $triggerId -Request @{run_id=$runId}',
};

const localActions = {
    'cli.preview':{input:'Action and JSON request, for local CLI preview only',argc:1,run:async file=>(await import('./openai-local-previews.mjs')).previewCli(await readJson(file))},
    'audio.verify':{input:'file, format, optional sha256 and decode flag (local FFmpeg)',argc:1,run:async file=>{
        const result=await (await import('./openai-audio-check.mjs')).verifyAudio(await readJson(file));
        if(result.state==='review')process.exitCode=1;
        return result;
    }},
    'audio.captions':{input:'format (srt or vtt) and transcript containing text, duration and timed segments',argc:1,run:async file=>(await import('./openai-captions.mjs')).captions(await readJson(file))},
    'audio.estimate':{input:'Responses model and all clips with durationMs, source and byte counts',argc:1,run:async file=>(await import('./openai-local-previews.mjs')).estimateAudio(await readJson(file))},
    'agent.review': {input:'Preview, approve or collect a pinned GitHub review',argc:1,run:async file=>(await import('./openai-review-flow.mjs')).runReview(await readJson(file))},
    'daybreak.access': {input:'Review dated access evidence without dispatch',argc:1,run:async file=>(await import('./openai-paired.mjs')).daybreakAccess(await readJson(file))},
    'costs.collect': {input:'Read and reconcile a pinned period of Agents API costs',argc:1,run:async file=>(await import('./openai-paired.mjs')).collectCosts(await readJson(file))},
    'cache.compare': {input:'Compare response pairs with one dynamic tool change',argc:1,run:async file=>(await import('./openai-paired.mjs')).cacheComparison(await readJson(file))},
    'remote.recover': {input:'Retrieve by project and resourceId, optional turnId, expectedModel, expectedParent or expectedConversation, acknowledge or supersedeDigest',argc:1,run:async file=>(await import('./openai-recovery.mjs')).recover(await readJson(file))},
    'webhook.reconcile': {input:'Verify a signed delivery, reconcile by API ID and deduplicate',argc:1,run:async file=>(await import('./openai-recovery.mjs')).reconcile(await readJson(file))},
    'recipes.watch': {input:'Watch active recipe risks or defer one exact dated notice',argc:1,run:async file=>watchRecipes(await readJson(file))},
    'funding.scan': {input:'Refresh public, SDK, CLI and host metadata, without invoking newly discovered tools',run:async()=>scanFunding((await updateContext()).stateDir,await selectedCli())},
    'agent.prepare': {input:'JSON path (see references/operations.md)',run:async file=>prepareAgent(await readJson(file))},
    'costs.review': {input:'JSON path (see references/operations.md)',run:async file=>reviewCosts(await readJson(file))},
    'events.review': {input:'JSON path (see references/operations.md)',run:async file=>reviewEvents(await readJson(file))},
    'webhook.review': {input:'JSON path (see references/operations.md)',run:async file=>reviewWebhook(await readJson(file))},
    'recipes.review': {input:'JSON path (see references/operations.md)',run:async file=>reviewRecipes(await readJson(file))},
    discover: { input: 'query, optional limit and optional --read-only', run: (query, limit) => discover(query, limit === undefined ? undefined : Number(limit)) },
    'audit.schema': { input: 'none', run: () => ({ type: 'json_schema', name: 'audit_findings', strict: true, schema: auditSchema }) },
    'audit.validate': { input: 'report JSON path', run: async filename => validateAudit(await readJson(filename)) },
    estimate: { input: 'estimate JSON path', run: async filename => estimateWork(await withLifecycle(await readJson(filename))) },
    funding: { input: 'funding observations JSON path', run: async filename => reviewAtHostTime(await readJson(filename)) },
    'audit.review': { input: 'trusted key JSON path, observation JSON path', argc: 2,
        run: async (key, record) => reviewAudit(await readJson(key), await readJson(record)) },
    'batch.check': { input: 'trusted plan JSON path, original input JSONL path, output JSONL path', argc: 3,
        run: async (plan, input, output) => checkBatchContent(await readJson(plan), input, output) },
    'judges.review': { input: 'paired judgments JSON path', run: async file => reviewJudges(await readJson(file)) },
    'trials.compare': { input: 'paired trial JSON path', run: async file => compareTrials(await readJson(file)) },
    benchmark: { input: 'benchmark JSON path', run: async filename => benchmark(await readJson(filename)) },
    'batch.plan': { input: 'plan JSON path', run: async filename => {
        const input = await readBatchJson(filename);
        for (const key of Object.keys(input)) if (!['waitReceiptPath','inputReceiptPath','inputSourcePath',
            'outputReceiptPath','errorReceiptPath','retryPath','preview'].includes(key)) throw Error('Unknown batch.plan field: '+key);
        if ('preview' in input && (typeof input.preview!=='boolean'||input.preview && 'retryPath' in input))
            throw Error('Use boolean preview and omit retryPath for a preview.');
        return planBatchRecovery({ wait: await readBatchJson(input.waitReceiptPath),
            input: await readBatchJson(input.inputReceiptPath), inputSourcePath: input.inputSourcePath,
            output: input.outputReceiptPath ? await readBatchJson(input.outputReceiptPath) : undefined,
            error: input.errorReceiptPath ? await readBatchJson(input.errorReceiptPath) : undefined, retryPath: input.retryPath, preview: input.preview });
    } },
};

function tokensOf(text) {
    const normalized = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
        .replace(/\bmulti[\s\p{Dash_Punctuation}]+agents?\b/gu, 'multiagent');
    return [...new Set(normalized.match(/[\p{L}\p{N}_]+/gu) ?? [])];
}

const intentWords = {
    read: 'get inspect retrieve list verify check read show download seznam over overit zobraz zobrazit vypis vypisovat precti precist stahni stahnout',
    stop: 'stop cancel abort zastav zastavit zrus zrusit prerus prerusit',
    search: 'search find hledej hledat vyhledej vyhledat hledani vyhledavani',
    start: 'create start launch submit generate trigger delegate upload transfer zaloz zalozit spust spustit vytvor vytvorit deleguj nahraj nahrat',
    delete: 'delete remove smaz smazat odstran odstranit odeber odebrat',
    recover: 'recover resume obnov obnovit restaurer',
    monitor: 'watch stream follow wait cekej cekat sleduj sledovat',
    edit: 'edit update uprav upravit zmen zmenit',
    steer: 'steer preorientuj',
    count: 'count spocitej spocitat',
    estimate: 'estimate compare odhadni porovnej',
};
const subjectWords = {
    batches: 'batch batches davka davku davky davce davek',
    sessions: 'session sessions relace relaci relacich',
    responses: 'response responses reponse reponses odpoved odpovedi odpovedich',
    'responses.multiagent': 'multiagent multiagents multiagentni',
    vectorstores: 'vector vectorstore vectorstores vektorove vektorovem vektorovych',
    files: 'file files soubor souboru soubory',
    artifacts: 'artifact artifacts artefakt artefaktu artefakty',
    traces: 'trace traces tracing stopa stopy stopu trasovani',
    subagents: 'subagent subagents podagent podagenti podagentu',
    agents: 'agent agents agenti agenta agentu',
    turns: 'turn turns tah tahu tahy',
    live: 'live webrtc',
    images: 'image images obrazek obrazku obrazky gif svg',
    models: 'model models modely modelu',
    usage: 'usage spotreba spotrebu vyuziti',
    costs: 'cost costs naklady utratu utrata',
    uploads: 'upload uploads uploady',
    containers: 'container containers kontejner kontejneru kontejnery',
    conversations: 'conversation conversations konverzace konverzaci',
    workspace: 'workspace',
    skills: 'skill skills dovednost dovednosti',
    automations: 'automation automations automatizace',
    environments: 'environment environments prostredi',
    vaults: 'vault vaults',
    embeddings: 'embedding embeddings',
    moderations: 'moderation moderations moderace',
    decisions: 'decision decisions rozhodnuti',
    audio: 'audio zvuk',
};
const hierarchies = [
    [['live', 'sessions'], 'live'], [['live', 'audio'], 'live.audio'],
    [['sessions', 'subagents', 'turns'], 'sessions.subagents.turns'],
    [['sessions', 'subagents'], 'sessions.subagents'],
    [['sessions', 'traces'], 'sessions.traces'],
    [['sessions', 'artifacts'], 'sessions.artifacts'], [['sessions', 'turns'], 'sessions.turns'],
    [['vectorstores', 'files'], 'vectorstores.files'], [['containers', 'files'], 'containers.files'],
    [['usage', 'costs'], 'costs'],
];
const routeIntents = { retrieve: 'read', status: 'read', list: 'read', content: 'read', costs: 'read', completions: 'read',
    cancel: 'stop', search: 'search', create: 'start', delegate: 'start', generate: 'start', trigger: 'start', transfer: 'start',
    delete: 'delete', plan: 'recover', wait: 'monitor', stream: 'monitor', edit: 'edit', update: 'edit',
    steer: 'steer', inputtokens: 'count', estimate: 'estimate', benchmark: 'estimate' };
const matchesVocabulary = (words, vocabulary) => Object.entries(vocabulary)
    .filter(([, aliases]) => aliases.split(' ').some(word => words.includes(word))).map(([name]) => name);

function discoverSubjects(words) {
    let subjects = matchesVocabulary(words, subjectWords);
    const checkpoint = words.some(word => /^(?:checkpoints?|checkpointu|checkpointy|checkpointech)$/.test(word));
    const local = words.some(word => /^(?:local|offline|(?:mistni|lokalni)(?:ho|m|ch|mi)?)$/.test(word));
    const job = words.some(word => ['job', 'jobs', 'uloha', 'ulohu', 'ulohy', 'uloh', 'uloze'].includes(word));
    const remote = words.some(word => ['remote', 'server', 'vzdaleny', 'vzdalenou', 'vzdalenych'].includes(word));
    if (checkpoint && !remote || local && job) return ['jobs'];
    if (words.some(word => ['balance', 'remain', 'remaining', 'zbyva', 'zbytek', 'zustatek'].includes(word)) &&
        (words.some(word => ['credit', 'credits', 'kredit', 'kredity', 'kreditu'].includes(word)) ||
         words.some(word => ['daily', 'denni', 'complimentary', 'free'].includes(word)) &&
         words.some(word => ['tokens', 'tokeny', 'tokenu'].includes(word)))) return ['funding'];
    if (words.includes('defense') && words.includes('factory')) return ['defense-factory.status'];
    if ((local || words.some(word => /^(?:saved|ulozen(?:y|eho|e|ych|ym|ymi))$/.test(word))) &&
        words.some(word => /^(?:results?|vysled(?:ek|ku|ky|kem|cich|kum))$/.test(word))) {
        return [words.some(word => ['list', 'seznam', 'vypis', 'vypsat', 'search', 'find', 'vyhledej', 'metadata'].includes(word))
            ? 'result.list' : 'result.read'];
    }
    if (words.some(word => ['installed', 'nainstalovane', 'nainstalovanych'].includes(word)) &&
        words.some(word => ['dependencies', 'dependency', 'zavislosti'].includes(word))) return ['update.status'];
    if (!subjects.length && words.some(word => ['token', 'tokens', 'tokeny', 'tokenu'].includes(word)) &&
        words.some(word => ['input', 'prompt', 'zadani', 'vstup', 'vstupu'].includes(word))) return ['responses'];
    if (words.some(word => ['update','updates','aktualizace','aktualizaci'].includes(word)) &&
        words.some(word => ['status','stav','stavu','cached'].includes(word)) &&
        !subjects.length) return ['update.status'];
    if (subjects.includes('agents') && subjects.includes('turns') && !subjects.includes('sessions'))
        subjects = [...subjects.filter(subject => subject !== 'agents'), 'sessions'];
    if (job && !subjects.length && !checkpoint) return ['unspecified-jobs'];
    if (checkpoint) subjects.push('jobs');
    if (subjects.includes('responses.multiagent') && !subjects.includes('sessions')) {
        subjects = subjects.filter(subject => !['responses', 'subagents'].includes(subject));
    }
    if (subjects.includes('sessions') && subjects.includes('agents')) {
        subjects = subjects.filter(subject => subject !== 'agents');
        const agentIndex = words.findIndex(word => subjectWords.agents.split(' ').includes(word));
        const sessionIndex = words.findIndex(word => subjectWords.sessions.split(' ').includes(word));
        if (!subjects.includes('subagents') && sessionIndex > agentIndex &&
            words.slice(agentIndex + 1, sessionIndex).some(word => ['in', 'inside', 'within', 'v', 've'].includes(word))) {
            subjects.push('subagents');
        }
    }
    for (const [parts, path] of hierarchies) {
        if (parts.every(part => subjects.includes(part))) {
            return [...subjects.filter(subject => !parts.includes(subject)), path];
        }
    }
    return subjects.map(subject => subject === 'artifacts' ? 'sessions.artifacts' : subject);
}

function routeFor(action) {
    if (action === 'jobs') return { resource: 'jobs', intent: 'read' };
    if (['funding', 'defense-factory.status', 'result.read', 'result.list'].includes(action)) return { resource: action, intent: 'read' };
    if (action === 'live.audio') return { resource: 'live.audio', intent: 'start' };
    const split = action.lastIndexOf('.');
    if (action === 'containers.files.content.retrieve') return { resource: 'containers.files', intent: 'read' };
    return { resource: action.slice(0, split).replace(/^batch$/, 'batches'), intent: routeIntents[action.slice(split + 1)] };
}

function subjectMatch(subject, action, resource, intent) {
    if (intent === 'estimate') return action === 'estimate' || action === 'benchmark';
    if (!subject) return true;
    if (subject === 'costs') return action === 'admin.usage.costs';
    if (subject === 'usage') return action === 'admin.usage.completions';
    if (subject === resource || subject === action) return true;
    if (intent === 'monitor' && ['sessions', 'sessions.turns'].includes(subject)) return action === 'sessions.events.stream';
    if (intent === 'search' && subject === 'vectorstores.files') return ['vectorstores.files.list', 'vectorstores.search'].includes(action);
    return false;
}

export const discoveryQuerySchema = { type: 'string', minLength: 1, maxLength: 512, pattern: '\\S' };

export function validDiscoveryQuery(query) {
    const max = discoveryQuerySchema.maxLength;
    return typeof query === 'string' && query.length <= max * 2 && Boolean(query.trim()) && [...query].length <= max;
}

function catalogueEntries() {
    return { ...operationCatalog(),
        ...Object.fromEntries(['skip','snooze','remind'].map(command => ['update.' + command, {
            kind:'local', credential:'none', interface:'openai-agents.mjs update ' + command,
            usesNetwork:false, mutatesRemoteState:false, input:'CLI only. Supply --version, optionally --dependency. See update help before changing local reminders.'
        }])),
        'update.status': { kind:'local', credential:'none', interface:'openai-agents.mjs update status', input:'cached versions, per-offer notification decisions, installation receipt and reporting process identity. See CLI update help for skip, snooze and remind.', mcp:{tool:'update_status'} },
        'update.check': { kind:'local', credential:'none', interface:'openai-agents.mjs update check --fresh', usesNetwork:true, input:'Refresh update information. Use update.status for cached observations.' },
        'update.verify': { kind:'local', credential:'none', interface:'openai-agents.mjs update verify', input:'fresh offline CLI and MCP verification; optional --to managed directory and --expect X.Y.Z' },
        ...Object.fromEntries(Object.entries(localActions).map(([name, { input }]) =>
            [name, { kind: 'local', credential: 'none', interface: 'openai-workbench.mjs', input }])),
        ...Object.fromEntries(['remote.recover','webhook.reconcile'].map(id=>[id,{kind:'download',interface:'openai-workbench.mjs',
            usesNetwork:true,credential:id==='remote.recover'?'project':'webhook-secret-and-project',input:localActions[id].input,
            ...(id==='remote.recover'?{mcp:{tool:'recover_remote',requires:'trusted server with project and allowlisted IDs'}}:{})}])),
        'live.video':{kind:'write',interface:'openai-live-video.mjs connectLiveVideo',credential:'trusted server exchange',
            usesNetwork:true,mutatesRemoteState:true,startsJob:true,input:'Authorized audio and video tracks, session and exchange callback'},
        'agent.review':{kind:'write',usesNetwork:true,credential:'project and read-only vault',startsJob:true,mutatesRemoteState:true,
            interface:'openai-workbench.mjs',input:localActions['agent.review'].input},
        'costs.collect':{kind:'read',usesNetwork:true,credential:'openai-admin-api-key',interface:'openai-workbench.mjs',input:localActions['costs.collect'].input},
        'funding.scan':{kind:'read',usesNetwork:true,credential:'none',interface:'openai-workbench.mjs',input:localActions['funding.scan'].input},
        funding: { kind:'local', credential:'none', interface:'openai-workbench.mjs', input:localActions.funding.input,
            mcp:{tool:'review_funding'} },
        discover: { kind: 'local', credential: 'none', interface: 'openai-workbench.mjs',
            input: localActions.discover.input, mcp: { tool: 'find_action' } },
        jobs: { kind: 'local', credential: 'none', interface: 'openai-jobs.ps1', input: 'checkpoint directory, -WithNext',
            mcp: { tool: 'list_jobs', requires: 'configured checkpoint directory and PowerShell 7' } },
        'result.read': { kind: 'local', credential: 'none', interface: 'MCP read_result',
            input: 'exact result basename in the configured directory', mcp: { tool: 'read_result' } },
        'result.list': { kind: 'local', credential: 'none', interface: 'MCP list_results',
            input: 'optional basename substring and zoned modification time', mcp: { tool: 'list_results' } },
        'defense-factory.status': { kind: 'integration', interface: 'Daybreak Defense Factory plugin',
            input: 'connected workspace and scan identity; see references/funding.md#daybreak-defense-factory',
            credential: 'connected-host', usesNetwork: true },
        'responses.delegate': { kind: 'write', interface: 'openai-delegate.ps1', usesNetwork: true,
            mutatesRemoteState: true, startsJob: true, cost: 'provider-dependent',
            input: 'Submit with background=true and store=true; Status with the same WorkId for provider state and execution settings' },
    };
}

export function compactCatalog() {
    return Object.keys(catalogueEntries()).sort().map(id => {
        const match = discover(id, 1).matches[0];
        if (match?.action !== id) throw Error('Unresolved catalog identity: ' + id);
        const {action,interface:entry,credential,mcp,usesNetwork,mutatesRemoteState,startsRemoteWork} = match;
        return {action,interface:entry,credential,mcp:mcp?.tool ?? null,usesNetwork,mutatesRemoteState,startsRemoteWork};
    });
}

const localReads = new Set(['cli.preview','audio.verify','audio.captions','audio.estimate','daybreak.access','cache.compare','agent.prepare','costs.review','events.review','webhook.review','recipes.review','audit.schema','audit.validate','audit.review','batch.check','trials.compare','judges.review','benchmark','discover','estimate','funding','jobs',
    'result.list','result.read','update.status','update.verify']);

// Match a complete, affirmative list clause. Never infer a read by simply
// dropping a negative verb. A coordinated veto can apply to the entire list.
function listClause(text) {
    let simple=text.trim().replace(/^(?:(?:please|prosim|only|jen(?:om)?|pouze|just|i only want to) )+/,'')
        .replace(/ (?:only|bez (?:jakychkoli[v]? )?zmen|without (?:any )?changes)$/,'');
    simple=simple.replace(/^listing /,'list ')
        .replace(/^show (?:the )?list of /,'list ').replace(/^(?:ukaz |zobraz )?seznam souboru$/,'vypis soubory')
        .replace(/^show the batch list$/,'list batches');
    if (/^(?:files|batches|containers|agents)\.list$/.test(simple))return simple;
    const match=/^(?:list|show|vypis(?:te)?|vypsat|zobraz(?:te)?|ukaz(?:te)?) (?:(?:the|my|all|existing|mi|vsechny|moje|dostupne|stavajici|existujici) )*(files|soubory|batches|davky|containers|kontejnery|agents|agenty)$/.exec(simple);
    if(!match)return null;
    return (({soubory:'files',davky:'batches',kontejnery:'containers',agenty:'agents'})[match[1]]??match[1])+'.list';
}

function scopedList(text) {
    const pieces=text.split(/[,;!?]|\.(?:\s|$)|\s+[–—-]\s+|\s+(?:but|ale)\s+|\s+(?:a|and)\s+(?=(?:nic |zadn\w* |ne(?:vytvar|rus|maz|spous|provad)\w* |do not |never |(?:create|delete|change|start|cancel) nothing\b|(?:list|show|vypis|zobraz|ukaz)\b))/)
        .map(p=>p.trim().replace(/^(?:but|ale) /,'')).filter(Boolean);
    let list=null;
    for(const piece of pieces){
        const id=listClause(piece);
        if(id){
            if(list&&id!==list)return null;
            list=id;
            continue;
        }
        if(/^(?:no writing|leave (?:my )?files intact)$/.test(piece))continue;
        // A veto must describe mutation, not that same read. Ambiguous
        // negation such as "do not delete or list files" is not separable.
        if (/\b(?:list|read|ukaz\w*|vypsat|vypis\w*|nevypis\w*|neukaz\w*|show|zobraz\w*|seznam)\b/.test(piece) ||
            !/\b(?:nikoliv?|ne|do not|dont|never|no|cannot|denied|forbidden|off limits|nothing|without|didnt|nic|zadn\w*|nechci|nesm\w*|neprovad\w*|nebudes|nezasah\w*|nevytvar\w*|nemaz\w*|neodstran\w*|nemen\w*|nezaklad\w*|nerus\w*|nezrus\w*|nespou\w*|nech je byt|avoid|nedelej)\b/.test(piece) ||
            !/\b(?:delet\w*|remov\w*|cancel\w*|creat\w*|chang\w*|modify|start\w*|upload\w*|mutat\w*|run|(?:ne)?s?maz\w*|(?:ne)?odstran\w*|(?:ne)?vytvar\w*|(?:ne)?z?rus\w*|(?:ne)?spu\w*|(?:ne)?spo\w*|nezasah\w*|nemen\w*|nezaklad\w*|nech je byt)\b/.test(piece))
            return null;
    }
    return list;
}

export function discover(query, limit = 5, { mcpTools, readOnly = false } = {}) {
    if (typeof readOnly !== 'boolean') throw Error('readOnly must be a boolean.');
    if (!validDiscoveryQuery(query) || !Number.isInteger(limit) || limit < 1 || limit > 12) {
        throw Error('Supply a nonempty query of at most 512 Unicode code points and a limit from 1 to 12.');
    }
    const queryAsQuestion=/^[\w.-]+\?+$/u.test(query.trim());
    query = query.trim().replace(/[?!.]+$/u,'').trimEnd();
    const words = tokensOf(query);
    const catalogue = catalogueEntries();
    const aliases = { review_funding:'funding', 'work.estimate': 'estimate', find_action: 'discover', list_jobs: 'jobs',
        read_result: 'result.read', list_results: 'result.list', update_status: 'update.status',
        context_length_exceeded: 'estimate' };
    const literal = query.trim().toLowerCase();
    // Resolve only whole, unambiguous aliases. Never treat a child as a command on its parent.
    const normalizeId = id => id.replace(/[._\s-]+/g, '.');
    const ids = new Map();
    for (const id of Object.keys(catalogue)) {
        const key = normalizeId(id);
        ids.set(key, ids.has(key) ? null : id);
    }
    const exact = Object.hasOwn(aliases, literal) ? aliases[literal] :
        Object.hasOwn(catalogue,literal) ? literal : ids.get(normalizeId(literal)) ?? literal;
    const contextPlanning = words.some(word => ['context', 'kontext', 'kontextu', 'kontextove'].includes(word)) &&
        words.some(word => ['window', 'headroom', 'reserve', 'rezerva', 'rezervu', 'okno', 'okna'].includes(word));
    const estimation = contextPlanning || (words.some(word => ['cost','price','cena','cenu','naklady','stat'].includes(word)) &&
        words.some(word => ['advisory','estimate','odhad','orientacni','calculate','spocitej','kolik'].includes(word)));
    const continuation = words.some(word => ['resume','continue','pokracuj','navaz'].includes(word)) &&
        words.some(word => ['stream','toku','tok'].includes(word)) &&
        words.some(word => ['response','odpoved','odpovedi'].includes(word));
    const recognized = estimation ? 'estimate' : continuation ? 'responses.retrieve' : exact;
    const intents = matchesVocabulary(words, intentWords);
    if (intents.includes('read') && words.includes('upload') && intents.includes('start') &&
        !words.some(word => word !== 'upload' && intentWords.start.split(' ').includes(word))) {
        intents.splice(intents.indexOf('start'), 1);
    }
    const mentionsStatus = words.includes('status') || words.includes('stav');
    if (mentionsStatus && intents.length === 1 && intents[0] === 'search') intents[0] = 'read';
    if (mentionsStatus && (!intents.length || intents.some(intent => ['start', 'stop', 'delete'].includes(intent)))) {
        if (!intents.includes('read')) intents.push('read');
    }
    const subjects = discoverSubjects(words.filter(word => word !== 'upload' || intents.includes('read')));
    if (subjects[0] === 'responses' && intents.length === 2 && intents.includes('count') && intents.includes('read')) {
        intents.splice(intents.indexOf('read'), 1);
    }
    if (subjects[0] === 'update.status' && intents.includes('edit') &&
        !words.some(word => word !== 'update' && intentWords.edit.split(' ').includes(word))) {
        intents.splice(intents.indexOf('edit'), 1);
        if (!intents.length) intents.push('read');
    }
    const metadataRequested = words.some(w => ['metadata','velikost','size'].includes(w) || (w === 'informace' && words.includes('souboru')));
    const contentRequested = words.some(word => ['content', 'contents', 'obsah', 'obsahu', 'bytes', 'bajty'].includes(word)) ||
        (!metadataRequested && words.some(word => ['download', 'stahni', 'stahnout'].includes(word)));
    const listRequested = words.some(word => ['list', 'seznam', 'vypis', 'vypsat'].includes(word));
    const contentActions = { files: 'files.content', 'sessions.artifacts': 'sessions.artifacts.content',
        'vectorstores.files': null, 'containers.files': 'containers.files.content.retrieve' };
    const normalized = query.toLowerCase().normalize('NFD').replace(/\p{Default_Ignorable_Code_Point}/gu,'').replace(/\s+/gu,' ').replace(/\p{M}/gu,'').replace(/[’‘ʼ`´']/g,'');
    // A prohibition or quoted example should not be ranked as a command.
    const explanation = /\b(?:explain|what happens if|how (?:can|do|would) i|vysvetli|co se stane|(?:jen(?:om)?|pouze) (?:popis|ukazka)|priklad\w*|example\w*|for illustration|show how to|only describe|plan to|jak funguje|jen pro ukazku)\b/.test(normalized);
    const hypothetical = explanation || /\b(?:nedovol\w*|nemus\w*|disabled|undo|(?:pouze|jen) ukaz,? jak|only show how)\b/.test(normalized) || /\b(?:nech (?:ten )?soubor byt|leave (?:this |the )?file alone|nevytvar\w*|nevypin\w*|neaktiv\w*|neotevir\w*|refrain|unable|refuse|prevent|avoid|prohibited|under no circumstances|explain how|nezkousej\w*|ani nahodou|nepotrebuj\w*|vysvetli|zabran\w*|odmit\w*)\b/u.test(normalized) ||
        /["“”„«»]|(?:^|\s)'[^']+'(?:\s|$)/u.test(query);
    const restriction = /\b(?:ne|nikoli[v]?|forbid(?:den)?|nepreji|nem[a]|nepovol\w*|neni (?:povoleno|dovoleno)|nelze|zapomen|vyluc\w*|vynech\w*|misto toho|je chyba|wrong to|not allowed|nemel|nane[cč]isto|jen ukazka|nahled|simul\w*|dry[ -]?run|preview|example|disallow\w*|omit|rather than|instead of|without|do not|not|never|no|dont|skip|bez toho|zakaz\w*|nechci|nesm\w*|nespou\w*|nerus\w*|wont|refuse|avoid|refrain|unwanted|prohibit\w*)\b/.test(normalized);
    const denied = /\b(?:leave (?:my )?files intact|nobody|no one|out of bounds|off the table|neprichazi v uvahu|nemam souhlas|nikdo|neni souhlas|nic ne\w+|(?:change|delete|create|start|cancel) nothing|bez (?:jakychkoliv? )?zmen|nezasah\w*|nope|out of the question|stop trying|ignore|exclude|nepripust\w*|nemuz\w*|nemoh\w*|nehodla\w*|nemam v umyslu|nezahaj\w*|nespust\w*|nezaloz\w*|nezaklad\w*|against (?:delet|remov|cancel|start|upload)\w*|nepripada v uvahu|didnt|wouldnt|neednt|isnt allowed|off[\s-]+limits|out of bounds|under no condition|do not allow|radsi ne|nepreju si|nedovoleno|nevykon\w*|nevyzad\w*|nepovol\w*|v zadnem pripade|bez opravneni|neukaz\w*|nevypis\w*|lack(?:s|ing)? (?:the )?permission|not authorized|unauthori[sz]ed|permission denied|must not|no permission)\b/;
    const negated = /\bzadn(?:e|ou|a|y)\b/.test(normalized) || denied.test(normalized) || hypothetical || restriction || /\b(?:vyhni|neklikej\w*|nepouziv\w*|nemas|nemate|nemuzes|nemuzete|nedavam|nedavame|nepokousej\w*|nedel\w*|skip|mustnt|shouldnt|wont|stop before|neprepis\w*|nevkladej\w*|neodesil\w*|neposilej\w*)\b/.test(normalized) || /\b(?:dont|neither|cannot|cant|zakaz\w*|nikdy|v zadnem pripade|nesmi\w*|nechtej\w*|nebud\w*|neprovad\w*|nemaz\w*|nesmaz\w*|neodstran\w*|nezrus\w*|nenahrav\w*|nevymaz\w*|nepovol\w*|neni dovoleno)\b/.test(normalized) || words.some(word => ['not', 'never', 'no', 'dont', 'don', 'nezrus', 'nezastav', 'nechci', 'nechceme', 'nechces', 'nesmi', 'neprovadej', 'nezrusit', 'nemazat', 'nesmazat', 'nespoustet',
        'nespoustej', 'nemaz', 'nesmaz', 'neodstran'].includes(word));
    const constrainedMutation = intents.some(intent => ['start', 'stop', 'delete'].includes(intent)) &&
        words.some(word => ['without', 'except', 'excluding', 'avoid', 'preserve', 'preserving', 'keep', 'keeping', 'unless',
            'leave', 'leaving', 'retain', 'retaining', 'save', 'saving',
            'bez', 'krome', 'mimo', 'nech', 'nechat', 'ponech', 'ponechat', 'zachovej', 'zachovat'].includes(word));
    const wantsBatchErrors = subjects.includes('batches') && subjects.includes('files') &&
        words.some(word => /^(?:errors?|chyb\p{L}*)$/u.test(word));
    const excludesContent = (metadataRequested && !words.some(w => ['content','contents','obsah','bytes','bajty'].includes(w))) ||
        /\b(?:do not|dont|never)\s+(?:read|download|fetch)\b|\b(?:necti|necist|nechci obsah|nestahuj)\b/.test(normalized) || /(?:\b(?:without|avoid|exclude|no)\s+(?:file\s+|the\s+)?(?:download\w*|content|bytes)\b|\bbez\s+(?:cteni|stahovani|stazeni|obsahu)\b|\b(?:nestahuj|nestahovat)\b)/u
        .test(query.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''));
    const wantsBatchOutput = subjects.includes('batches') && !excludesContent &&
        words.some(word => ['output', 'outputs', 'vystup', 'vystupy'].includes(word)) &&
        words.some(word => ['download', 'collect', 'stahni', 'stahnout'].includes(word));
    const lookupModel = subjects[0] === 'models' && words.includes('id') && !listRequested;
    const apiPricing = words.some(word => ['pricing','cenik'].includes(word)) && words.includes('api');
    const findUploadMetadata = subjects[0] === 'uploads' && intents.includes('read') && metadataRequested;
    const attachments = subjects.includes('responses') && subjects.includes('files') &&
        words.some(word => ['attached', 'uploaded', 'attachment', 'prilohou', 'priloha', 'prilozenym'].includes(word));
    const contentSearch = subjects[0] === 'vectorstores.files' &&
        (contentRequested || words.some(word => ['in','inside','within','obsah','obsahu','v','ve'].includes(word)));
    const naturalLookup = intents.length <= 1 && ({
        read: wantsBatchErrors ? 'batches.retrieve' : wantsBatchOutput ? 'batches.wait' : lookupModel ? 'models.retrieve' : findUploadMetadata ? 'uploads.retrieve' : null,
        search: lookupModel ? 'models.retrieve' : contentSearch ? 'vectorstores.search' : subjects[0] === 'result.list' ? 'result.list' : null,
        start: attachments ? 'responses.create' : null,
    })[intents[0] ?? (lookupModel ? 'read' : '')];
    const uploadRoute = findUploadMetadata && !Object.hasOwn(catalogue, 'uploads.retrieve');
    const ambiguous = intents.length > 1 || subjects.length > 1 || negated || constrainedMutation ||
        /^(?:list|show|vypis|seznam) (?:projects?|projektu|projekty)$/.test(literal.normalize('NFD').replace(/\p{M}/gu, ''));
    const combined = !ambiguous && !listRequested && (!intents.length || intents[0] === 'read') &&
        contentRequested && metadataRequested && contentActions[subjects[0]];
    const lookup = !negated && !constrainedMutation
        ? naturalLookup || (estimation || continuation || apiPricing
            ? !intents.some(intent => ['start','stop','delete','edit','steer'].includes(intent)) &&
                (apiPricing ? 'estimate' : recognized) || exact : exact)
        : exact;
    // Whole-phrase matches only. Do not route a qualified or negative
    // request to a remote action merely because one noun matches.
    const phrase = literal.normalize('NFD').replace(/\p{M}/gu,'').replace(/[\s\p{Dash_Punctuation}]+/gu,' ')
        .replace(/\b(?:please|prosim)\b|(?: for me| pro me)$|(?:…|\p{Extended_Pictographic}\uFE0F?)+$/gu,' ')
        .trim().replace(/\s+/g,' ');
    const requestedIds = [...new Set((literal.match(/[\p{L}\d_]+(?:[.-][\p{L}\d_]+)*/gu) ?? [])
        .filter(x => /[._-]/.test(x)).map(x => Object.hasOwn(aliases,x) ? aliases[x] : ids.get(normalizeId(x))).filter(Boolean))];
    // Keep an explicit list exception only if it names a distinct operation.
    const distinctList = requestedIds.length===2 && !hypothetical && (
        /^(?:list )?([\w.]+\.list)(?:,? (?:not|nikoliv?|ne|bez|instead of|(?:but )?do not)) [\w.]+$/.exec(normalized.trim())?.[1] ??
        /^(?:do not|nikdy) [\w.]+, (?:just|pouze) ([\w.]+\.list)$/.exec(normalized.trim())?.[1]);
    const quoted=/["“”„«»]|(?:^|\s)'[^']+'(?:\s|$)/u.test(query);
    const listOnly=!quoted && !explanation && (negated||constrainedMutation) ? scopedList(normalized) : null;
    const metadataList=/^list files with metadata without (?:downloading|content)$/.test(normalized);
    const safeRead = listOnly || (distinctList && requestedIds.includes(distinctList) && catalogue[distinctList]?.kind==='read' ? distinctList :
        metadataList ? 'files.list' : null);
    const named = !Object.hasOwn(catalogue,exact) && requestedIds.length === 1 && /^(?:(?:akce|run|spust|pouzij|use|action)\s+)*[\w.-]+$/.test(phrase) ? requestedIds[0] : null;
    // Strip affirmative prefixes only when the entire remainder is a literal
    // catalog key. In particular, "skip" is part of the key update.skip.
    const prefixedId = literal.normalize('NFC').replace(/^(?:(?:please|prosím|prosim|akce|action|run|spust|spusť|pouzij|použij|use)\s+)+/u, '');
    const webhookList=/^(?:webhook list|list (?:all )?webhooks|seznam webhooku)$/.test(phrase);
    const outsideCatalog = webhookList || /^(?:list (?:all |my |the )?(?:conversations|responses)|ukonci konverzaci|end (?:a |the )?conversation)$/.test(phrase);
    // Match the affirmative read and its disjoint restriction as a unit.
    // Bind a pronoun only when both the antecedent and the requested
    // operation are explicit. Do not recover a verb from a veto alone.
    const reference=normalized.replace(/^(?:please |prosim |can you )/,'')
        .replace(/\s*(?:[,;!]|\.(?=\s)|\bbut\b|\bale\b)\s*/g,' ').replace(/\s+/g,' ').trim();
    const referredRead=!quoted&&!explanation&&[
        [/^(?:do not|dont|never) delete (?:the |my )?response (?:just |only )?(?:get|retrieve) it$/, 'responses.retrieve'],
        [/^nesma(?:z|zat) (?:tuto )?odpoved (?:jen |pouze )?(?:ji )?nacti$/, 'responses.retrieve'],
        [/^(?:do not|dont|never) (?:delete|remove) (?:the |my |any )?files (?:just |only )?(?:list them|show their list)$/, 'files.list'],
        [/^(?:list|show) (?:my |all )?files without (?:deleting|removing) (?:anything|them|any(?: files)?)$/, 'files.list'],
        [/^do not use files\.delete use files\.list instead$/, 'files.list'],
        [/^(?:list|show) files not (?:delete|remove) them$/, 'files.list'],
        [/^vypsat soubory ano (?:s?mazani|odstraneni) vylucuji$/, 'files.list'],
        [/^nesma(?:z|zat) soubor (?:jen |pouze )?(?:ho |jej )?najdi$/, 'files.list'],
        [/^(?:get|show|retrieve) (?:the )?file metadata (?:do not|dont|never) (?:download|read) it$/, 'files.retrieve'],
        [/^(?:do not|dont|never) cancel (?:my |the |this |a )?batch (?:just |only )?check (?:its |the )?status$/, 'batches.retrieve'],
        [/^check (?:my |the |this |a )?batch(?: status)? without cancell?ing(?: it)?$/, 'batches.retrieve'],
        [/^(?:nezrus(?:it)?|nerus) (?:tuto )?davku (?:jen |pouze )?zjist(?:i|it) (?:jeji )?stav$/, 'batches.retrieve'],
        [/^(?:dont|do not) list files (?:only |just )?(?:show the batch list|list batches)$/, 'batches.list'],
    ].find(([re])=>re.test(reference))?.[1];
    const constrainedRead = referredRead || [
        [/^(?:zjisti vlastnosti souboru bez cteni obsahu|(?:(?:zjisti|ukaz) )?metadata souboru bez (?:cteni|stahovani) obsahu|(?:(?:show|get|retrieve) )?(?:the )?file metadata without (?:downloading|reading)(?: (?:the )?(?:content|file))?)$/, 'files.retrieve'],
        [/^(?:check batch status without cancelling|(?:zjisti )?stav davky bez zruseni)$/, 'batches.retrieve'],
        [/^(?:get|retrieve) (?:the )?response,? (?:do not|dont) delete (?:it|the response)$/, 'responses.retrieve'],
        [/^obnov stream odpovedi$/, 'responses.retrieve'],
        [/^(?:bez (?:mazani|nahravani),? (?:vypis|zobraz|ukaz) (?:mi )?(?:vsechny )?soubory|(?:vypis|zobraz|ukaz) soubory bez (?:mazani|nahravani))$/, 'files.list'],
        [/^(?:get|fetch|retrieve) (?:the |a )?response without delet(?:ing|ion)(?: it)?$/, 'responses.retrieve'],
        [/^(?:count|measure) (?:input )?tokens without (?:a model run|running (?:the |a )?model)$/, 'responses.inputtokens']
    ].find(([re])=>re.test(phrase))?.[1];
    const videoRequest=/^(?:gpt live (?:1[ .]2 )?(?:live )?video|live video|webrtc video|zive video|video (?:via |over |pres )?webrtc)$/.test(phrase);
    const targeted = [
        [/^(?:vypis metadata souboru|ukaz metadata souboru|show uploaded file metadata|display file metadata)$/, 'files.retrieve'],
        [/^(?:search (?:the )?vector store files|vyhledej obsah ve vektorovem ulozisti)$/, 'vectorstores.search'],
        [/^(?:export (?:srt|vtt|webvtt)|(?:vytvor(?:it)?|vygeneruj) (?:ceske|cesky|slovenske|anglicke) titulky)$/, 'audio.captions'],
        [/^(?:verify audio|over zvuk|over nahravku|check audio file)$/, 'audio.verify'],
        [/^(?:what (?:saved )?results do i have|list saved results)$/, 'result.list'],
        [/^(?:verze (?:aplikace|legata|legatus)|(?:zkontroluj|zjisti) verzi|check (?:the )?installed version|(?:current|running|installed|latest)(?: legatus)? version|(?:kterou|jakou) verzi (?:legata |legatus )?pouzivam)$/, 'update.status'],
        [/^davky nech bezet,? jen je vypis$/, 'batches.list'],
        [/^(?:(?:(?:create|generate|make) )?(?:(?:local|srt|vtt|webvtt) )?(?:subtitles|captions)(?: from (?:a |the )?transcript)?(?: (?:in|as) (?:srt|vtt|webvtt))?|srt|vtt|(?:vytvor(?:it)? |vygeneruj )?(?:(?:srt|vtt|webvtt) )?titulky(?: z prepisu)?(?: (?:ve formatu |jako )?(?:srt|vtt|webvtt))?)$/, 'audio.captions'],
        [/^(?:(?:create|generate|make) (?:an? |the )?)?(?:srt|vtt|webvtt) from (?:a |the )?transcript(?:ion)?$/, 'audio.captions'],
        [/^(?:audio estimate|audio token budget|odhad tokenu zvuku)$/, 'audio.estimate'],
        [/^(?:local schema check|openai cli preview|nahled openai cli)$/, 'cli.preview'],
        [/^(?:verify daybreak access|over pristup (?:k )?daybreak|daybreak access)$/, 'daybreak.access'],
        [/^(?:collect agents costs|nacti naklady delegovani)$/, 'costs.collect'],
        [/^(?:compare cache|compare prompt cache|porovnej cache)$/, 'cache.compare'],
        [/^(?:(?:run|start|launch) (?:a |an )?(?:github (?:actions )?ci diagnosis|openai ci diagnosis|openai code review|independent (?:pr|pull request) review)|(?:spust|proved|udelej) (?:diagnostiku (?:selhani )?(?:github actions|ci)|(?:nezavislou )?revizi (?:pr|pull requestu))|run pinned github review|spust pripnutou revizi)$/, 'agent.review'],
        [/^(?:(?:diagnostikuj|prover) (?:beh |selhani )?ci|zkontroluj (?:pr|pull request) na githubu|review (?:a |the )?github pull request and retrieve (?:the )?agent report|start a review with agent\.review)$/, 'agent.review'],
        [/^(?:priprav (?:jen )?navrh (?:kontroly|revize) (?:pr|pull requestu)|prepare (?:a )?(?:pr|pull request) review)$/, 'agent.prepare'],
        [/^(?:remote recovery|recover remote|obnov vzdalenou ulohu|check remote task status|recover (?:a )?response by id|prevezmi vysledek vzdalene (?:odpovedi|ulohy))$/, 'remote.recover'],
        [/^(?:reconcile webhook|zpracuj webhook)$/, 'webhook.reconcile'],
        [/^(?:watch models|hlidej modely|sleduj modely v receptech|monitor model retirements)$/, 'recipes.watch'],
        [/^(?:scan credit sources|najdi zdroje kreditu|detekuj budouci podporu cteni zustatku)$/, 'funding.scan'],
        [/^(?:project rate limits|rychlostni limity projektu)$/, 'admin.projects.rates.list'],
        [/^(?:project spend limit|vydajovy limit projektu)$/, 'admin.projects.spend.retrieve'],
        [/^(?:organization spend limit|vydajovy limit organizace)$/, 'admin.spend.retrieve'],
        [/^(?:openai )?(?:ci diagnosis|code review|security review)(?: agent)?$|^(?:diagnostikuj|over) (?:selhani|chybu) github actions$|^zkontroluj (?:github )?pull request$/, 'agent.prepare'],
        [/^(?:(?:over|zkontroluj) )?(?:zivotnost modelu|koncici modely)$/, 'recipes.review'],
        [/^(?:how much (?:openai |api )?credit is left|over aktualni zustatek volnych kreditu)$/, 'funding'],
        [/^(?:reconcile costs|vyhodnot naklady delegovani|porovnej zauctovane naklady s cenikem)$/, 'costs.review'],
        [/^(?:over doruceni webhooku|verify webhook delivery)$/, 'webhook.review'],
        [/^(?:porovnej http a websocket|websocket pilot)$/, 'responses.pilot'],
        [/^(?:obnov (?:ztracene spojeni websocket|prerusenou relaci)|mcp tasks)$/, 'jobs'],
        [/^priprav pokracovani (?:jen )?pro chybejici casti$/, 'batch.plan'],
        [/^kolik tokenu zabere (?:tento |tenhle )?text$/, 'responses.inputtokens'],
        [/^(?:ci diagnosis agent|github pull request review|github pr review|revize pull requestu)$/, 'agent.prepare'],
        [/^(?:responses tools configuration update|configuration_update|zmena nastroju responses)$/, 'responses.create'],
        [/^(?:gpt 6\.3 astra|gpt image 2\.6 (?:sunburst|flare))$/, 'models.retrieve'],
        [/^(?:openai developers(?: plugin)?|openai platform plugin)$/, 'funding'],
        [/^(?:list model permissions|project model allow list)$/, 'admin.projects.modelpermissions.retrieve'],
        [/^(?:project text watermarking|project watermark settings)$/, 'admin.projects.watermark.retrieve'],
        [/^(?:run remote session|start remote session)$/, 'sessions.create'],
        [/^(?:check indexing batch|vector store batch status)$/, 'vectorstores.batches.retrieve'],
        [/^(?:download skill version|stahnout verzi skillu)$/, 'skills.versions.content.retrieve'],
        [/^(?:gpt live 1[ .]2|negotiate (?:a )?(?:live )?webrtc session|live webrtc session)$/, 'live.create'],
        [/^(?:gpt transcribe|prepis zvukoveho souboru|prepis audio souboru|prepis souboru se zvukem|transcribe audio file)$/, 'audio.transcriptions.create'],
        [/^(?:(?:get |show )?usage costs by model(?: family)?|naklady podle modelu|agents api costs)$/, 'admin.usage.costs'],
        [/^(?:(?:diagnose|troubleshoot) (?:a )?failed github actions run|diagnostika (?:selhani )?github actions|openai ci v1|openai code review v1|review (?:a )?pull request|kontrola pull requestu|openai security v1)$/, 'agent.prepare'],
        [/^(?:(?:predchozi uprava )?previous_request_id|encrypted_edit_state|continue (?:an )?image edit|pokracovat v uprave obrazku)$/, 'images.edit'],
        [/^(?:model deprecations|model shutdowns|koncici modely|zastarale modely)$/, 'recipes.review'],
        [/^(?:project model permissions|povolene modely projektu)$/, 'admin.projects.modelpermissions.retrieve'],
        [/^(?:webhook delivery|verify webhook|overeni webhooku)$/, 'webhook.review'],
        [/^(?:plugin eval events|codex command failures)$/, 'events.review'],
        [/^(?:cost reconciliation|reconcile agents costs)$/, 'costs.review'],
        [/^(?:project service tier|vychozi tarif projektu)$/, 'admin.projects.tier.retrieve'],
        [/^(?:list (?:all |my )?results|find local results)$/, 'result.list'],
        [/^(?:precti vysledek ulohy|pokracuj ve cteni vysledku)$/, 'result.read'],
        [/^(?:review audit evidence|check audit findings|(?:zkontroluj|over) (?:dukazy|nalezy) auditu)$/, 'audit.review'],
        [/^(?:(?:verify|check) (?:saved )?batch (?:answers|content)|(?:over|zkontroluj) (?:obsah|odpovedi|vysledky) davky)$/, 'batch.check'],
        [/^(?:compare (?:paired )?trials|porovnej (?:parove )?pokusy)$/, 'trials.compare'],
        [/^(?:judge agreement|compare (?:judges|graders)|(?:vyhodnot|porovnej) hodnotitele)$/, 'judges.review'],
        [/^(?:ukaz stav ulohy|obnov nedokoncenou ulohu)$/, 'jobs'],
        [/^(?:naplanuj opakovani davky|priprav opakovani neuspesnych radku davky)$/, 'batch.plan'],
        [/^(?:vymaz nahrany soubor)$/, 'files.delete'],
        [/^(?:find file by name|vypis subory)$/, 'files.list'],
        [/^(?:retrieve latest release|latest legatus release)$/, 'update.check'],
        [/^(?:find vector stores|list vector stores)$/, 'vectorstores.list'],
        [/^(?:odhadni cenu|estimate the cost)$/, 'estimate'],
        [/^(?:ukaz|vyhledej|najdi|zobraz|vypis|show|find|list) (?:(?:mi|moje|me|my|all|vsechny|the|existing|existujici|uploaded|nahrane) )*(?:soubory|files)(?: by (?:name|purpose))?$/, 'files.list'],
        [/^(?:najdi (?:ulozene )?vysledky|seznam ulozenych vysledku|find (?:saved )?results)$/, 'result.list'],
        [/^(?:list |show |ukaz |vypis |zobraz |seznam )?(?:(?:all |my )?session items|items (?:in|of) (?:a |the )?session|polozky relace|polozek relace)$/, 'sessions.items.list'],
        [/^(?:list |show |ukaz |vypis |zobraz |seznam )?(?:skill versions|verze skillu|verzi skillu)$/, 'skills.versions.list'],
        [/^(?:estimated price of this request|cena (?:dotazu|pozadavku)|kolik to stoji|estimate price|token price|prices?)$/, 'estimate'],
        [/^(?:zjisti stav ulohy|stav uloh|show local jobs|jobs status)$/, 'jobs'],
        [/^(?:preview batch retry|batch retry preview|nahled opakovani davky)$/, 'batch.plan'],
        [/^(?:kolik mam kreditu|billing balance|verify api balance|remaining (?:api )?credits?)$/, 'funding'],
        [/^(?:spocitej tokeny|count tokens)$/, 'responses.inputtokens'],
        [/^(?:get usage costs)$/, 'admin.usage.costs'],
        [/^(?:zobraz stav aktualizace)$/, 'update.status'],
    ].find(([re])=>re.test(phrase))?.[1];
    const affirmativeList=listClause(normalized);
    const choices = videoRequest ? ['live.video','live.create'] : affirmativeList ? [affirmativeList] : constrainedRead ? [constrainedRead] : targeted && Object.hasOwn(catalogue,targeted) ? [targeted] : prefixedId !== literal && Object.hasOwn(catalogue, prefixedId) ? [prefixedId] : safeRead ? (metadataList ? ['files.list','files.retrieve'] : [safeRead]) : negated || constrainedMutation ? undefined : named ? [named] : [
        [/^(?:(?:list|show) (?:all |my |the )?files|(?:vypis|vypsat|zobraz|ukaz) (?:mi )?(?:vsechny )?soubory)$/, ['files.list']],
        [/^(?:(?:list|show) (?:all |my |the )?(?:existing )?batches|(?:vypis(?:te)?|vypsat|zobraz(?:te)?|ukaz(?:te)?) (?:mi )?(?:vsechny |dostupne |stavajici |existujici )?davky|vsechny (?:existujici |stavajici |dostupne )?davky)$/, ['batches.list']],
        [/^(?:compare (?:funding observations|credits)|how much (?:credit|money) (?:do i have|is left)|(?:porovnej|zkontroluj|prohledni) (?:stav kreditu|kredity|financovani)|porovnani zustatku|(?:zbyvajici )?denni (?:limit tokenu|tokeny)|mam dost kreditu)$/, ['funding']],
        [/^(?:(?:list|show|get|display|read|fetch|retrieve|inspect|view) (?:the |all )?input items (?:of|from|for) (?:the |a )?response(?: resp_\w+)?|zobraz vstupy (?:k )?odpovedi(?: resp_\w+)?)$/, ['responses.inputitems.list']],
        [/^(?:list|show|display) (?:all )?versions of (?:this |the |a )?skill$|^ktere verze skillu mam$/, ['skills.versions.list']],
        [/^(?:list|show|display) (?:all )?runs of (?:this |the |an )?automation$|^jaka spusteni ma (?:tahle |tato )?automatizace$/, ['automations.invocations.list']],
        [/^(?:(?:list|show|read) (?:the )?conversation items|(?:vypis|zobraz) polozky konverzace)$/, ['conversations.items.list']],
        [/^(?:cancel (?:the )?multipart upload|zrus nahravani po castech)$/, ['uploads.cancel']],
        [/^(?:stornuj|zrus) davku(?: batch_\w+)?$/, ['batches.cancel']],
        [/^(?:stahni nahravku zive relace|download (?:the )?live session recording)$/, ['live.sessions.downloadrecording']],
        [/^(?:opet spust|obnov) pozastavenou automatizaci$/, ['automations.resume']],
        [/^(?:preved (?:tento )?text na mluvene slovo|namluv (?:mi )?text)$/, ['realtime.speech']],
        [/^(?:get |show |display |list |read |fetch |retrieve |view |inspect )?(?:the |a |my |all )?(?:responses?['’]?s? )?input items(?: list| only| for (?:a |the )?response)?$|^(?:nacti|zobraz|vypis) (?:vstupy|vstupni polozky|vstupne polozky) odpoved[ie]$/, ['responses.inputitems.list']],
        [/^(?:(?:kolik|jaky|jak|mam|zbyva|mi|je|mame|stav|zjisti|over|aktualni|volneho|volnych|zustatek|api|kreditu|kredit|kredity|kreditech|na|uctu|openai|dostupneho) +)*kredit(?:u|y|ech)?(?: (?:mam|mame|mi|zbyva|zbyvaji|na uctu|api|openai))*$/, ['funding']],
        [/^(?:read|show|open) (?:a |the |my )?local result(?: file)?$|^(?:precti|precitaj) (?:mistni|lokalni|lokalny) vysled(?:ek|ok)$/, ['result.read']],
        [/^(?:get|retrieve|read|show) (?:the |a )?stored response$|^nacti ulozenou odpoved$/, ['responses.retrieve']],
        [/^(?:zjisti|zisti|ukaz|over|vypis) (?:mi )?stav (?:davky|batche)$/, ['batches.retrieve']],
        [/^(?:convert|turn|synthesize|generate|read) (?:this |my |the )?text (?:into|to|as) (?:audio|speech|voice)$/, ['realtime.speech']],
        [/^(?:spocit(?:as|ejte|ej)(?: mi)? (?:vstupni )?tokeny|zmer delku vstupu v tokenech|(?:check )?token count)$/, ['responses.inputtokens']],
        [/^(?:ukaz (?:rozbehnute|bezici|aktivni) ulohy|co jeste bezi|what jobs are running|show active jobs)$/, ['jobs']],
        [/^(?:(?:kde jsou )?lokalni vysledky|zobraz seznam vysledku|jake mam soubory s vysledky|show local result files|list (?:my |the )?results|what local outputs do i have)$/, ['result.list']],
        [/^(?:otevri vysledek ze souboru|ukaz obsah vysledku|precti soubor s vysledkem|show output file contents|read my result file)$/, ['result.read']],
        [/^(?:(?:prepis|prepsat|preved) (?:mi )?(?:nahravku|zvuk|rec|audio)(?: do textu| na text)?|udelej prepis audia|transcribe (?:a |my |this )?(?:recording|audio(?: file)?)|(?:turn|convert) (?:my |the )?(?:speech|audio(?: recording)?) (?:in)?to text)$/, ['audio.transcriptions.create']],
        [/^(?:(?:vygeneruj|vytvor|nakresli)(?:te)? (?:mi )?obrazek|(?:draw|create|make) (?:me )?(?:a picture|an image))$/, ['images.generate']],
        [/^(?:(?:docasne )?(?:pozastav|prerus) (?:tu |mi )?automatizaci|(?:temporarily )?pause (?:my |an |the )?automation|put automation on hold)$/, ['automations.pause']],
        [/^(?:(?:obnov|pokracuj|znovu povol) (?:tu |prosim |v )?automatizaci|(?:resume|reactivate) (?:my |an |the )?(?:paused )?automation)$/, ['automations.resume']],
        [/^(?:spocitej|spocitat|pocet|calculate|count) (?:vstupni(?:ch)? |input )?(?:tokeny|tokenu|tokens)(?: without a model run)?$/, ['responses.inputtokens']],
        [/^(?:get |list |show )?response input items$/, ['responses.inputitems.list']],
        [/^(?:ukaz vsechny soubory|zobraz dokumenty v ulozisti|which files have i uploaded|bez obsahu vypis seznam souboru)$/, ['files.list']],
        [/^(?:najdi soubor podle (?:id|identifikatoru)|zjisti velikost souboru|file size|kolik bajtu ma soubor|how large is the file)$/, ['files.retrieve']],
        [/^download metadata only$/, ['files.retrieve','models.retrieve']],
        [/^(?:stav instalace|installation status)$/, ['update.status']],
        [/^(?:zobraz cenu api|zkontroluj cenu odpovedi)$/, ['estimate']],
        [/^(?:overit |over |zjisti )stav ulohy$/, ['jobs']],
        [/^detail modelu$/, ['models.retrieve']],
        [/^pockej na dokonceni davky$/, ['batches.wait']],
        [/^priprav opakovani (?:expirovane )?davky$/, ['batch.plan']],
        [/^(?:seznam uloh|co prave bezi|rozpracovane ulohy|list jobs|running jobs)$/, ['jobs']],
        [/^(?:najdi soubory vysledku|find local results)$/, ['result.list']],
        [/^(?:nacist vysledek ze souboru|get result by file name|read local result|show local result file)$/, ['result.read']],
        [/^(?:zkontroluj aktualizace|(?:how to (?:manually )?)?check for updates|update check)$/, ['update.check','update.status']],
        [/^(?:kolik jsme utratili|show spend)$/, ['admin.usage.costs']],
        [/^vygeneruj obrazek$/, ['images.generate']],
        [/^uprava obrazku$/, ['images.edit']],
        [/^prepis zvuk$/, ['audio.transcriptions.create']],
        [/^(?:preved text na rec|namluv text)$/, ['realtime.speech']],
        [/^(?:pozastav(?:it)? automatizaci|(?:pause|suspend) (?:the )?automation)$/, ['automations.pause']],
        [/^(?:obnov(?:it)? automatizaci|(?:resume|unpause) (?:the )?automation)$/, ['automations.resume']],
        [/^(?:list results|show results|vypis vysledky|seznam vysledku)$/, ['result.list']],
        [/^(?:read result|read results|cist vysledky|precti vysledek)$/, ['result.read']],
        [/^(?:images?|image generation|obrazek|obrazky|generovani obrazku)$/, ['images.generate', 'images.edit']],
        [/^(?:text to speech|tts|prevod textu na rec|syntetizuj rec)$/, ['realtime.speech']],
        [/^(?:stt|transcribe audio|speech to text|prepis zvuku|prepis nahravky)$/, ['audio.transcriptions.create']],
        [/^(?:audio|zvuk)$/, ['audio.transcriptions.create', 'realtime.speech', 'live.audio']],
        [/^(?:resume job|job status|job recovery|recover job|obnov(?:it)? (?:ulohu|vysledek)|stav ulohy)$/,
            ['jobs', 'responses.retrieve', 'batches.retrieve', 'batch.plan']],
        [/^(?:delayed processing|deferred processing|odlozene zpracovani)$/, ['estimate', 'batches.create', 'responses.create']],
    ].find(([pattern]) => pattern.test(phrase))?.[1];
    const questionOnly = queryAsQuestion && requestedIds.length &&
        !(catalogue[exact]?.kind==='read'||(catalogue[exact]?.kind==='local'&&localReads.has(exact)));
    const excluded = outsideCatalog || questionOnly || !constrainedRead &&
        (/^(?:prosim )?bez (?:(?:jakeho|jake)koli[v]? )?(?:s?mazani|odstraneni) (?:souboru|davek)$/.test(phrase)||
        /\b(?:list|show|display) nothing\b/.test(phrase)||
        /^(?:ignore |bez (?:mazani|nahravani|volani) |bez [\w.-]+$|nemaz [\w.-]+$)/u.test(phrase));
    const candidates = excluded ? [] : requestedIds.length && !choices && !Object.hasOwn(catalogue,lookup) ? [] : choices ? choices.filter(action=>Object.hasOwn(catalogue,action)).map(action => [action, catalogue[action]]) : Object.hasOwn(catalogue, lookup) ? [[lookup, catalogue[lookup]]] : ambiguous ? [] :
        combined ? [combined, subjects[0] + '.retrieve'].map(action => [action, catalogue[action]]) :
            Object.entries(catalogue);
    const matches = candidates.flatMap(([action, meta]) => {
        const [summary, tags] = recipes[action] ?? [];
        const actionWords = tokensOf(action);
        const recipeWords = tags ? tokensOf(tags) : [];
        const exactMatch = action === lookup || Boolean(choices);
        if (excludesContent && (meta.kind === 'download' || Object.values(contentActions).includes(action) || action === 'result.read')) return [];
        const { resource, intent: routeIntent } = routeFor(action);
        const intent = intents[0];
        const subject = subjects[0];
        const startsRemoteWork = meta.startsRemoteWork ?? meta.startsJob ?? false;
        const affectsRemote = startsRemoteWork || meta.mutatesRemoteState || meta.startsJob;
        if (hypothetical && affectsRemote) return [];
        if (readOnly && (affectsRemote || !(meta.kind === 'read' || action === 'defense-factory.status' ||
            (meta.kind === 'local' && localReads.has(action))))) return [];
        const sameIntent = Boolean(intent && intent === routeIntent);
        const sameResource = subject === resource || subject === action;
        const compatible = !intent || sameIntent ||
            (intent === 'recover' && ['read', 'monitor'].includes(routeIntent)) ||
            (intent === 'search' && (subject === 'vectorstores.files' && action === 'vectorstores.files.list' ||
                subject === 'models' && action === 'models.list' || subject === 'batches' && action === 'batches.list' || action === 'jobs'));
        if (!exactMatch && (!compatible || !subjectMatch(subject, action, resource, intent) ||
            (affectsRemote && (!sameResource || !sameIntent)))) return [];
        const explicitContent = contentRequested && !metadataRequested && Object.hasOwn(contentActions, subject);
        if (!exactMatch && explicitContent && action !== contentActions[subject] && (!intent || intent === 'read')) return [];
        const itemRead = ['get', 'inspect', 'retrieve', 'read', 'over', 'overit'].some(word => words.includes(word));
        const specificRead = sameResource && (metadataRequested || itemRead) && !listRequested && action.endsWith('.retrieve') &&
            action !== contentActions[subject];
        const score = choices ? 100 - choices.indexOf(action) : (exactMatch ? 100 : 0) + (sameResource ? 24 : 0) + (sameIntent && subject ? 12 : 0) +
            (specificRead || listRequested && sameResource && action.endsWith('.list') ? 8 : 0) + words.reduce(
            (sum, word) => sum + (actionWords.includes(word) ? 4 : 0) + (recipeWords.includes(word) ? 3 : 0), 0);
        return { action, score, matchReason: literal === action ? 'id' : safeRead ? 'restricted-read' : exactMatch ? 'intent' : 'related', summary, example: examples[action], interface: 'openai-agents.ps1',
            ...meta, credential: meta.credential ?? 'openai-project-api-key',
            ...(meta.mcp && mcpTools ? { mcp: { ...meta.mcp, available: mcpTools.includes(meta.mcp.tool) } } : {}),
            usesNetwork: meta.usesNetwork ?? false, mutatesRemoteState: meta.mutatesRemoteState ?? false,
            startsJob: meta.startsJob ?? false,
            startsRemoteWork };
    }).filter(match => match.score > 0).sort((a, b) => b.score - a.score || a.action.localeCompare(b.action));
    const targetedGuidance = videoRequest && matches.length ?
        'Start live.video in the host with authorized tracks. Its trusted exchange calls live.create for the SDP answer. Negotiation alone does not send video.' :
        choices?.[0]==='update.status' ?
        'Use update status (MCP update_status) for this process, the installed and selected release and the last observed upstream version. A cached check need not be current.' :
        webhookList ?
        'No endpoint listing in Legatus. Use an authorized Admin client. webhook.review checks a supplied delivery locally.' :
        outsideCatalog ?
        'No matching collection or end action. Specify an individual ID or the intended operation.' :
        choices?.[0] === 'jobs' ?
        'Start with local checkpoints. Use the original Response or Batch ID for remote status. A retry plan is not a resubmission.' :
        choices?.[0] === 'estimate' ? 'Compare current Batch and Flex eligibility, terms and capacity before submitting.' : !negated && !constrainedMutation && (
        wantsBatchErrors && naturalLookup ? 'Retrieve the Batch by Batch ID, then use error_file_id with files.content or collect with batches.wait.' :
        wantsBatchOutput && naturalLookup ? 'Use batches.wait with the Batch ID and an output directory, or files.content with the exact output_file_id.' :
        attachments && naturalLookup ? 'Use a supported input_file part in responses.create. Upload or identify the file separately as needed.' :
        uploadRoute ? 'No upload metadata read is exposed. Inspect the local upload receipt; after completion, use files.retrieve with the resulting File ID.' :
        (contextPlanning || literal === 'context_length_exceeded') && matches[0]?.action === 'estimate' ?
            'Count the full opening request, allow for later inputs, reasoning and output, and decide whether separate parts can preserve the required evidence.' :
        apiPricing ? 'Use current official OpenAI pricing for the selected model and tier as estimate input.' :
        matches[0]?.action === 'funding' ? words.includes('defense') && words.includes('factory')
            ? 'Use the connected Daybreak Defense Factory workspace for the current scan credit observation. Funding compares supplied observations.'
            : 'Use the signed-in billing website for current API credit. The signed-in OpenAI Developers plugin in Codex is a partial alternative. Funding compares sanitized observations offline.' :
        matches[0]?.mcp?.available === false ? 'This MCP server did not register the matched tool. Check its configured directories and the management setup.' : undefined);
    return { query, matches: matches.slice(0, limit).map(({ score, ...match }) => match),
        ...(readOnly ? { readOnly: true } : {}),
        otherMatches: Math.max(0, matches.length - limit), scope: 'local_catalog',
        version: legatusVersion, catalogueRevision: operationCatalogueRevision(),
        ...(videoRequest && matches.length===2 ? { workflow:{actions:['live.video','live.create'],
            reason:'The host owns the media tracks. Its server exchange negotiates SDP, not a second media stream.'} } : {}),
        ...(combined && matches.length === 2 ? { workflow: { actions: [subjects[0] + '.retrieve', combined],
            reason: 'Metadata and original bytes require separate reads with the same resource identity.' } } : {}),
        ...(!matches.length && /\b(?:wif|workload identity(?: federation)?|federovan\w* identit\w*)\b/.test(normalized) ?
            {guidance:'Configure workload identity before dispatch. See references/continuity.md#choose-a-project-credential.'} :
            explanation && !matches.length ? {guidance:'This is a request for information. Look up the exact operation in the local catalog without executing it.'} :
            readOnly && !matches.length ? {guidance:'No matching read-only operation. Check the exact catalog key and the intended scope.'} :
            targetedGuidance ? { guidance: targetedGuidance } : !matches.length ? { guidance: subjects.includes('unspecified-jobs') ? 'For local checkpoints use list_jobs or search for local checkpoints. For remote work specify Responses, Batch or an Agents session.' : constrainedMutation
            ? 'Check the requested operation and preservation constraints separately in the provider contract.'
            : ambiguous ? 'Use one affirmative intent and one subject or an exact action name.'
            : 'No action matched this intent and subject. Try an exact action name, the full catalog or openai explore.' } : {}) };
}

function validCount(value) { return Number.isSafeInteger(value) && value >= 0; }
function validMoney(value) { return Number.isFinite(value) && value >= 0; }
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
    if(evidence.publicDate||evidence.bundledDate){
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
    const tier=t=>['standard','default','background'].includes(t)?'standard':
        t==='priority' && /^gpt-(?:[1-4]|5(?:\.[0-6])?)(?:-|$)/.test(model)?'fast':t;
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
    function tokenCost(input, output, cached, writes) {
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
        return tokenCharge(bill,rates,discount);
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
        projectMatches && modelMatches && mode === capacity.mode;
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
        'responses.inputtokens':'POST','vectorstores.search':'POST' })[sourceAction] ??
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
    const queueNeed = queued && (forecast.queueScope !== 'partition' || partialRequest)
        ? Math.max(forecast.inputTokens, forecast.queuedInputTokens ?? 0) : forecast.queuedInputTokens;
    const checks = [
        ['tpm', remaining(capacity.tpm, capacity.tpmUsed), tpmNeeded],
        ['rpm', remaining(capacity.rpm, capacity.rpmUsed), forecast.rpm],
        ['sharedQueueInputTokens', remaining(capacity.sharedQueueInputTokens, capacity.sharedQueueUsed), queueNeed],
    ].map(([kind, free, need]) => {
        const numericalFit = free !== null && validCount(need) ? need <= free : null;
        const canConfirmFit = validPlan && (!deferred || kind==='sharedQueueInputTokens') && (kind !== 'tpm' || peakScope !== 'window-sample' || numericalFit === false);
        return { kind, free, need: validCount(need) ? need : null, numericalFit,
            fitsEstimate: scopeMatches && fresh && canConfirmFit ? numericalFit : null };
    });
    return { model, mode, modelLifecycle:lifetime, ...(cacheIssues.length ? { invalidCacheFields:cacheIssues } : {}),
        ...(badCapacity ? { capacityIssue:'invalid-capacity' } : {}),
        planValidation: badCapacity ? 'invalid-capacity' : validPlan ? 'valid' : modeKnown ? 'invalid-forecast' : 'unknown-mode',
        sameMinuteAdditionalInputTokens: validCount(extra) ? extra : null,
        currency: matchingPrice ? pricing.currency : null,
        estimatedTokenCost: estimate, observedTokenCostAtGivenRates: observed,
        estimateDelta: estimate !== null && observed !== null ? observed - estimate : null,
        ...(outOfRange.length ? { outOfRange } : {}),
        ...(usageIssue ? { observedUsageVerification: { state: 'unverified', reason: usageIssue } } : {}),
        observedTokens: usage ? { input: usage.input_tokens, output: usage.output_tokens,
            reasoning: usage.output_tokens_details?.reasoning_tokens } : null,
        ...(unusedFields.length?{unusedFields}:{}),
        ...(window?{completionWindow:window,tokenDiscountFactor:windowValid && !(deferred && inherited) && !inconsistentTier ? discount:null}:{}),
        planningWarnings: [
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
            ...(splitRate && forecast.inputTokens>threshold && estimate==null?[ambiguous?'price-per-request-required':'long-context-rate-required']:[]),
            ...(['batch','security'].includes(sourceAction)?['specify-source-operation']:[]),
            ...(!matchingPrice || !(priceCheckedAt !== null && priceValidUntil !== null && priceCheckedAt <= now &&
                priceValidUntil >= now) ? ['price-unconfirmed'] : []),
            ...(badCapacity || !scopeMatches || !fresh ? ['capacity-unconfirmed'] : []),
            ...(methodConflict ? ['source-method-conflict'] : [])
        ],
        pricingEvidence: matchingPrice ? { source: pricing.source, checkedAt: pricing.checkedAt, validUntil: pricing.validUntil,
            fresh: priceCheckedAt !== null && priceValidUntil !== null &&
                priceCheckedAt <= now && priceValidUntil >= now && priceValidUntil >= priceCheckedAt } : null,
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

export function benchmark({ cases, runs }) {
    if (!Array.isArray(cases) || !cases.length || !Array.isArray(runs) || !runs.length) throw Error('Supply benchmark cases and runs.');
    const identity = value => value.replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\u2800]/gu,'')
        .normalize('NFC').trim().replace(/\s+/gu,' ');
    const caseKeys = new Set();
    const expected = new Map();
    for (const [i, fixture] of cases.entries()) {
        if (Array.isArray(fixture?.expected)) {
            for (const [j, id] of fixture.expected.entries()) {
                if (typeof id !== 'string' || !findingId.test(id)) throw Error('Invalid benchmark case. cases[' + i + '].expected[' + j + '] must match ' + idPattern);
            }
        }
        if (typeof fixture?.id !== 'string' || !fixture.id.trim() || expected.has(fixture.id) ||
            !Array.isArray(fixture.expected) || fixture.expected.some(id => typeof id !== 'string' || !id) ||
            new Set(fixture.expected).size !== fixture.expected.length) throw Error('Invalid benchmark case.');
        const caseKey=identity(fixture.id);
        if(!visibleText(caseKey)||caseKeys.has(caseKey)) throw Error('Invalid or ambiguous benchmark case identity.');
        caseKeys.add(caseKey);
        expected.set(fixture.id, new Set(fixture.expected));
    }
    const groups = new Map();
    const profileKeys = new Map();
    const samples = [];
    for (const run of runs) {
        const truth = expected.get(run?.caseId);
        if (!truth || typeof run.profile !== 'string' || !run.profile.trim()) throw Error('Benchmark run needs a known caseId and profile.');
        const profileKey = identity(run.profile);
        if (!visibleText(profileKey)) throw Error('Benchmark profile has no visible identity.');
        if (profileKeys.has(profileKey) && profileKeys.get(profileKey) !== run.profile)
            throw Error('Ambiguous benchmark profile identity. Use distinct visible names.');
        profileKeys.set(profileKey,run.profile);
        validateAudit(run.report);
        const findings = run.report.findings;
        const matching = findings.filter(finding => truth.has(finding.id));
        const placeholder = value => {
            const key = identity(value).normalize('NFKC').replace(/^[\[({]+|[\])}]+$/gu,'').toLowerCase().replace(/\p{Default_Ignorable_Code_Point}/gu,'')
                .trim().replace(/[\s.!?…:;,]+$/gu,'').replace(/\s+/gu,' ');
            return !/[\p{L}\p{N}]/u.test(key) ||
                /^(?:n\s*\/?\s*a|none|null|unknown|pending|tbd|todo|未確認|žádné důkazy|no evidence(?: provided| available)?|not (?:available|tested|applicable)|žádn[ýáé]|bez důkaz[uů]|neověřeno|nedostupné)$/u.test(key);
        };
        // Distinguish a supplied locator from the truth of the referenced
        // claim. Do not fetch links or open arbitrary paths while scoring.
        const locator=value=>!placeholder(value) && /(?:^https?:\/\/\S+|^[\w.-]+:[^\s:]+|[^\s][#:/][\p{L}\d]|[^\s]\.[a-z\d]{1,10}$|^[a-f\d]{32,64}$)/iu.test(value.trim());
        const supported = findings.filter(finding => finding.status !== 'unverified' && finding.evidence.some(locator));
        const referenceMatches = matching.length;
        const accepted = supported.filter(finding => truth.has(finding.id)).length;
        const usageIssue = responseUsageIssue(run.usage, { partial: true });
        const usage = usageIssue ? undefined : run.usage;
        const row = { profile: run.profile, caseId: run.caseId, referenceMatches, accepted, evidenceAssessment:'reference-only',
            references:supported.map(f => ({id:f.id,kind:'supplied-reference',locations:f.evidence.filter(locator),contentsVerified:false})),
            ...(usageIssue ? { usageVerification: { state: 'unverified', reason: usageIssue } } : {}),
            unsubstantiated: findings.length - supported.length, falsePositives: findings.length - referenceMatches,
            missed: truth.size - accepted, elapsedMs: validCount(run.elapsedMs) ? run.elapsedMs : null,
            inputTokens: validCount(usage?.input_tokens) ? usage.input_tokens : null,
            cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? usage?.cachedInputTokens ?? null,
            outputTokens: validCount(usage?.output_tokens) ? usage.output_tokens : null,
            billedUsd: validMoney(run.billedUsd) ? run.billedUsd : null };
        samples.push(row);
        if (!groups.has(run.profile)) groups.set(run.profile, {rows:[], counts:new Map()});
        const {rows, counts}=groups.get(run.profile);
        rows.push(row);
        counts.set(row.caseId,(counts.get(row.caseId)??0)+1);
    }
    const profiles = [...groups].map(([profile, {rows, counts}]) => {
        const outOfRange = [];
        const sum = key => {
            if (rows.some(row => row[key] === null)) return null;
            const total = rows.reduce((acc, row) => acc + row[key], 0);
            if (key === 'billedUsd' ? validMoney(total) : validCount(total)) return total;
            outOfRange.push(key);
            return null;
        };
        const cost = sum('billedUsd');
        const accepted = sum('accepted');
        return { profile, runs: rows.length, coveredCases: counts.size,
            repetitionsByCase: Object.fromEntries([...expected.keys()].map(caseId =>
                [caseId, counts.get(caseId) ?? 0])),
            referenceMatches: sum('referenceMatches'), accepted, unsubstantiated: sum('unsubstantiated'),
            missed: sum('missed'), falsePositives: sum('falsePositives'),
            elapsedMs: sum('elapsedMs'), inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'),
            cachedInputTokens: sum('cachedInputTokens'), billedUsd: cost,
            ...(outOfRange.length ? { outOfRange } : {}),
            billedUsdPerAccepted: cost !== null && accepted > 0 ? cost / accepted : null };
    });
    const comparable = profiles.length > 1 && profiles.every(row => row.coveredCases === expected.size &&
        [...expected.keys()].every(id => row.repetitionsByCase[id] === profiles[0].repetitionsByCase[id]));
    return { samples, profiles, comparable, scope: 'provided_results_only',
        comparisonBasis: 'case-and-repetition-counts-only', independentAttemptsVerified: false,
        note: 'Accepted counts matching IDs with supplied references. Check the claims separately with audit.review. Use trials.compare for paired attempts.' };
}

async function readJson(filename) { return parseApiJson(await localText(filename)); }
async function readBatchJson(filename) { return parseBatchJson(await localText(filename)); }

const entry = process.argv[1];
const isMain = import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry) === fileURLToPath(import.meta.url));
if (isMain) {
    try {
        const [action, ...args] = process.argv.slice(2);
        const [value] = args;
        const argc = Object.hasOwn(localActions, action) && localActions[action].argc;
        if (argc && args.length !== argc) throw Error('Expected ' + localActions[action].input + '.');
        if (!argc && action!=='discover' && process.argv.length > (['catalog','audit.schema','funding.scan'].includes(action)?3:4))
            throw Error('Unexpected argument. For a Batch preview set preview:true in the plan and omit retryPath.');
        let result;
        if (action === 'catalog' && value === undefined) result = compactCatalog();
        else if (action === 'discover') {
            const options = process.argv.slice(4);
            const readOnly = options.at(-1) === '--read-only';
            if (readOnly) options.pop();
            if (options.length > 1) throw Error('Use discover QUERY [LIMIT] [--read-only].');
            result = discover(value, options.length ? Number(options[0]) : undefined, { readOnly });
        }
        else if (Object.hasOwn(localActions, action)) result = await localActions[action].run(...args);
        else throw Error('Choose one of catalog, ' + Object.keys(localActions).join(', ') + '.');
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } catch (error) {
        process.stderr.write(JSON.stringify({ error: error instanceof SyntaxError ? 'Invalid JSON or JSONL.' : error.message }) + '\n');
        process.exitCode = 1;
    }
}
