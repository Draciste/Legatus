# Action index

Generated from the Legatus discovery catalog by `node scripts/render-index.mjs --write`. Use the index from the version you run. The [workbench](workbench.md) explains how to pass inputs.

Each example below looks up one operation offline. Expect `matches[0].action` to equal the ID, with `dispatch` and `authorized` both false. For required fields, limits and a possible example, read the full match. The examples inspect definitions even for destructive operations.

API means `scripts/openai-agents.ps1` or the Node invocation interface. Workbench means `scripts/openai-workbench.mjs`. Jobs and delegate use the corresponding PowerShell scripts. An MCP tool is available only if the connected server advertises it.

A project key and an admin key have different scopes. Workspace uses its own token. None means no Legatus API credential. Local tools may still depend on their host configuration. Network includes optional reads. Change covers remote state. Work can involve a model, a service or a new turn. Schedule can enable later billable runs. Local files may change even during retrieval. Check [planning](planning.md) before acting.

## Find and plan

`node scripts/openai-workbench.mjs discover work.plan 1`

Start with the exact ID. A local plan describes supported combinations, costs and missing evidence. Rerun against the same snapshot if interrupted. An online check needs current source access.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`benchmark`](workbench.md) | Compare saved finding IDs and references. Use audit.review for claims. | workbench | none | local |
| [`cache.compare`](planning.md) | Compare paired tool trials against an independent answer and matched usage. | workbench | none | local |
| [`chatkit.review`](operations.md) | Check ChatKit thread ownership and job identity across opening and resumption. | workbench | none | local |
| [`cli.preview`](operations.md) | Inspect a redacted Responses preview or local schema check in the installed OpenAI CLI. | workbench | none | local |
| [`cli.probe`](operations.md) | Check the local OpenAI CLI and optional Codex help without starting work. | workbench | none | local |
| [`cli.tokens`](operations.md) | Check a local text count with the official OpenAI CLI. | workbench | none | local |
| [`codex.review`](operations.md) | Read Codex exec JSONL by turn and item, including failures and file readbacks. | workbench | none | local |
| [`discover`](workbench.md) | query, optional limit and optional --read-only | workbench or MCP `find_action` | none | local |
| [`estimate`](deferred-work.md) | Estimate token cost, context headroom and current capacity. | workbench | none | local |
| [`interfaces.check`](releases.md) | Compare the public provider snapshot with the reviewed release. | workbench | none | network |
| [`interfaces.compare`](releases.md) | Compare two local OpenAPI files against the pinned reference and route index. | workbench | none | local |
| [`inventory.review`](operations.md) | Check required projects and families in an existing OpenAI CLI inventory export. | workbench | none | local |
| [`lanes.plan`](planning.md) | Check parallel Responses waves, dependencies and output budgets without dispatch. | workbench | none | local |
| [`mcp.review`](operations.md) | Check remote MCP tool identity, consent, data, tunnel and actual recorded output. | workbench | none | local |
| [`provider.review`](operations.md) | Compare the selected service, account, model, route and payer with dated evidence. | workbench | none | local |
| [`retention.plan`](planning.md) | Inspect actual storage intent, temporary state and project retention before dispatch. | workbench | none | local |
| [`tokens.local`](workbench.md) | Count exact UTF-8 bytes as ordinary text with offline tiktoken, using the required gpt-tokenizer backup if needed. | workbench | none | local |
| [`work.plan`](planning.md) | Preview an API request, permissions, deadline, retention and recovery offline. Add a token forecast to assess cost and limits. | workbench or MCP `plan_work` | none | local |

## Funding and permissions

`node scripts/openai-workbench.mjs discover funding 1`

Keep the organization, project and observation time with each decision. Reread stale amounts. Missing coverage leaves the paid remainder unknown.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`controls.compare`](resources.md) | Compare declared organization or project settings with current API reads without making changes. | workbench | none | local |
| [`costs.collect`](workbench.md) | Read all available Agents API cost pages for one organization, project and period. | workbench | admin | network |
| [`costs.review`](workbench.md) | Reconcile complete signed Agents API costs by project and family. | workbench | none | local |
| [`daybreak.access`](funding.md) | Check dated organization, project and model eligibility evidence locally. | workbench | none | local |
| [`defense-factory.status`](funding.md) | connected workspace and scan identity. see references/funding.md#daybreak-defense-factory | Defense Factory | plugin | network |
| [`funding`](funding.md) | Review balances, allowances and availability in supplied provider observations. | workbench or MCP `review_funding` | none | local |
| [`funding.scan`](funding.md) | Refresh balance reader discovery, no account requests. | workbench | none | network |
| [`workload.review`](resources.md) | Compare identity provider, project, account and observed OIDC claim metadata locally. | workbench | none | local |

