// Positive whole phrases only. A hint names an interface, never a grant.
// Keep the two directions of conversions and distinct accounting scopes apart.
const price='Use the selected model, tier and region. Compare a request estimate with usage and settled costs separately.';
const creds='Use a local doctor check and a scoped service read. A found binary, successful process exit or model list does not prove access to a specific operation.';
const voice='Choose transcription for speech input, speech for text input or a provider session for live media.';
const stop='Identify the exact remote object and project first. Cancellation and deletion are different operations. No generic stop is implied.';
const guide='references/';
const topics=[
    [/^(?:remote mcp|mcp tunnel|mcp approvals?|remote tools?)$/, 'mcp.review','Use a fresh, scoped list and compare the actual request and result.','continuity'],
    [/^(?:openapi|upstream check|schema changes|provider changes|zmeny api)$/, 'interfaces.compare interfaces.check','Compare a pinned local specification or explicitly request a public source check.','releases'],
    [/^(?:inventory export|inventory|project inventory)$/, 'inventory.review','Inspect missing projects and families with the original exit code.','operations'],
    [/^(?:tokenizer|plain text token count|local tokenizer|tiktoken|gpt tokenizer|offline tokens|pocet tokenu offline)$/, 'tokens.local cli.tokens responses.inputtokens','Choose an encoding for offline text. For an authorized full request count use the API. Only reported usage and billing describe an actual charge.','operations'],
    [/^(?:cen[ayu]|cenik|(?:overit |over |zjisti )?cen[ayu](?: za)? (?:tokeny|tokenu|pozadavku|dotazu)|over(?:it)? cenu|pricing|token prices?|(?:estimated?|plan) cost|cena|mena|prices?|fast mode|eu data residency)$/, 'estimate work.plan',price,'deferred-work'],
    [/^(?:naklady|uctovane naklady|skutecne naklady|costs?|spend|consumption|消費|استهلاك)$/, 'admin.usage.costs costs.review','Settled costs require matching organization, time and grouping. An estimate is a different observation.','funding'],
    [/^(?:zmen[ay] tarifu|service tier)$/, 'admin.projects.tier.retrieve estimate','Inspect the effective project tier. This does not change it.','deferred-work'],
    [/^(?:rozpocet|budget|snizit naklady|uspor[ay] tokenu|rozdelit praci|rozdeleni prace|plan work|work planning|task planning)$/, 'work.plan estimate lanes.plan',price,'deferred-work'],
    [/^(?:billing|credit balance|remaining credits?|zustatek(?: kreditu| kreditu api)?|kolik (?:mam|mame) kreditu)$/, 'funding',null,'funding'],
    [/^(?:input[ _]tokens|(?:token|input token) count|(?:pocet|pocitani|spocitani|spocitej) (?:vstupnich |vstupni )?token[uy])$/, 'responses.inputtokens estimate','Count the complete model request. The optional CLI tokenizer estimates plain text only.','api-workflows'],
    [/^(?:prevod (?:hlasu|re[cč]i|zvuku|audia|nahravky) (?:na|do) textu?|prepis(?:te)? (?:audia|reci|zvuku|nahravky|hlasu|audio|podcastu)|rozpoznavani (?:hlasu|reci)|rozpoznani reci|transkription|transcription|(?:speech|audio|voice) to text|transcribe (?:speech|audio|voice)|stt)$/, 'audio.transcriptions.create',voice,'api-workflows'],
    [/^(?:prevod textu (?:na|do) (?:hlas|zvuk|rec)i?|synteza (?:reci|hlasu)|text to (?:speech|voice|audio)|speech synthesis|tts)$/, 'realtime.speech',voice,'api-workflows'],
    [/^(?:voice|voices|hlas|rec|hlasovy rezim)$/, 'audio.transcriptions.create realtime.speech live.audio',voice,'api-workflows'],
    [/^(?:translation|translate (?:speech|audio)|realtime translation|preklad (?:hlasu|audia|reci))$/, 'realtime.translate','Live speech translation is distinct from file transcription. Check the target language and format.','api-workflows'],
    [/^(?:pripoj(?:it)?|priloz(?:it)?|prikladani) (?:muj )?soubor$|^(?:attach|include) (?:a |an |the )?(?:local |uploaded )?file(?: to (?:a )?request)?$/, 'responses.create files.create','Use input_file in the actual request. Checking a path or uploading a file alone does not attach it. Confirm the file and destination before sending.','delegation'],
    [/^(?:precti|precist|stahni|nacti) (?:obsah )?souboru?$|^(?:read|download) (?:the |a )?file(?: contents?)?$/, 'files.content','Read original bytes by file ID. Inspect metadata separately.','api-workflows'],
    [/^(?:vyhledani souboru|najit soubor|vyhledej soubor|find file|search files)$/, 'files.list','Inspect file metadata and every required page. Search indexed contents via vectorstores.search.','api-workflows'],
    [/^(?:upload (?:a )?file|nahrat soubor)$/, 'files.create uploads.transfer','Choose ordinary file upload or the multipart transfer where needed. Neither submits a model request.','api-workflows'],
    [/^(?:beh|spusteni|ulohy?|spustit ulohu) na pozadi$|^background (?:job|response|task|processing)$/, 'responses.delegate jobs','Background delegation requires compatible storage. A saved checkpoint alone does not establish remote success.','delegation'],
    [/^(?:obnova (?:ulohy|vysledku)|obnoveni ulohy|job recovery|recover job)$/, 'jobs remote.recover','Find the checkpoint and use the exact remote identity. Do not redispatch an uncertain job.','continuity'],
    [/^(?:stop|cancel|abort) (?:a |the )?(?:task|job)$|^(?:zrusit|zrus|zastav|zastavit) ulohu$/, 'jobs',stop,'continuity'],
    [/^(?:get status|posledni ulohy|posledni uloha|recent jobs)$/, 'jobs update.status','Local job checkpoints and the installed version are separate checks.','workbench'],
    [/^(?:search results|hledej vysledky)$/, 'result.list','Search local result metadata. An MCP result directory must be configured.','workbench'],
    [/^(?:davky|davek|batches)$/, 'batches.list batch.plan','Inspect remote batches or plan retries from matched local input and output.','deferred-work'],
    [/^(?:cekani na davku|wait for (?:a )?batch)$/, 'batches.wait',null,'deferred-work'],
    [/^(?:model shutdown|konec podpory|deprecated models)$/, 'recipes.review recipes.watch',null,'continuity'],
    [/^(?:model list|seznam modelu)$/, 'models.list',null,'agents-api'],
    [/^(?:vypis relaci|list sessions)$/, 'sessions.list',null,'agents-api'],
    [/^(?:daybreak|program access|daybreak api)$/, 'daybreak.access defense-factory.status','A project grant, the Defense Factory workspace and Codex Security are independent.','funding'],
    [/^(?:daybreak )?defense factory$/, 'defense-factory.status',null,'funding'],
    [/^codex security$/, 'discover','Codex Security is a separate optional integration. Do not infer access to Daybreak or a credit balance.','funding'],
    [/^(?:rate limits?|rychlostni limity|limity projektu)$/, 'admin.projects.rates.list work.plan','An Admin read needs its own credential. A published limit need not reflect remaining capacity.','extended-workflows'],
    [/^(?:wif|workload identity(?: federation)?)$/, 'workload.review',null,'continuity'],
    [/^(?:login|api key|auth status|doctor|platnost klice|overeni uctu|kontrola pripravenosti|openai cli)$/, 'cli.probe cli.preview models.list',creds,'operations'],
    [/^(?:omezeni pristupu|prehled opravneni|model permissions|project access)$/, 'admin.projects.modelpermissions.retrieve admin.projects.hostedtoolpermissions.retrieve',creds,'extended-workflows'],
    [/^(?:images?|画像|图像|obrazky|obrazek|vytvoreni obrazku|generuj obraz|нарисовать)$/, 'images.generate images.edit','Distinguish generating an image from editing an existing one.','api-workflows'],
    [/^(?:analyze image|image analysis|analyza obrazku)$/, 'responses.create','Use supported input_image content on a vision-capable model.','api-workflows'],
    [/^(?:video_read|video read|analyze video)$/, 'responses.create','Check model and tool support for video_read. A local recording is not a live media session.','api-workflows'],
    [/^(?:web search|search web|prohledavani webu|web_search|tool_search|tool search|remote shell|deep research)$/, 'responses.create work.plan','Inspect the requested tool, model and consent first. A route to Responses is not proof of tool access.','api-workflows'],
    [/^(?:mcp|mcp server|mcp tools|model context protocol|secure mcp tunnel)$/, 'discover mcp.review','Check initialize and tools/list on this connection. The local stdio server, Docs MCP and remote servers have separate capabilities and trust.','workbench'],
    [/^(?:search actions|narzedzia|api reference|openai docs|actions)$/, 'discover','Use the exact action name, interface and current operation help.','workbench'],
    [/^chat completions$/, 'discover','No direct Chat Completions route. Use Responses for supported new requests or check the optional OpenAI CLI.','api-workflows'],
    [/^(?:submit request|odeslat pozadavek)$/, 'responses.create responses.delegate',null,'delegation'],
    [/^(?:webhook list|list (?:all )?webhooks|seznam webhooku|webhook endpoints)$/, 'webhooks.list admin.organization.webhooks.list','Choose project or organization and the matching credential. Delivery review is local.','continuity'],
    [/^webhook$/, 'webhook.review webhooks.list','Distinguish local signed delivery review from endpoint configuration.','continuity'],
    [/^(?:provenance|provenance check)$/, 'provenance.create result.review',null,'extended-workflows'],
    [/^(?:health alerts?|health rules?)$/, 'admin.projects.health.rules.list admin.health.rules.list','Retrieve alerts using the matching rule and alert identifier.','extended-workflows'],
    [/^(?:agent outcome|outcome evaluation)$/, 'sessions.outcomeevaluations.list session.audit',null,'agents-api'],
    [/^(?:hangup|hang up|ukoncit hovor)$/, 'calls.review live.sessions.hangup realtime.calls.hangup','Check call ownership. SIP call control and closing a WebSocket are different.','api-workflows'],
    [/^vector store$/, 'vectorstores.list index.review',null,'extended-workflows'],
    [/^persistent reasoning$/, 'lanes.plan','Check retention and context before selecting a supported reasoning mode.','extended-workflows'],
    [/^(?:cache|prompt caching)$/, 'cache.compare estimate',null,'extended-workflows'],
    [/^agent memory$/, 'memorystores.list stores.review',null,'agents-api'],
    [/^validation$/, 'cli.preview audit.validate','Choose request schema validation or local audit record validation.','workbench'],
    [/^safety$/, 'moderations.create result.review safety.cases.retrieve','Moderation, a verified outcome and authorized case retrieval are separate operations.','extended-workflows'],
];
export function topicFor(phrase){
    const row=topics.find(([pattern])=>pattern.test(phrase));
    return row?{choices:row[1].split(' '),guidance:row[2],reference:guide+row[3]+'.md'}:null;
}
export function guideFor(name){
    const key=/^interfaces\./.test(name)?'releases':
        /^(?:cache|retention|lanes|work)\.|^automations\.preview$|^responses\.(?:continue|lanes)$/.test(name)?'planning':
        /^(?:controls|workload|index|models|admin|safety|skills|stores|historystores|memorystores|sessions\.artifacts|prewarm|vectorstores|provenance)\.|^(?:result\.review|session\.audit)$/.test(name)?'resources':
        /^(?:live|realtime|webrtc)\.|^calls\.review$/.test(name)?'media-sessions':
        /^(?:cli|inventory|mcp|provider|codex|chatkit)\./.test(name)?'operations':
        /^(?:responses\.delegate)/.test(name)?'delegation':
        /^(?:batches|batch\.plan|estimate)/.test(name)?'deferred-work':
        /^(?:uploads|containers|chat)\./.test(name)?'extended-workflows':
        /^(?:audio|responses|images|files|calls|embeddings)/.test(name)?'api-workflows':
        /^(?:sessions|skills|stores|agents|memory|history|environments|vaults|automations|workspace)/.test(name)?'agents-api':
        /^(?:webhook|wif|workload|recipes|mcp|admin\.organization\.webhooks|remote|review)/.test(name)?'continuity':
        /^(?:funding|daybreak|defense-factory)/.test(name)?'funding':
        /^update\./.test(name)?'updates':'workbench';
    return guide+key+'.md';
}

