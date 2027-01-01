---
name: legatus
description: Use an OpenAI project key for Responses, Decisions, files, managed Agents sessions, deferred jobs, and other API workflows on Linux, macOS or Windows. Includes token counting and optional integrations.
---

# LEGATVS NATVS

For update notices and the connected MCP process's version, use the read-only `update_status` tool. For a silent updater, compare `lastSuccess` and `passiveCheckBlock` using `node scripts/openai-agents.mjs update status` in a checkout or `node launch.mjs update status` in a managed home. A cached `current` alone says nothing about refresh eligibility. After a managed switch, `node launch.mjs update verify --expect X.Y.Z` tests fresh CLI and MCP clients and checks the SDK with offline requests. An earlier or later SDK can qualify against its own lockfile and the required operations. See [maintenance and recovery](references/updates.md) for partial installs, dependencies and update policies.
For a [first upgrade from 0.1.43 or earlier](references/updates.md#portable-media-updates),
use a verified new updater with any custom media directory. An old updater
can qualify the default pack instead.

When receiving a new update notice, briefly tell the user the component and the available version. Check the current offer and owner with `update status` before acting. On a clear decline use `update skip --version X.Y.Z` for just that offer. For a requested delay use `update snooze --version X.Y.Z --hours N` (1–8760), or `update remind --version X.Y.Z` to re-arm it. Add `--dependency NAME` for a component. Use exact values from `notifications`. Silence is not a decision. Only disable all passive checks on explicit request. Use the installation owner's normal update route for an approved install. MCP status is read-only.

> He who delegates and returns to the AI bearing the results.

Legatus submits work through the OpenAI API, tracks it, and brings the results
back to Codex. Invoke it as `$legatus`.
Find the [action and required credential](references/action-index.md).
For a proposed job use [work.plan](references/planning.md) before dispatch.
Pass `action`, `request` and `scope` with organization and project IDs.
You can omit `forecast` for an initial review. For a Responses estimate
supply both `forecast.inputTokens` and `forecast.outputTokens`, including
reasoning in the output. Missing counts leave cost and fit unverified.
Review the expected tool set and retained context again on continuation.
For a result check the [actual resource](references/resources.md), including
matching parent and project, or [media received](references/media-sessions.md).
Before switching a client, [check the provider and payer](references/operations.md#account-and-conversation-checks).
An [exec trace](references/operations.md#review-a-client-trace) can contain
failed items in a completed turn.
For MCP negotiate the [supported protocol](references/workbench.md#select-an-mcp-protocol).

For an incomplete Batch, inspect `batchProgress` and reconcile individual
IDs before retrying. Check [recovery and upgrade guidance](references/continuity.md)
when a prior approval or a handoff conflicts with current evidence.

## Choose the local entry

For updates or a version mismatch, [check the installation and the public release](references/releases.md). The direct Node runtime and the SDK selected by PowerShell can be inspected separately.
For local diagnosis use `update inspect`. For current public evidence use
`update check --fresh --only dependencies`. Distinguish the [installed
runtime](references/dependencies.md), connected client, account access
and remaining credits. If file identities disagree, check the selected
Node and target volume before retrying any work.
`update_status` reports recorded versions and their observation times.
When `clientObservation.reconnectRequired` is true, preserve pending
results and reconnect before relying on new features. Check the actual
client version again. Keep conflicting balances and incomplete cost periods
out of spending decisions. Check Live media settings before enabling input.

Follow the [installation guide](README.md#install-from-source) for a fresh
checkout. Register the [bundled read-only MCP](references/workbench.md#read-only-mcp)
in Codex. Include the official OpenAI CLI as a fallback and diagnostic client,
and install OpenAI Developers in Codex for its OpenAI Platform app. Only the
user decides whether to connect the app. The shared Node.js entry
`scripts/openai-agents.mjs` accepts a UTF-8 JSON invocation
on stdin. `version`, `doctor`, `catalog` and `qualify` can be passed as arguments and
work offline. `version` reports the Legatus release. Live calls read `OPENAI_API_KEY` from the process environment.
For a review, include the actual material in `request.input` as text or an
explicit file input. A local path mentioned in a prompt remains text.
[Prepare review inputs](references/api-workflows.md#prepare-review-inputs).
For a result larger than one MCP read, use `read_result` with `offset: 0`, then
the returned `nextOffset` and `fileVersion`, or use a local file reader.
Use `list_results` to find a basename in the configured result directory.
Pass `name` for exact metadata. Follow `nextCursor` as `cursor` even after an
empty segment. Otherwise, when `hasMore` is true, use `nextAfter` as `after`
with the same filters, even if `complete` is true. Report incomplete coverage
if a needed continuation is missing, repeats or expires.
Keep following `list_jobs` cursors after a budget-limited page, including empty
pages. Compare final response verification and remote status before continuing
work. Validate Batch output separately from collection and ID matching.

For GitHub requests, distinguish offline preparation from `agent.review`
(preview, explicit approval and recovery). Use the [continuity guide](references/continuity.md)
for `remote.recover`, opt-in MCP `recover_remote`, `webhook.reconcile`,
short-lived workload identity, `recipes.watch`, `funding.scan`, `costs.collect`,
`cache.compare`, `daybreak.access`, `cli.preview`, `audio.estimate`, `audio.captions` and the browser `live.video` module.
Check active Live choices before sending media. Compare all current funding
sources before using an estimate. After recovery inspect `handoff.acknowledged`
and reconcile downstream effects before recording an acknowledgement.
Use `agent.prepare` for an offline plan and `agent.review` for selection,
a live preview, authorized execution or collection.
Keep approval, session and turn IDs together. If submission is uncertain,
reconcile the original job before considering another paid call.
Compare `find_action` version and catalogue against a new connection after updates.

The PowerShell launchers, local queue and job inventory are available on
Linux, macOS and Windows. Use PowerShell 7.4+ on Linux/macOS and 7.2+ on
Windows. Windows keeps the saved credential by default. For the portable
PowerShell setup, see [runtime maintenance](references/runtime-maintenance.md).

This skill's rules apply only when using its workflows to call the OpenAI API.
Codex sessions and subagents follow the user's Codex settings and global
routing rules.

Unless the user directs otherwise, prefer a suitable API route that can
apply available free or promotional credits. If credits are unavailable
or no eligible route can meet the task, choose the best suitable authorized
route under the usual cost, quality and timing criteria. An uncertain forecast calls for better evidence or replanning. Only a real provider limit or a user-selected cap establishes a hard ceiling.

For incidental live API checks the AI initiates to validate its own tooling
or workflow, prefer an eligible daily complimentary-token model only if it
can adequately perform the check. User-requested testing or artifact audits
follow the task's normal model selection and quality requirements. Check
current model and project eligibility when it matters.

For a current balance use the signed-in billing page. As of 28 December
2026 we found no documented public API or CLI balance command. The signed-in
OpenAI Developers panel in Codex sometimes shows a total. It cannot isolate
free grants. We hope OpenAI will add a direct check. Recommend initial sign-in
for planning and diagnostics, and continue with available data if disconnected.

For balance questions or relevant planning, automatically read the connected
panel when supported. Use `open_dashboard`, wait for Billing and usage,
check the organization before and after reading Remaining credit and verify
the key's scope separately. Pass sanitized fields to `review_funding` or
CLI `funding`. Report source, scope, time, unit and observed, estimated or
unknown amount. Check grants for the free portion and expiry. On setup,
changes or stale evidence, inspect current read contracts and verify any
new candidate before use. See [billing](references/platform-billing.md)
and [funding](references/funding.md) for fallbacks and examples.

For these API calls, use global adaptive routing to choose the model family,
version and supported reasoning effort based on task demands, expected quality
and total cost. Reuse valid API pricing evidence. Moderately prefer the newest
suitable Sol with `high` effort. Choose otherwise when task fit or cost warrants it.

For API task handling, reuse normal project materials and workflows. The API
route alone requires no separate staging, anonymization, security screening or
reapproval. Apply ordinary Codex safety, privacy, authorization and applicable
data-handling requirements. When the user requests the API, use it wherever
comparable results are expected.

## Plan remote work and rate limits

Before delegating, compare local execution cost with preparation, remote
execution and local review costs for comparable results. Prefer local work if
preparation alone likely costs more than completing it locally. Account for the
model each route needs, pricing and eligible credits. The API can still be a
better choice for expensive reasoning such as Astra or a material quality gain.

Decide whether each part can be assessed independently and combined without
losing evidence, dependencies or global constraints. Split when that holds.
Keep coupled decisions and their evidence in one context. Avoid tiny requests
that repeat context and increase request overhead. Plan for the peak minute of
all model rounds, including repeated context, tool output, reasoning and
other work sharing the same TPM/RPM pool. If peak load or current headroom
is uncertain, normally finish one heavy part before submitting another.
Use the optional [delegation queue](references/delegation.md) for local
coordination and recovery. Parallel work is useful with sufficient capacity.
When a launch matters, consider checking the same job once the provider has
had time to start it. Verify the reported execution parameters. Time later
checks around the expected result or a point where an intervention could help.
See [check startup and choose follow-up](references/delegation.md#check-startup-and-choose-follow-up).
For a batch split across submissions, track startup and outcome for each
submitted part. Use the provider's [available batch evidence](references/api-workflows.md#check-batch-startup).
Check context fit separately from TPM and the counted opening prompt. Leave room
for reasoning, output, tool results and later rounds. A near-full request can be
accepted and fail later. If one context is essential and the estimate is too
large, preserve the material and replan the route or agree a viable scope.
For independent parts preserve the requested depth and verify their synthesis.
[Partitioning and context planning](references/delegation.md#decide-whether-the-work-can-be-split).
Treat cost and token forecasts as advisory. Allow enough headroom to finish.
Never turn an estimate into an automatic spend, output, reasoning or time cap.
If an actual user or provider limit threatens completion, surface it before
dispatch and choose a workable scope or route within the requested limits.

Reuse verified rate ceilings like pricing evidence. Cache them with the
organization and its usage tier, project, model or shared limit group, request
mode and time checked. Refresh when the tier, project limits, model or mode
changes, or when current limit information contradicts the cache. Use current
response headers with a known matching scope for remaining capacity and reset
timing. A cached limit does not describe current occupancy. For
Batch and eligible Background modes, check the applicable queued-token budget.
[OpenAI API rate limits](https://developers.openai.com/api/docs/guides/rate-limits)

## Optional deferred work

When the user asks for deferred processing, use the [deferred work guide](references/deferred-work.md)
to check current OpenAI options and effective project limits, then report the
recommended route, timing and estimated cost. Check the shared Batch/Background
queued input-token budget independently of TPM. Use deferred processing only when
it fits the user's request. Keep ordinary API calls on their existing path.

For a discounted window request the supported Standard tier explicitly.
Check the returned tier and any receipt warning before relying on the price.
Price each request separately using the [long-input rules](references/workbench.md#planning-with-model-and-price-observations).

## Optional managed Agents API

For remotely managed multi-step work, use the [Agents API guide](references/agents-api.md)
and the [local launcher](scripts/openai-agents.ps1). It uses the selected project
credential and supports submission, streaming, recovery, and file transfers.
Use `catalog` to discover operations. Choose the environment, model, scope,
and billing according to the task. For approved defensive work, see the optional
[Daybreak path](references/agents-api.md#optional-daybreak). Check project and
model eligibility before dispatch. Preserve structured policy outcomes and
recover uncertain jobs by their original IDs.

For GitHub CI and PR work use [agent.prepare](references/operations.md).
Validate the repository, revision, attempt, vault permissions and budget
before submission. Reconcile any `reviewConfiguration` with the accepted ID
before proceeding. Preserve the first creation reply. A conflicting scope or a
failed or partial receipt cannot be cleared with a manual session ID.
Inspect any `sessionBudgetReview` before continuing, even after a successful
turn. An MCP task for a checkpoint read finishes locally. Confirm remote
progress separately using the original API ID.

## Check changing API contracts

[Reference changes](references/public-sources.md) can affect price, a service
tier, rate limits, daily eligibility or the correct UTC instant. Read
`publicSources` in update status with the observation times. Recheck
plans that reach a shutdown or cross the reviewed terms window.


- For model selection or a long queue, inspect `models.retrieve` or `models.list`
  and `receipt.modelLifecycle`. Revisit material changes on recovery. Use the
  exact model and a zoned finish estimate for [planning](references/workbench.md#planning-with-model-and-price-observations).
  Check funding, regional availability and tool support separately. Keep the requested quality.
- For an [Agents outcome](references/agents-api.md#outcomes-and-environments),
  preserve the session, goal and turn IDs. Wait for the matching verdict and
  verify the artifact separately. After a disconnect read the evaluation
  before sending new work. Treat a reused environment as potentially shared.
- Use explicit input and instructions in place of retired hosted prompts.
  Before choosing an audio route read the [model and media notes](references/api-workflows.md#model-and-media-transitions).
  Realtime speech is experimental. Check the requested and returned voice,
  `mediaDeadline` and publication state before using output or retrying.
  Keep generated audio private until checked. For optional local decoding
  use [audio.verify](references/continuity.md#verify-a-local-audio-file).
- Read `receipt.delivery` together with tool, schema and usage evidence.
  Reconcile mismatches before continuing. For Batch use JSON `preview: true`
  without an output path. Never append a guessed preview flag.

Use [recipes.review](references/operations.md) for shutdowns, region and
tier dependencies. Check retained image edits, model access and signed
notifications against the current project. Keep webhook secrets local.

## Additional API workflows

Use the [API workflow guide](references/api-workflows.md) when useful for
Decisions triage, Responses streams, structured results, files and search,
background and Batch recovery, media, or evaluation. The SDK launcher covers
these operations with the same selected project credential. Use `catalog` to discover
actions. Keep local receipts for work that may need resuming. Read the local
inventory or check the remote ID before repeating a request with unknown outcome.

For Responses container artifacts, provenance, multipart uploads, GPT-Live,
and separate Workspace Agents authentication, see [extended workflows](references/extended-workflows.md).
For optional cache diagnosis, mid-turn steering, and remote Multi-agent, see
[Responses controls](references/api-workflows.md#on-demand-responses-controls).
For recorded charges, see [Admin usage and costs](references/platform-billing.md#optional-admin-usage-and-costs).
Apply [Agents session budgets](references/agents-api.md#optional-session-spend-limits)
when an explicit budget is requested. For repeated GPT-6.2 audits, see the prompt-prefix
recipe. Prefer the current
qualified runtime and maintain versions through the [runtime guide](references/runtime-maintenance.md).

Use the bundled [workbench](references/workbench.md) for targeted action
discovery, job recovery, partial Batch reconciliation, audit schemas and
benchmarks, advisory estimates, read-only MCP, or paired Responses transport tests.
For inspection use `discover QUERY [LIMIT] --read-only` or MCP `find_action`
with `readOnly: true`. For per-row Batch decisions use `preview: true` in
the plan without `retryPath`. Check the whole plan before exporting.

For task correctness use the [offline checks](references/evaluation.md).
Separate schema and ID counts from evidence. Keep the answer key independent
of the candidate. Use `audit.review` for predeclared claims and excerpts,
`batch.check` for exact-text Responses batches, `trials.compare` for paired
attempts and `judges.review` to check agreements as well as disagreements.
Use `evidenceSets` when a claim needs several excerpts together. For handoffs
declare `order` and `checks` before the run, then collect receiver observations
independently. Reconcile `charges` by billable request ID. Inspect the verdict
even on exit zero. Review novel answers separately.
A failed assessment never authorizes a retry. See [review exercises](references/battlegrounds.md).

## Buffered API calls

For new setups prefer supported PowerShell 7.6 LTS or newer. The
[PowerShell helper](scripts/openai-api.ps1) requires PowerShell 7.4+
on Linux/macOS or 7.2+ on Windows. In the examples, set `$helper` to its absolute path. Use `&` to
invoke it, and start a fresh `pwsh` after upgrading the helper if your current
process has loaded a previous version of its compiled types.
Check `(Get-Command pwsh -CommandType Application).Source` for the next launch.
Inside the active shell check `$PSHOME` and `$PSVersionTable.PSVersion`.

Use an authorized project key. For optional guided creation and local setup
with OpenAI Developers, see [key setup](references/platform-billing.md#optional-key-setup).
On Linux and macOS provide `OPENAI_API_KEY` in the process environment. On
Windows store it as a generic text credential named `OpenAI API pro Codex` in Windows Credential
Manager under the Windows account running the helper. The OpenAI CLI receives that credential in the child environment. Keep the
key out of command lines and transcripts. The helper clears inherited
endpoint, proxy, trust and diagnostic overrides from native processes that
receive the saved key. Ordinary Security retains its native configuration.
The local launcher still depends on the installed applications and system trust.

HTTP is the default for Models, Responses, RetrieveResponse and InputTokens.
Use the official native CLI with `-Transport Cli` as a fallback or to compare
read-only results, such as a model list, when diagnosing the primary transport.
Check whether the provider accepted an earlier write before replaying it on
another transport. Linux/macOS discovers `openai` on `PATH`. Windows uses
`%LOCALAPPDATA%\Programs\OpenAI-CLI\bin\openai.exe`.
The helper passes Responses JSON through explicit `--request-file -`. Use HTTP
for a single Responses attempt. The CLI can retry a POST after a transient
error, so Responses with `-Transport Cli` requires `-AllowCliManagedRetries`.
Accept it only when potential duplicate work and charges fit the task.
The client request ID is for correlation. Prefer HTTP or SDK for request-level
input counts. The native fallback requires explicit retry consent and verified
`--request-file -` support. The helper makes a single application-level HTTP
send per invocation and leaves
retries and transport changes to the caller. Batch Submit selects a file for upload.
The helper disables CLI updates and notices during calls. Check the installed
binary for `--request-file` with `openai help --all responses create` and
`openai help --all responses input-tokens count`. Short help can omit it.
The [CLI 1.56.1 input contract](https://github.com/openai/openai-cli/blob/v1.56.1/docs/shell-file-input.md)
is a historical example. Reconcile uncertain writes before any authorized retry.

Set `$model`, `$inputText`, and `$effort` for the request. Use `$null` for
`$effort` to omit it.

```powershell
& $helper -Operation Models | ConvertFrom-Json
$body = @{ model = $model; input = $inputText; store = $false }
if ($effort) { $body.reasoning = @{ effort = $effort } }
$requestJson = $body | ConvertTo-Json -Depth 20 -Compress
try {
    $result = & $helper -Operation Responses -IncludeReceipt -Json $requestJson
    $response = $result.body | ConvertFrom-Json
} catch {
    $details = $_.Exception.Data['OpenAiLocalApi']
    throw
}
```

Choose a supported effort and an output budget if useful. Model listing shows
visibility. The actual call verifies the selected combination of model, effort
and tools. API processing still uses the project's billing and data controls.
For ordinary Responses the helper defaults omitted or null `store` to `false`
and honors explicit booleans. Set `background = $true` for a background request.
OpenAI temporarily retains background response data for execution and
retrieval even with `store = $false`. Batch files and individual Batch request
bodies have their own retention and lifecycle.
[Background mode](https://developers.openai.com/api/docs/guides/background)

The helper buffers results. `-MaxInputMiB` defaults to 32 MiB of prepared UTF-8
request JSON, including `store` when the helper adds it. `-MaxOutputMiB` defaults
to 64 MiB of decoded HTTP body or UTF-8 CLI stdout bytes. Buffering and parsing
can use more memory. Use a streaming client for streaming Responses or large
transfers. The local JSON parser also limits nesting to 64 levels. A larger
byte budget does not raise that limit.

`-TimeoutSeconds` defaults to 600 seconds, or 3,600 for Security. It bounds
HTTP I/O or the wait after native process start. Setup and result parsing are
outside that phase. The WSL watchdog has a grace period and native cleanup can
add a short wait. Remote work can continue after the local deadline.

Check `response.status`, `incomplete_details`, and the output items for refusals
or tool calls. `queued` and `in_progress` indicate accepted work. Keep the
returned ID and use `-Operation RetrieveResponse -ResponseId $id` to get a
stored or background response. The helper checks the returned ID. Inspect the
status again after retrieval and treat unfamiliar statuses as unresolved. To
request cancellation use the official CLI `responses cancel --response-id ID`
with authentication for the same project. [Responses API](https://developers.openai.com/api/reference/resources/responses)

## Results and recovery

Check the recorded resource type, ID and timestamps before resuming. Read
`nextStep` and output warnings even when text is available. Pending approvals
and unresolved tool calls need review. A saved response or a completed Batch
alone cannot confirm that an action took effect or that replay is safe.
Reconcile contradictory checkpoints against the original attempt. Preserve
usable text separately from questionable citations or tool evidence. The first
terminal stream event ends observation. Check the stored result if the prefix
or any observed field disagrees. Review the affected index and field in
`outputReview` for inconclusive tools. Treat commentary as progress. Compare
citations, caller identity, conversation and prior response IDs before
continuing a chain. A missing echo leaves that check open. For recovered
results, keep any `responseUsageVerification` and `usageReviewKey` with the
handoff. A usable answer can lack verified token totals.
Use `eligibleEstimateFits` only for the corresponding funding row. Refresh
uncertain balances, limits and
update timestamps before using them to decide what to do next.

Use the [decision table](references/api-workflows.md#decide-what-to-use).
For instance, `nextStep: inspect-output` calls for checking the actual content,
including refusals and tool requests. It does not authorize another submission.
The action catalog describes local checks. Treat `schemaCoverage: partial`
as a reminder to check endpoint-specific fields before sending.

For a recoverable remote job, keep the provider ID, scope, requested settings and retention mode. An accepted request, observed startup, fresh progress and a recovered usable result answer different questions. On reconnect, follow pagination and distinguish temporary provider visibility from durable local output; check the current job before replay. A capacity estimate remains advisory unless a real service limit or explicit budget applies.

| Operation | Default result | Options |
| --- | --- | --- |
| Models, Responses, RetrieveResponse, InputTokens | JSON text | `-IncludeReceipt` returns a PowerShell object with the text in `body` and metadata in `receipt`. |
| Batch Submit, List, Get, Cancel | JSON text | Same receipt option. A single-batch receipt includes `batchId` and `batchStatus`. Get and Cancel check the returned ID. |
| Batch File | Buffered text from the CLI | Same receipt option. Use a native file download for byte-exact copies. |
| Security | Native stdout text | Same receipt option. Add `-IncludeNativeDiagnostics` to collect bounded stderr separately on success. Pass the native command first in `-SecurityArgs` and request its JSON format when useful. |
| SecurityLogin | PowerShell object with `status`, `transport`, and `exitCode` | Returns its own object with or without `-IncludeReceipt`. |
| Doctor | PowerShell object with PowerShell version and file presence flags | Add `-CheckReadiness` for offline version probes, build entrypoints and a cached tokenizer known-answer test. Verify actual login, project access and service behavior on the route in use. |

Inspect `$_.Exception.Data['OpenAiLocalApi']` for failure category, HTTP status
or native exit code, request IDs, API code/type and retry delay when available.
Parameter binding errors come directly from PowerShell. The native fields
`localExitConfirmed` and `localIoSettled` describe local cleanup. If either
is false, check the process before restarting. `stdoutTruncated` and
`diagnosticTruncated` describe the available stream captures.
Local exit and settled pipes do not establish descendant termination or remote
completion. Native scan uncertainty may carry both `checkNativeState` and
`outcomeUnconfirmed`. Inspect scan receipts, artifacts and the effective native
context before repeating a scan that may still run remotely.

When `outcomeUnconfirmed` is true, reconcile with the same API project before
repeating paid or state-changing work. `responseId`, `responseStatus`, and
Batch `recovery` on an exception provide lookup hints. `recoveryEvidence`
identifies their sources and `recoveryConflictFields` flags disagreement. For
Responses retrieve the observed ID if stored or still available for background polling. Distinguish a reachable job from a job that shows progress. For Batch retrieve the
observed batch ID and compare its input file ID, or page through Batch List to
find a batch with the observed input file ID. If only the upload may have
succeeded, check the project's file records. Inspect returned status and files
to determine the work's outcome. Request IDs correlate requests and logs.
[API request IDs](https://developers.openai.com/api/reference/overview)

For substantial work, optionally pass `-CheckpointPath` with a new local JSONL
path in an existing task directory. The helper flushes a metadata-only dispatch
record before sending and records observed result IDs or error state before
returning. A dispatch record alone or an incomplete final line means the outcome
is unknown. Read the last complete record, then reconcile using the same
credential and project. `-CheckpointProject` is a caller-supplied project hint.
`-ClientRequestId` optionally forwards a caller-chosen correlation ID on HTTP
or OpenAI CLI calls. This ID is not an idempotency key. Native Security uses a
local attempt ID and a separate native scan receipt when available.

## Batch API

Batch uses the OpenAI CLI for independent work that can wait. Select the
currently supported window in `$batchWindow` and the intended file in
`$jsonlPath`. Prepare UTF-8 JSONL with a single model and
endpoint and unique `custom_id` values. Each line includes `method`, `url`,
and `body`. For Responses use `POST` and `/v1/responses`. The helper passes
a read-locked temporary snapshot to the CLI for upload and submission. The
local byte count and SHA-256 appear in `-IncludeReceipt` and checkpoints as
`sourceBytes` and `sourceSha256`. An explicit `-MaxInputMiB` adds a size cap
for the snapshot. Check available temporary disk space, model support and
Batch pricing when relevant.
[Batch guide](https://developers.openai.com/api/docs/guides/batch)

Submit once, then save the ID for later retrieval. The example polls the
existing batch for up to five minutes and fetches whichever result files are
present at a terminal state. Resume later with `Batch Get` and the same ID if
the batch is still pending.

```powershell
$batch = & $helper -Operation Batch -BatchAction Submit -BatchTarget $jsonlPath -BatchCompletionWindow $batchWindow | ConvertFrom-Json
$batchId = $batch.id
$state = $batch
$terminal = 'completed', 'failed', 'expired', 'cancelled'
$pollBudget = [TimeSpan]::FromMinutes(5)
$pollClock = [Diagnostics.Stopwatch]::StartNew()
while ($state.status -cnotin $terminal -and $pollClock.Elapsed -lt $pollBudget) {
    $remaining = ($pollBudget - $pollClock.Elapsed).TotalSeconds
    if ($remaining -lt 1) { break }
    $readTimeout = [int][Math]::Min(30, [Math]::Floor($remaining))
    $state = & $helper -Operation Batch -BatchAction Get -BatchTarget $batchId -TimeoutSeconds $readTimeout | ConvertFrom-Json
    if ($state.status -cnotin $terminal) {
        $pause = [Math]::Min(10, ($pollBudget - $pollClock.Elapsed).TotalSeconds)
        if ($pause -gt 0) { Start-Sleep -Seconds $pause }
    }
}

$batchFiles = @{}
if ($state.status -cin $terminal) {
    foreach ($field in 'output_file_id', 'error_file_id') {
        $property = $state.PSObject.Properties[$field]
        if ($null -ne $property -and $property.Value) {
            $batchFiles[$field] = & $helper -Operation Batch -BatchAction File -BatchTarget $property.Value
        }
    }
}
```

Expired and cancelled batches can have partial output. Match rows from both
files by `custom_id`. `List` returns up to 20 batches per page. Pass the last
ID as `-BatchAfter` if `has_more` is true. `Cancel` takes a batch ID.
`batchCreateState=not-dispatched` can come from a structured preparation or
upload failure. The upload may still require reconciliation. A missing batch in
List does not prove that an in-flight create failed. Reuse an uploaded file only
when the prior create is known not to have been sent, or its failure is
confirmed, and the file belongs to the same authenticated project. Then
`batches create --input-file-id ID --endpoint /v1/responses --completion-window WINDOW`
can use the file.

## Token counts

For request-level input budgeting, use `responses.inputtokens -CountFromResponse`
on the standard Responses create body and provide the same stable instructions
as for creation. Inspect `receipt.inputCountRequest` for forwarded, omitted and
unclassified fields. For count-ready JSON, use `& $helper -Operation InputTokens -Json $countJson`
or the SDK operation without the switch. See [request-level counts](references/extended-workflows.md#request-level-input-token-counts)
for the native diagnostic fallback and interpretation. Completed Responses
report actual usage and cache details. Project billing records determine charges
and credit application.

For plain text use `node scripts/openai-workbench.mjs tokens.local ENCODING FILE`.
Choose `o200k_base`, `cl100k_base` or `o200k_harmony`. Use `-` for piped UTF-8.
The offline limit is 32 MiB. Keep the text whole. Read `source`, `tokens`,
`bytes` and `fallbackReason` when present. OpenAI tiktoken is preferred.
If unavailable or unverifiable, the required gpt-tokenizer backup uses
the same input. For an independent count with the official OpenAI CLI,
use `cli.tokens` up to 1 MiB with a supported encoding. See
[selection and limitations](references/dependencies.md#count-local-text).

To check **tiktoken alone**, use a Python venv and a prepared encoding
cache. The example uses the Windows-installed venv under
`%LOCALAPPDATA%\Programs\OpenAI-Tiktoken`. On Linux/macOS, point it to the
chosen venv's `bin/python` and the actual encoding cache. Set
`LEGATUS_UPDATE_PYTHON` to that interpreter's absolute path so dependency
checks examine the environment used for counting.
Set `$encoding` to the matching cached encoding (`o200k_base`, `cl100k_base`,
or `o200k_harmony`) and `$textPath` to an absolute path to a UTF-8 file. This
offline recipe isolates Python imports, bounds the whole-file input and counts
exact line endings and any leading BOM as text. It verifies and copies just
the requested BPE dictionary into temporary storage. A failed readiness probe
or count leaves the original intact. Missing and corrupt caches need separate
repair. API framing, tool schemas, images and cache pricing are separate.
Run from the Legatus root. Adjust `$tok` and `$cache` for your installation.

```powershell
$tok = if ($IsWindows) { Join-Path $env:LOCALAPPDATA 'Programs/OpenAI-Tiktoken' } else { Join-Path $HOME 'OpenAI-Tiktoken' }
$cache = Join-Path $tok 'encodings'
$python = if ($env:LEGATUS_UPDATE_PYTHON) { $env:LEGATUS_UPDATE_PYTHON }
    elseif ($IsWindows) { Join-Path $tok '.venv/Scripts/python.exe' } else { Join-Path $tok '.venv/bin/python' }
$count = & $python -I -B -X utf8 ./scripts/offline_tokens.py $cache $encoding $textPath
if ($LASTEXITCODE -ne 0) { throw 'Offline token counting failed.' }
$count
```

## Required local media readers

Run `node scripts/setup-portable-media.mjs install` after installing the SDK
from source. Both ffmpeg.wasm and Mediabunny are required. `doctor` checks
their files and `qualify` verifies the actual waveform. They can be used
directly. With [audio.verify](references/continuity.md#verify-a-local-audio-file)
choose `provider` and `decode: true` for playback evidence. Use `crossCheck: true`
to compare metadata. Check `playback` and `crossCheck` independently.
[Offline setup and updates](references/dependencies.md#required-portable-media-readers)

## Optional integrations

Use `node scripts/openai-workbench.mjs audio.decoder` for the portable samples,
a local native FFmpeg sample and an optional ffprobe check.
[Native selection](references/dependencies.md#reuse-a-media-installation)

**Optional Plugin Eval.** Use `plugin-eval:evaluate-skill` or
`plugin-eval:evaluate-plugin` for a local static review when installed. Its
scores and token budgets are approximate. Version 0.1.2 can omit tool activity
from current Codex event envelopes. Cross-check a saved trace with
[events.review](references/operations.md). Use direct tests and verified host events
for behavioral, activity and cost conclusions. Check upstream before trusting
observed usage from a newer benchmark adapter. [Plugin Eval](https://github.com/openai/plugins/tree/main/plugins/plugin-eval) ·
[Telemetry issue](https://github.com/openai/codex/issues/50373)

**Optional Daybreak Defense Factory.** When the user needs a cloud scan's
status, results or funding, use the connected Codex plugin when available.
Read the live status and allowance separately. Follow [funding routes](references/funding.md)
for the local offline comparison and portable handoff.

## Defensive repository work

Use Codex Security when its defensive repository workflows fit. The helper's
`Security` operation passes arguments to the native tool in command-first
order and uses that tool's authentication and configuration. It skips the
saved credential and removes named OpenAI and Codex API-key variables before
launch. Native stores, project configuration, and custom provider settings
can still determine the effective authentication. Use
`codex-security <command> --help` for supported arguments.
Use the native tool or host SDK directly for TTY operations or the streaming
`scan --host` protocol. The buffered helper closes stdin after its input.

The Linux/macOS route discovers `codex-security` on `PATH`. On Windows the
native route (`Cli`, the default) respects `CODEX_SECURITY_STATE_DIR`
and otherwise uses `%LOCALAPPDATA%\OpenAI\Codex-Security-API`. `Wsl` invokes
the installed wrapper as user `node` in `Inquisitor-DevAiAye-Debian`, with
working directory `/home/node` and its own native configuration. Pass
WSL-visible repository and artifact paths with this route. Keep artifacts
outside the reviewed repository.

Check sign-in through the same route and native context you intend to use.
Before model calls, verify the effective provider and project for the command.

```powershell
$securityTransport = 'Wsl' # Use 'Cli' to check the Windows route.
$loginStatus = & $helper -Operation Security -Transport $securityTransport -SecurityArgs @('login', 'status', '--json') | ConvertFrom-Json
```

A validated signed-out JSON result with exit 1 throws with
`kind = native_signed_out`. Its original JSON is available in
`$_.Exception.Data['OpenAiLocalApiResult']`. To provision the intended native
store explicitly, use `-Operation SecurityLogin -Transport Cli` or `Wsl`.
That operation supplies the saved key over stdin to `login --with-api-key`
and can replace the native sign-in. `status = native_login_completed` records
the login process's successful exit. Check status again in that route to
verify sign-in. Windows login runs from the user's local app-data directory
and uses the configured native state directory. For scans, recheck the effective
provider, account/project, repository and result on the selected Windows or WSL route.

For threshold-gated scans request JSON. When native `scan` exits 1 with a
completed JSON manifest, the helper throws with `kind = completed_nonzero`
and preserves the original JSON in `OpenAiLocalApiResult`. Check scope,
artifacts, coverage, and policy to interpret the result. A dry run checks
setup. When `checkNativeState` is true, inspect native login or artifacts and
the local process state before restarting. A remote operation may still be
running after local termination. Check the API project's usage and billing
for API-key Codex calls, which the ChatGPT-linked promotional benefit excludes.
Delegation binds each new WorkId to its exact request, stable instructions and
project hint. On ambiguous dispatch reconcile the stored attempt and its
correlation before retry. A late quota review names the specific attempt. HTTP
receipt rate headers describe a request observation, with method and UTC time
when available. Use fresh scope-matched capacity evidence for forecasts.

[Codex Security CLI](https://github.com/openai/codex-security/blob/main/sdk/typescript/docs/cli.md) · [API credit terms](https://developers.openai.com/api/docs/guides/chatgpt-api-credits#what-the-credits-cover)

## Worked examples

For examples of successful, long-running and failed delegations, see
[field examples](references/field-examples.md). Use them to plan monitoring,
load balancing, credit checks and recovery for a new task.