## Models and platform controls

`node scripts/openai-workbench.mjs discover models.list 1`

Inspect page order, continuation and access scope. Continue with the same project and cursor. An admin read can fail while a project call succeeds.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`admin.audit.list`](resources.md) | Read authorized audit events for the organization. | API | admin | network |
| [`admin.health.alerts.retrieve`](resources.md) | Read a recorded organization Health alert notification. | API | admin | network |
| [`admin.health.rules.list`](resources.md) | List organization Health alert rules. | API | admin | network |
| [`admin.identity.providers.list`](resources.md) | List providers in identity in organization management. | API | admin | network |
| [`admin.identity.providers.retrieve`](resources.md) | Inspect providers in identity in organization management. | API | admin | network |
| [`admin.identity.rules.list`](resources.md) | List rules in identity in organization management. | API | admin | network |
| [`admin.identity.rules.retrieve`](resources.md) | Inspect rules in identity in organization management. | API | admin | network |
| [`admin.organization.keyexpiry.retrieve`](resources.md) | Inspect key lifetime policy in organization in organization management. | API | admin | network |
| [`admin.organization.keys.retrieve`](resources.md) | Inspect keys in organization in organization management. | API | admin | network |
| [`admin.organization.retention.retrieve`](resources.md) | Inspect retention in organization in organization management. | API | admin | network |
| [`admin.organization.spendalerts.list`](resources.md) | List spend alerts in organization in organization management. | API | admin | network |
| [`admin.organization.spendalerts.retrieve`](resources.md) | Inspect spend alerts in organization in organization management. | API | admin | network |
| [`admin.organization.tier.retrieve`](resources.md) | Inspect tier in organization in organization management. | API | admin | network |
| [`admin.organization.webhooks.events.list`](resources.md) | List events in webhooks in organization in organization management. | API | admin | network |
| [`admin.organization.webhooks.list`](resources.md) | List webhooks in organization in organization management. | API | admin | network |
| [`admin.organization.webhooks.retrieve`](resources.md) | Inspect webhooks in organization in organization management. | API | admin | network |
| [`admin.projects.health.alerts.retrieve`](resources.md) | Read a recorded project Health alert notification. | API | admin | network |
| [`admin.projects.health.rules.list`](resources.md) | List project Health alert rules. | API | admin | network |
| [`admin.projects.hostedtoolpermissions.retrieve`](resources.md) | Inspect hosted tool permissions for a project. | API | admin | network |
| [`admin.projects.keyexpiry.retrieve`](resources.md) | Read project API key expiration policy. | API | admin | network |
| [`admin.projects.modelpermissions.retrieve`](resources.md) | Read the project model allow or deny list. | API | admin | network |
| [`admin.projects.rates.list`](resources.md) | List project rate limits by model. Follow the verified cursor. | API | admin | network |
| [`admin.projects.retention.retrieve`](resources.md) | Read project data retention settings. | API | admin | network |
| [`admin.projects.retrieve`](resources.md) | Check one project and its recorded access settings. | API | admin | network |
| [`admin.projects.spend.retrieve`](resources.md) | Read one project monthly hard spend limit in cents. | API | admin | network |
| [`admin.projects.spendalerts.list`](resources.md) | List spend alerts in projects in organization management. | API | admin | network |
| [`admin.projects.spendalerts.retrieve`](resources.md) | Inspect spend alerts in projects in organization management. | API | admin | network |
| [`admin.projects.tier.retrieve`](resources.md) | Read the default project service tier. | API | admin | network |
| [`admin.projects.watermark.retrieve`](resources.md) | Read the project watermark setting and its source. | API | admin | network |
| [`admin.spend.retrieve`](resources.md) | Read the organization monthly hard spend limit in cents. This is not a balance. | API | admin | network |
| [`admin.usage.audio_speeches`](resources.md) | Read metered audio speeches usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.audio_transcriptions`](resources.md) | Read metered audio transcriptions usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.code_interpreter_sessions`](resources.md) | Read metered code interpreter sessions usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.completions`](resources.md) | Read metered completion usage grouped by project, model or API source. | API | admin | network |
| [`admin.usage.costs`](resources.md) | Read recorded costs with a separate Admin API key. | API | admin | network |
| [`admin.usage.decisions`](resources.md) | Read metered decisions usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.embeddings`](resources.md) | Read metered embeddings usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.file_search_calls`](resources.md) | Read metered file search calls usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.images`](resources.md) | Read metered images usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.moderations`](resources.md) | Read metered moderations usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.vector_stores`](resources.md) | Read metered vector stores usage with a separate Admin API key. | API | admin | network |
| [`admin.usage.web_search_calls`](resources.md) | Read metered web search calls usage with a separate Admin API key. | API | admin | network |
| [`admin.watermark.retrieve`](resources.md) | Read the organization text watermark settings. | API | admin | network |
| [`models.list`](resources.md) | List models visible to the selected project key. | API | project | network |
| [`models.retrieve`](resources.md) | Inspect models. | API | project | network |
| [`safety.alerts.retrieve`](resources.md) | Inspect alerts in safety. | API | project | network |
| [`safety.cases.retrieve`](resources.md) | Inspect cases in safety. | API | project | network |