const highContext={
    'sessions.artifacts.recover':'Match a session artifact to its listed entry and detail before saving and checking the bytes.',
    'responses.multiagent.inputtokens':'Count a proposed multi-agent input without generating an answer.',
    'realtime.translate':'Translate local mono PCM through a bounded Realtime session.',
    'realtime.secrets.create':'Deliver a short-lived Realtime client secret to a private application callback.',
    'realtime.translations.secrets.create':'Deliver a translation client secret to a private application callback.',
    'realtime.legacy.sessions.create':'Request a client secret through the opt-in legacy session route.',
    'realtime.legacy.transcriptions.create':'Request a client secret through the opt-in legacy transcription route.',
    'live.sessions.downloadrecording':'Retrieve the available recording for a particular Live session.',
    'live.sessions.fork':'Fork a Live session using the selected parent and settings.',
    'live.sessions.accept':'Accept an identified incoming Live SIP call.',
    'live.sessions.hangup':'End an owned Live SIP call.',
    'live.sessions.reject':'Reject an incoming Live SIP call.',
    'live.sessions.refer':'Transfer an owned Live SIP call to a specified destination.',
    'realtime.calls.create':'Negotiate a Realtime WebRTC call using an SDP offer.',
    'vectorstores.batches.files':'List the files in one vector store ingestion batch.',
    'workspace.trigger':'Start a Workspace Agent run using its own access token.',
    'provenance.create':'Request a provenance assessment for the supplied media.',
    'admin.projects.retrieve':'Check one project and its recorded access settings.',
    'admin.audit.list':'Read authorized audit events for the organization.'
};