## Responses and decisions

`node scripts/openai-workbench.mjs discover responses.retrieve 1`

Keep the response ID, output items and ordered tool calls. Recover accepted work by ID before considering another submission. A model answer still needs an independent check.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`decisions.create`](workbench.md) | Submit named predicate, choice or score questions. | API | project | network + work |
| [`responses.cancel`](api-workflows.md) | Request cancellation of a background Response. | API | project | network + change |
| [`responses.compact`](api-workflows.md) | Compact responses. | API | project | network + change + work |
| [`responses.continue`](planning.md) | Local compaction plan with mode, model, completeHistory, history, optional output, tools, next | workbench | none | local |
| [`responses.create`](api-workflows.md) | Submit a fresh Responses task. Foreground and eligible Background use the same action. | API | project | network + change + work |
| [`responses.delegate`](delegation.md) | Coordinate heavy background submissions, check startup and recover results from a shared local pool. | delegate | project | network + change + work |
| [`responses.delete`](api-workflows.md) | Delete responses. | API | project | network + change |
| [`responses.inputitems.list`](api-workflows.md) | List input items in responses. | API | project | network |
| [`responses.inputtokens`](api-workflows.md) | Count input tokens with API framing from a count request or a prepared Responses create request. | API | project | network |
| [`responses.lanes`](planning.md) | Run explicit response waves and forks on one WebSocket. See lanes.plan first. | API | project | network + change + work |
| [`responses.multiagent.cancel`](api-workflows.md) | Cancel multi-agent in responses. | API | project | network + change |
| [`responses.multiagent.compact`](api-workflows.md) | Compact multi-agent in responses. | API | project | network + change + work |
| [`responses.multiagent.create`](api-workflows.md) | Start a remote Responses run with eligible subagents. | API | project | network + change + work |
| [`responses.multiagent.delete`](api-workflows.md) | Delete multi-agent in responses. | API | project | network + change |
| [`responses.multiagent.inputitems.list`](api-workflows.md) | List input items in multi-agent in responses. | API | project | network |
| [`responses.multiagent.inputtokens`](api-workflows.md) | Count a proposed multi-agent input without generating an answer. | API | project | network |
| [`responses.multiagent.retrieve`](api-workflows.md) | Read the stored result of a Multi-agent Responses run. | API | project | network |
| [`responses.pilot`](api-workflows.md) | Opt in to a metered synthetic HTTP/SSE and Responses WebSocket pilot. | API | project | network + change + work |
| [`responses.retrieve`](api-workflows.md) | Retrieve a known stored response. | API | project | network |
| [`responses.steer`](api-workflows.md) | Change the direction of an active Responses WebSocket and track the continuation. | API | project | network + change + work |

## Batch and scheduled work

`node scripts/openai-workbench.mjs discover automations.preview 1`

Save the schedule or Batch ID. Match each invocation or custom ID and any error file separately. Pausing a schedule does not cancel accepted work.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`automations.create`](agents-api.md) | Create automations. | API | project | network + change + schedule |
| [`automations.delete`](agents-api.md) | Delete automations. | API | project | network + change + plan state |
| [`automations.invocations.create`](agents-api.md) | Create invocations in automations. | API | project | network + change + work |
| [`automations.invocations.list`](agents-api.md) | List invocations in automations. | API | project | network |
| [`automations.invocations.retrieve`](agents-api.md) | Inspect invocations in automations. | API | project | network |
| [`automations.list`](agents-api.md) | List automations. | API | project | network |
| [`automations.pause`](agents-api.md) | Pause automations. | API | project | network + change + plan state |
| [`automations.preview`](planning.md) | Preview a schedule change, access, possible charges, wall times and delayed deliveries. | workbench | none | local |
| [`automations.resume`](agents-api.md) | Resume automations. | API | project | network + change + schedule |
| [`automations.retrieve`](agents-api.md) | Inspect automations. | API | project | network |
| [`automations.update`](agents-api.md) | Update automations. | API | project | network + change + schedule |
| [`batch.check`](workbench.md) | Check exact text from a saved Responses Batch against an independent plan. | workbench | none | local |
| [`batch.plan`](deferred-work.md) | Match downloaded Batch results to the original input and prepare confirmed expired rows. | workbench | none | local |
| [`batches.cancel`](deferred-work.md) | Request cancellation of an existing Batch. | API | project | network + change |
| [`batches.create`](deferred-work.md) | Create batches. | API | project | network + change + work |
| [`batches.list`](deferred-work.md) | List batches. | API | project | network |
| [`batches.retrieve`](deferred-work.md) | Check the current state of a known batch. | API | project | network |
| [`batches.wait`](deferred-work.md) | Wait and collect results from an existing batch. | API | project | network |

## Agents and sessions

`node scripts/openai-workbench.mjs discover sessions.turns.retrieve 1`

Use the same agent, project and turn or Workspace run. Collect events and join output to the producing step. A recovered session can still have an unfinished turn.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`agents.create`](agents-api.md) | Create agents. | API | project | network + change |
| [`agents.delete`](agents-api.md) | Delete agents. | API | project | network + change |
| [`agents.list`](agents-api.md) | List agents. | API | project | network |
| [`agents.retrieve`](agents-api.md) | Inspect agents. | API | project | network |
| [`agents.update`](agents-api.md) | Update agents. | API | project | network + change |
| [`session.audit`](resources.md) | Count distinct recorded turns, span types and observed agent usage without publishing trace content. | workbench | none | local |
| [`sessions.artifacts.content`](resources.md) | Read the content of artifacts in sessions. | API | project | network |
| [`sessions.artifacts.delete`](resources.md) | Delete artifacts in sessions. | API | project | network + change |
| [`sessions.artifacts.list`](resources.md) | List artifacts in sessions. | API | project | network |
| [`sessions.artifacts.recover`](resources.md) | Match a session artifact to its listed entry and detail before saving and checking the bytes. | API | project | network |
| [`sessions.artifacts.retrieve`](resources.md) | Inspect artifacts in sessions. | API | project | network |
| [`sessions.create`](agents-api.md) | Start a managed Agents session, optionally streaming events. | API | project | network + change + work |
| [`sessions.delete`](agents-api.md) | Delete sessions. | API | project | network + change |
| [`sessions.events.create`](agents-api.md) | Create events in sessions. | API | project | network + change + work |
| [`sessions.events.stream`](agents-api.md) | Watch an existing managed Agents session and optionally save events. | API | project | network |
| [`sessions.items.list`](agents-api.md) | List items in sessions. | API | project | network |
| [`sessions.list`](agents-api.md) | List sessions. | API | project | network |
| [`sessions.outcomeevaluations.list`](agents-api.md) | List evaluations for an outcome with its session_id. | API | project | network |
| [`sessions.outcomeevaluations.retrieve`](agents-api.md) | Read one evaluation with session_id and outcome_id. | API | project | network |
| [`sessions.retrieve`](agents-api.md) | Check the recorded managed Agents session. | API | project | network |
| [`sessions.subagents.items.list`](agents-api.md) | List items in subagents in sessions. | API | project | network |
| [`sessions.subagents.list`](agents-api.md) | List subagents in sessions. | API | project | network |
| [`sessions.subagents.retrieve`](agents-api.md) | Inspect subagents in sessions. | API | project | network |
| [`sessions.subagents.turns.items.list`](agents-api.md) | List items in turns in subagents in sessions. | API | project | network |
| [`sessions.subagents.turns.list`](agents-api.md) | List turns in subagents in sessions. | API | project | network |
| [`sessions.subagents.turns.retrieve`](agents-api.md) | Inspect turns in subagents in sessions. | API | project | network |
| [`sessions.traces.list`](agents-api.md) | List traces in sessions. | API | project | network |
| [`sessions.turns.items.list`](agents-api.md) | List items in turns in sessions. | API | project | network |
| [`sessions.turns.list`](agents-api.md) | List turns in sessions. | API | project | network |
| [`sessions.turns.retrieve`](agents-api.md) | Inspect turns in sessions. | API | project | network |
| [`sessions.update`](agents-api.md) | Update an existing Agents session, including an explicitly requested spend limit. | API | project | network + change |
| [`workspace.status`](agents-api.md) | Look up an accepted Workspace Agent run. | API | workspace | network |
| [`workspace.trigger`](agents-api.md) | Start a Workspace Agent run using its own access token. | API | workspace | network + change + work |