export function describeAction(id,meta){
    if(highContext[id])return highContext[id];
    if(meta.input)return meta.input;
    const words=id.split('.'),last=words.pop();
    const verb={list:'List',retrieve:'Inspect',create:'Create',delete:'Delete',update:'Update',
        complete:'Complete',content:'Read the content of',status:'Read the status of',search:'Search',trigger:'Start',
        cancel:'Cancel',pause:'Pause',resume:'Resume',reject:'Reject',edit:'Edit',wait:'Monitor',stream:'Follow',
        compact:'Compact',accept:'Accept',refer:'Transfer',hangup:'End',fork:'Fork',steer:'Steer',downloadrecording:'Download the recording of'};
    if(words[1]==='usage')return 'Read organization usage for '+last.replaceAll('_',' ')+'.';
    const name=words.reverse().map(x=>({admin:'organization management',memorystores:'memory stores',
        historystores:'history stores',vectorstores:'vector stores',subagents:'subagents',prewarm:'prewarmed environments',
        outcomeevaluations:'outcome evaluations',keyexpiry:'key lifetime policy',spendalerts:'spend alerts',hostedtoolpermissions:'hosted tool permissions',
        modelpermissions:'model permissions',multiagent:'multi-agent',inputitems:'input items'}[x]??x)).join(' in ');
    return verb[last]?verb[last]+' '+name+'.':'Inspect the '+id+' operation and its required inputs.';
}