## Stores and credentials

`node scripts/openai-workbench.mjs discover skills.review 1`

Inspect version, expiry and resource ownership. Refresh metadata after a lost reply. Do not retry a secret write merely because its value cannot be read back.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`environments.create`](agents-api.md) | Create environments. | API | project | network + change + work |
| [`environments.files.create`](agents-api.md) | Use inline base64 data or a Files API file_id with a destination inside /workspace. | API | project | network + change + work |
| [`environments.files.list`](agents-api.md) | List files in environments. | API | project | network |
| [`environments.list`](agents-api.md) | List environments. | API | project | network |
| [`environments.retrieve`](agents-api.md) | Inspect environments. | API | project | network |
| [`environments.templates.create`](agents-api.md) | Create templates in environments. | API | project | network + change |
| [`environments.templates.delete`](agents-api.md) | Delete templates in environments. | API | project | network + change |
| [`environments.templates.list`](agents-api.md) | List templates in environments. | API | project | network |
| [`environments.templates.retrieve`](agents-api.md) | Inspect templates in environments. | API | project | network |
| [`environments.templates.update`](agents-api.md) | Update templates in environments. | API | project | network + change |
| [`historystores.list`](resources.md) | List history stores. | API | project | network |
| [`historystores.retrieve`](resources.md) | Inspect history stores. | API | project | network |
| [`historystores.sessions.list`](resources.md) | List sessions in history stores. | API | project | network |
| [`memorystores.list`](resources.md) | List memory stores. | API | project | network |
| [`memorystores.notes.list`](resources.md) | List notes in memory stores. | API | project | network |
| [`memorystores.notes.retrieve`](resources.md) | Inspect notes in memory stores. | API | project | network |
| [`memorystores.retrieve`](resources.md) | Inspect memory stores. | API | project | network |
| [`prewarm.plan`](resources.md) | Estimate an unattached sandbox deadline, first request identity and observed attachment. | workbench | none | local |
| [`skills.content.retrieve`](resources.md) | Inspect content in skills. | API | project | network |
| [`skills.create`](resources.md) | Create skills. | API | project | network + change + work |
| [`skills.delete`](resources.md) | Delete skills. | API | project | network + change |
| [`skills.list`](resources.md) | List skills. | API | project | network |
| [`skills.retrieve`](resources.md) | Inspect skills. | API | project | network |
| [`skills.review`](resources.md) | Compare default and pinned skill versions and independent ZIP checksums. | workbench | none | local |
| [`skills.update`](resources.md) | Update skills. | API | project | network + change |
| [`skills.versions.content.retrieve`](resources.md) | Download one skill ZIP by numeric version and optionally compare its digest. | API | project | network |
| [`skills.versions.create`](resources.md) | Create versions in skills. | API | project | network + change + work |
| [`skills.versions.delete`](resources.md) | Delete versions in skills. | API | project | network + change |
| [`skills.versions.list`](resources.md) | List versions in skills. | API | project | network |
| [`skills.versions.retrieve`](resources.md) | Inspect versions in skills. | API | project | network |
| [`stores.review`](resources.md) | Match memory lines or history hits to source notes, sessions and actual tool results. | workbench | none | local |
| [`vaults.create`](agents-api.md) | Create vaults. | API | project | network + change |
| [`vaults.credentials.create`](agents-api.md) | Create credentials in vaults. | API | project | network + change |
| [`vaults.credentials.delete`](agents-api.md) | Delete credentials in vaults. | API | project | network + change |
| [`vaults.credentials.list`](agents-api.md) | List credentials in vaults. | API | project | network |
| [`vaults.credentials.retrieve`](agents-api.md) | Inspect credentials in vaults. | API | project | network |
| [`vaults.credentials.update`](agents-api.md) | Update credentials in vaults. | API | project | network + change |
| [`vaults.delete`](agents-api.md) | Delete vaults. | API | project | network + change |
| [`vaults.list`](agents-api.md) | List vaults. | API | project | network |
| [`vaults.retrieve`](agents-api.md) | Inspect vaults. | API | project | network |
| [`vaults.update`](agents-api.md) | Update vaults. | API | project | network + change |

## Files and retrieval

`node scripts/openai-workbench.mjs discover files.retrieve 1`

Bind content to the selected file and parent. Match the size and digest after download. Resume uploads only from confirmed part IDs. Poll indexing separately.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`containers.create`](extended-workflows.md) | Create containers. | API | project | network + change + work |
| [`containers.delete`](extended-workflows.md) | Delete containers. | API | project | network + change |
| [`containers.files.content.retrieve`](extended-workflows.md) | Inspect content in files in containers. | API | project | network |
| [`containers.files.create`](extended-workflows.md) | Create files in containers. | API | project | network + change + work |
| [`containers.files.delete`](extended-workflows.md) | Delete files in containers. | API | project | network + change |
| [`containers.files.list`](extended-workflows.md) | List files in containers. | API | project | network |
| [`containers.files.retrieve`](extended-workflows.md) | Inspect files in containers. | API | project | network |
| [`containers.list`](extended-workflows.md) | List containers. | API | project | network |
| [`containers.retrieve`](extended-workflows.md) | Inspect containers. | API | project | network |
| [`conversations.create`](workbench.md) | Create conversations. | API | project | network + change |
| [`conversations.delete`](workbench.md) | Delete conversations. | API | project | network + change |
| [`conversations.items.create`](workbench.md) | Create items in conversations. | API | project | network + change |
| [`conversations.items.delete`](workbench.md) | Delete items in conversations. | API | project | network + change |
| [`conversations.items.list`](workbench.md) | List items in conversations. | API | project | network |
| [`conversations.items.retrieve`](workbench.md) | Inspect items in conversations. | API | project | network |
| [`conversations.retrieve`](workbench.md) | Inspect conversations. | API | project | network |
| [`conversations.update`](workbench.md) | Update conversations. | API | project | network + change |
| [`embeddings.create`](api-workflows.md) | Create embeddings. | API | project | network + work |
| [`files.content`](api-workflows.md) | Download original bytes using a confirmed File ID. | API | project | network |
| [`files.create`](api-workflows.md) | Create files. | API | project | network + change + work |
| [`files.delete`](api-workflows.md) | Delete files. | API | project | network + change |
| [`files.list`](api-workflows.md) | List files. | API | project | network |
| [`files.retrieve`](api-workflows.md) | Inspect files. | API | project | network |
| [`index.review`](resources.md) | Compare vector batch files, indexed text, query hit and cited answer with a negative control. | workbench | none | local |
| [`uploads.cancel`](extended-workflows.md) | Cancel uploads. | API | project | network + change |
| [`uploads.complete`](extended-workflows.md) | Complete uploads. | API | project | network + change + work |
| [`uploads.create`](extended-workflows.md) | Create uploads. | API | project | network + change |
| [`uploads.parts.create`](extended-workflows.md) | Create parts in uploads. | API | project | network + change + work |
| [`uploads.transfer`](extended-workflows.md) | Upload a large file in ordered parts. Leave optional MD5 disabled pending a successful service retest. | API | project | network + change + work |
| [`vectorstores.batches.cancel`](resources.md) | Cancel batches in vector stores. | API | project | network + change |
| [`vectorstores.batches.create`](resources.md) | Create batches in vector stores. | API | project | network + change + work |
| [`vectorstores.batches.files`](resources.md) | List files in one vector store indexing batch and inspect failures. | API | project | network |
| [`vectorstores.batches.retrieve`](resources.md) | Check indexing status and counts before relying on an empty search. | API | project | network |
| [`vectorstores.create`](resources.md) | Create vector stores. | API | project | network + change + work |
| [`vectorstores.delete`](resources.md) | Delete vector stores. | API | project | network + change |
| [`vectorstores.files.content`](resources.md) | Read the content of files in vector stores. | API | project | network |
| [`vectorstores.files.create`](resources.md) | Create files in vector stores. | API | project | network + change + work |
| [`vectorstores.files.delete`](resources.md) | Delete files in vector stores. | API | project | network + change |
| [`vectorstores.files.list`](resources.md) | List files in vector stores. | API | project | network |
| [`vectorstores.files.retrieve`](resources.md) | Inspect files in vector stores. | API | project | network |
| [`vectorstores.files.update`](resources.md) | Update files in vector stores. | API | project | network + change |
| [`vectorstores.list`](resources.md) | List vector stores. | API | project | network |
| [`vectorstores.retrieve`](resources.md) | Inspect vector stores. | API | project | network |
| [`vectorstores.search`](resources.md) | Search an existing vector store. | API | project | network |
| [`vectorstores.update`](resources.md) | Update vector stores. | API | project | network + change |

## Media and classifiers

`node scripts/openai-workbench.mjs discover audio.verify 1`

Keep the selected formats, session identity and verified byte counts. Check decoded media and actual call state before retrying. A new connection can incur a new charge.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`audio.captions`](api-workflows.md) | Render local SRT or WebVTT from a saved timed transcript. | workbench | none | local |
| [`audio.decoder`](api-workflows.md) | Test ffmpeg.wasm and Mediabunny with known WAV and PCM bytes and check local FFmpeg plus an explicitly selected ffprobe. | workbench | none | local |
| [`audio.estimate`](api-workflows.md) | Separate audio context tokens, pricing units and decoded size limits for Responses. | workbench | none | local |
| [`audio.speech.create`](api-workflows.md) | Legacy Speech API. Listed TTS models retire January 6, 2027. | API | project | network + work |
| [`audio.transcriptions.create`](api-workflows.md) | Transcribe a local recording. | API | project | network + work |
| [`audio.verify`](api-workflows.md) | Inspect audio, decode with native FFmpeg, ffmpeg.wasm or Mediabunny PCM, compare parsers or check translation evidence. | workbench | none | local |
| [`calls.review`](media-sessions.md) | Check acknowledgement and end of an owned call against sideband events. | workbench | none | local |
| [`images.edit`](api-workflows.md) | Edit an image, optionally guided by a local PNG overlay. | API | project | network + change + work |
| [`images.generate`](api-workflows.md) | Generate images, including supported SVG and GIF outputs. | API | project | network + work |
| [`live.audio`](media-sessions.md) | Run a bounded local PCM exchange with GPT-Live. | API | project | network + change + work |
| [`live.create`](media-sessions.md) | Negotiate a Live WebRTC session, with optional standby. | API | project | network + change + work |
| [`live.sessions.accept`](media-sessions.md) | Accept an identified incoming Live SIP call. | API | project | network + change + work |
| [`live.sessions.downloadrecording`](media-sessions.md) | Retrieve the available recording for a particular Live session. | API | project | network |
| [`live.sessions.fork`](media-sessions.md) | Fork a Live session using the selected parent and settings. | API | project | network + change + work |
| [`live.sessions.hangup`](media-sessions.md) | End an owned Live SIP call. | API | project | network + change |
| [`live.sessions.refer`](media-sessions.md) | Transfer an owned Live SIP call to a specified destination. | API | project | network + change |
| [`live.sessions.reject`](media-sessions.md) | Reject an incoming Live SIP call. | API | project | network + change |
| [`live.video`](media-sessions.md) | Stream authorized audio and video tracks through a host WebRTC exchange. | host WebRTC | trusted server exchange | network + change + work |
| [`moderations.create`](workbench.md) | Create moderations. | API | project | network + work |
| [`provenance.create`](resources.md) | Request a provenance assessment for the supplied media. | API | project | network + work |
| [`realtime.calls.accept`](media-sessions.md) | Accept calls in realtime. | API | project | network + change + work |
| [`realtime.calls.create`](media-sessions.md) | Negotiate a Realtime WebRTC call using an SDP offer. | API | project | network + change + work |
| [`realtime.calls.hangup`](media-sessions.md) | End calls in realtime. | API | project | network + change |
| [`realtime.calls.refer`](media-sessions.md) | Transfer calls in realtime. | API | project | network + change |
| [`realtime.calls.reject`](media-sessions.md) | Reject calls in realtime. | API | project | network + change |
| [`realtime.legacy.sessions.create`](media-sessions.md) | Request a client secret through the opt-in legacy session route. | private Node callback | project | network + change |
| [`realtime.legacy.transcriptions.create`](media-sessions.md) | Request a client secret through the opt-in legacy transcription route. | private Node callback | project | network + change |
| [`realtime.secrets.create`](media-sessions.md) | Deliver a short-lived Realtime client secret to a private application callback. | private Node callback | project | network + change |
| [`realtime.speech`](media-sessions.md) | Generate speech from text via Realtime to a new raw PCM file. Check wording. | API | project | network + change + work |
| [`realtime.translate`](media-sessions.md) | Translate local mono PCM through a bounded Realtime session. | API | project | network + change + work |
| [`realtime.translations.secrets.create`](media-sessions.md) | Deliver a translation client secret to a private application callback. | private Node callback | project | network + change |
| [`webrtc.compare`](media-sessions.md) | Compare first audio, dropouts, transport features and a return to standard WebRTC. | workbench | none | local |

## Receipts and reviews

`node scripts/openai-workbench.mjs discover result.list 1`

Keep the original attempt, reference and error. Resume against the same object and checkpoint directory. A receipt proves only the fields it actually contains.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`agent.prepare`](workbench.md) | Prepare a pinned read-only GitHub CI diagnosis or pull request review locally. | workbench | none | local |
| [`agent.review`](workbench.md) | Preview, approve or collect a revision-bound CI diagnosis or pull request review. | workbench | project and read-only vault | network + change + work |
| [`audit.review`](workbench.md) | Check claims and required excerpt groups against a separate audit key. | workbench | none | local |
| [`audit.schema`](workbench.md) | Return the structured audit finding schema. | workbench | none | local |
| [`audit.validate`](workbench.md) | Validate a saved audit report and its findings. | workbench | none | local |
| [`events.review`](workbench.md) | Check nested Codex command and search events alongside Plugin Eval. | workbench | none | local |
| [`jobs`](workbench.md) | Inspect local job checkpoints and suggested follow-up actions. | jobs or MCP `list_jobs` | none | local |
| [`judges.review`](workbench.md) | Compare graders, sample agreements and disagreements and bound error costs. | workbench | none | local |
| [`recipes.review`](continuity.md) | Check model dates, endpoint migrations and inherited service tiers. | workbench | none | local |
| [`recipes.watch`](continuity.md) | Monitor model, endpoint, region and tier notices for active recipes. | workbench | none | local |
| [`remote.recover`](continuity.md) | Read an API ID and save the completed handoff in local project state. | workbench or MCP `recover_remote` | project | network |
| [`result.list`](workbench.md) | optional basename substring and zoned modification time | MCP list_results | none | local |
| [`result.read`](workbench.md) | exact result basename in the configured directory | MCP read_result | none | local |
| [`result.review`](resources.md) | Independently match decision, moderation and provenance results to an expected key. | workbench | none | local |
| [`review.check`](continuity.md) | Re-read CI sources or a pull request, compare a saved snapshot and score labelled changed lines. | workbench | GitHub read access | network |
| [`trials.compare`](workbench.md) | Compare paired trials, event order, recipient observations, families and costs. | workbench | none | local |
| [`webhook.reconcile`](continuity.md) | Verify the signed delivery, record it and read the latest remote status. | workbench | webhook + project | network |
| [`webhook.review`](continuity.md) | Check delivery status or verify a signed event without dispatch. | workbench | none | local |
| [`webhooks.events.list`](continuity.md) | List events in webhooks. | API | project | network |
| [`webhooks.list`](continuity.md) | List webhooks. | API | project | network |
| [`webhooks.retrieve`](continuity.md) | Inspect webhooks. | API | project | network |

## Installation

`node scripts/openai-workbench.mjs discover update.status 1`

Check the selected path and the running versions. Verify in a new process after an interrupted switch. Read the recovery notes before replacing an installation.

| ID and guide | Purpose | Entry point | Credential | Effect |
|---|---|---|---|---|
| [`update.check`](updates.md) | Refresh update information. Use update.status for cached observations. | update check --fresh | none | network |
| [`update.remind`](updates.md) | CLI only. Supply --version, optionally --dependency. See update help before changing local reminders. | update remind | none | local |
| [`update.skip`](updates.md) | CLI only. Supply --version, optionally --dependency. See update help before changing local reminders. | update skip | none | local |
| [`update.snooze`](updates.md) | CLI only. Supply --version, optionally --dependency. See update help before changing local reminders. | update snooze | none | local |
| [`update.status`](updates.md) | cached versions, per-offer notification decisions, installation receipt and reporting process identity. See CLI update help for skip, snooze and remind. | update status or MCP `update_status` | none | local |
| [`update.verify`](updates.md) | fresh offline CLI and MCP verification. optional --to managed directory and --expect X.Y.Z | update verify | none | local |
