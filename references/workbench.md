# Legatus workbench

These helpers operate beside the normal API launcher. Discovery, job hints,
Batch planning, audit validation, benchmarking and estimation run locally.
Start with [the action index](action-index.md) and [request planning](planning.md)
for credentials, pending work and timing.
Run `node scripts/openai-workbench.mjs catalog` for a compact action list
generated from the same contracts used by discovery. Each row gives the
entry point, credential, MCP tool if defined and remote effects. Check the
connected server's `tools/list` for actual tool availability. Natural-language
matches help select a route. They never authorize a change.
Use local files from your own job when supplying a receipt or benchmark input.

```powershell
$scripts = (Resolve-Path ./scripts).Path
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$workbench = Join-Path $scripts 'openai-workbench.mjs'
$api = Join-Path $scripts 'openai-agents.ps1'
$jobs = Join-Path $scripts 'openai-jobs.ps1'
$delegate = Join-Path $scripts 'openai-delegate.ps1'
& $node $workbench discover 'obnov nedokončenou dávku'
& $jobs $jobDirectory -WithNext
```

For task-specific checks run [the offline evaluation examples](evaluation.md).
Use [the review exercises](battlegrounds.md) to prepare independent tasks.

## Discover and resume

For inspection, use `node scripts/openai-workbench.mjs discover "list files" 5 --read-only`
or pass `readOnly: true` to MCP `find_action`. This filters suggestions before
ranking. It includes catalog reads, the external scan status and selected
local checks. It excludes submissions, state changes, downloads, streams,
waits and retry file creation. The filter does not grant permission, block
separate commands, or promise offline or free access to suggested operations.

Try `job status` or `obnov výsledek` for local recovery, `text to speech` for
speech synthesis and `image generation` for images. Discovery suggests actions
without running them. Check the action, object and side effects before use.
If no suggestion fits, try an exact name, the full catalog or `openai explore`.

For example, `list results` suggests `result.list` and `číst výsledky`
suggests `result.read`. A negated request like `nechci smazat soubor`
can return no suggestion. Try an exact action name for its description.
`update.skip`, `update.snooze` and `update.remind` point to local
[CLI help](updates.md#respond-to-one-offer). Discovery leaves decisions intact.
Prefer a full operation ID for a nested resource. For example, try
`skills.versions.delete` for an individual version or
`files.list, nikoliv files.delete` for a read with an explicit exclusion.
Aliases and Czech or English suggestions are advisory. Resolve ambiguous
requests before taking action. The local `funding` command compares supplied
observations and cannot fetch a balance by itself.
For checkpoint recovery, conflicting resource IDs or invalid times can
prevent a proposed command. Reconcile the original job before proceeding.

The search returns up to five matches by default, including the launcher,
credential route, network use, possible remote state changes and job
creation. `startsJob` identifies job, session, or turn starts.
`startsRemoteWork` marks actions that can initiate provider processing,
provisioning, or uploads. If `remoteWorkWhen` is present, apply its condition
to the request. For `vectorstores.create`, indexing requires a non-empty
`file_ids` array. Check the returned status and file counts before relying on
the index. Cancel, pause, resume, and delete requests can still
change remote state. Use `mutatesRemoteState` for those effects and
`usesNetwork` for connectivity. Provider permissions and charges depend on
the actual call.
Common matches include a PowerShell example using the variables above.
Read the [delegation guide](delegation.md) before retiring an unresolved attempt.
Search for an exact action name to get its local contract. For natural-language
search, name the action you want and its subject. A missing or ambiguous match
can include guidance. Use the full catalogue or the official CLI's
`openai explore` for capabilities the search could not match.
For a request for bytes and metadata, a `workflow.actions` hint names both
reads. A request to avoid downloading can restrict the suggestions to metadata.
Use exact MCP tool names to find their local routes. When discovery runs inside
MCP, `mcp.available` reports whether that server registered the matching tool.
Discovery only suggests operations.

`-WithNext` adds read-only follow-up hints to checkpoint inventory. It
distinguishes recorded pending or terminal Batch states from unknown and
mixed attempts. When present, recorded output, usage and action-effect
verdicts inform the hint. Recheck the actual remote state before acting on it.
A missing response can occur when `store=false` and does not establish
that a request never ran. Pilot checkpoints contain multiple scoped
attempts. Open the raw checkpoint to inspect their individual IDs.

For a recorded creation with a recovery route, `review_execution` flags a
requested model or effort that differs from the reported value or was omitted.
Check possible aliases and the original ID. Storage conflicts, uncertain
effects or unresolved output may require review first. A terminal stream
checkpoint retains available model and effort even before stream cleanup.
When cancellation races completion, check the final effect before proceeding.

## Recover a partly completed Batch

1. Collect terminal status and available artifacts with `batches.wait`.
   Save its emitted result object as UTF-8 JSON even when the action
   returns nonzero with `review-required`.
   `artifactsCollected` describes local collection independently of Batch status.
   `artifactVerification.inputError` describes a failed input download.
   Check `receipt.batchEvidenceVerification` for conflicting timestamps,
   reused file roles and errors on a completed or expired Batch. Review
   these even when request counts match. On a throttled read the longer
   valid delay from `retry-after` and `retry-after-ms` applies within the
   original deadline. A local timeout does not cancel remote work.
   Local staging cleanup warnings appear alongside any confirmed result.
   Explicit refusals and empty Response output arrays are reported separately
   from artifact identity and count verification.
2. Use `files.content` on the exact `input_file_id` and save its result
   as a second receipt. If a download was interrupted, collect the
   missing artifact individually and supply that receipt. A fresh
   results directory keeps previous files available for verification.
3. Run the planner on a JSON file with `waitReceiptPath`,
   `inputReceiptPath`, optional `outputReceiptPath` and
   `errorReceiptPath`, and optional fresh `retryPath`.

```powershell
& $node $workbench batch.plan $planJsonPath
```

For an explicit preview, put `"preview": true` in the plan and omit
`retryPath`. The two options conflict. After verifying the input and receipts,
the planner returns `decisions` in original order with the exact `customId`,
state, reason and `retryCandidate` for every row, including those beyond the
first twelve examples. For duplicate IDs in a file, conflicts between output
and error files or foreign IDs, the preview reports `invalid-results` and no
decisions. Inspect `identities` for counts and samples of up to twelve distinct
IDs per category, including missing requests. A row can qualify while `canPublish` is false for the
whole batch. A malformed receipt or unreadable input can prevent a preview.
To export, recheck the same inputs with preview omitted and a fresh path.
Neither step submits the job. Keep the preview private if IDs are sensitive.

The planner checks artifact File IDs, byte counts, SHA-256, a matching
nonempty `/v1/...` endpoint and case-sensitive `custom_id` values. It rejects duplicate JSON
members in the plan, receipts, and every input, output and error row.
Successful receipts for the same artifact must agree on byte count and SHA-256.
If the Batch input was
uploaded with `uploads.transfer`, its completed receipt plus
`inputSourcePath` may replace the input download. The original local
bytes must still match the receipt. Legacy receipts without SHA-256
need a fresh download. Check each returned response for application-level
quality even when its HTTP status is successful.

For [MCP decisions](https://developers.openai.com/api/docs/guides/tools-connectors-mcp)
supply a single boolean decision for each approval request ID in one input.
A repeated ID needs review even when the decisions agree. This local check
cannot certify that a remote approval is current or authorized.

A retry file contains only rows explicitly classified by the server as
`batch_expired` with a literal null `response`, provided the original and all referenced
artifacts reconcile with the terminal Batch and its counts. Conflicting,
missing, or other error rows need review. An expired file can keep both
completed rows and errors. Review the proposed retry file before submitting
it through the normal Batch path. An exact integer is required for decision
counts and status codes. The count check tolerates receipts that include
expired rows in `failed` and receipts that count them separately, provided
the joined rows otherwise reconcile. [Batch expiration](https://developers.openai.com/api/docs/guides/batch#batch-expiration)

For Responses results, inspect `artifactVerification.binding.parameters` for
requested versus reported model and effort. Samples are bounded. Read the
counts as well. Two keys pointing at one response ID leave both associations
in doubt. Check `binding.usage` for inconsistent or missing counts even
with a complete key set. A different model identifier can also reflect an
alias resolving to a specific snapshot. Review it before drawing conclusions.
`invalidRetryIds` marks rows missing the minimum endpoint fields. Resolve these
before writing a retry file. This check covers a subset of the API schema.
A conflicting transfer status or impossible terminal chronology stops the
plan. Inspect every rejected row before preparing a new file. Preserve the
developer role on `additional_tools`, the original `previous_response_id`
and any requested effort, including `reasoning_effort` in Chat Completions.
A custom ID alone cannot establish that the answer belongs to that context.
Use distinct visible keys and keep their original spelling.
`binding.warningCounts` counts missing or reused secondary identifiers
across the file. `binding.warnings` is a bounded sample. A warning about a
supporting ID does not by itself prove a wrong answer or justify a retry.
A conflicting response ID, conversation or parent needs reconciliation.

Check `invalidRetryReasons` alongside the sampled `invalidRetryIds`,
`retryBytes` and `limitIssues`. A saved image edit needs valid source
references, or the supported continuation of a previous edit. Keep the
original masks and reference fields. Never substitute a different image.
For embeddings a flat vector of token IDs counts as one input. An array
of strings or vectors counts its members. Check `embeddingInputs` across
the proposed retries. The local export stops above 50,000 embedding
inputs or 200,000,000 bytes. A `vectorNotice` asks you to verify array
limits with the provider. Token counts for text, currently available
models and project quotas still need separate checks.
[OpenAI Batch limits](https://developers.openai.com/api/docs/guides/batch) ·
[Embedding inputs](https://developers.openai.com/api/reference/resources/embeddings/methods/create)

For a fully completed Responses Batch, [check answers](evaluation.md#batch-answers)
using `batch.check` with an independent plan. `batches.wait` reports
`contentVerification.state` as `not-assessed` even after successful delivery.
Any `availableCheck` is an option, not proof the task fits its exact-text rule.

## Structured audit findings and benchmark

```powershell
$format = & $node $workbench audit.schema | ConvertFrom-Json -AsHashtable
$request.text = @{ format = $format }
& $node $workbench audit.validate $structuredFindingsFile
& $node $workbench benchmark $benchmarkJsonPath
```

The format is for the Responses `text.format` field. Each finding carries
an ID, title, evidence references, status (`observed`, `inferred`, or
`unverified`) and a statement of uncertainty. Keep the original answer and
artifacts alongside any normalized report. The schema requires evidence for
observed findings. Use it with models that support the stated string and array
constraints. The local validator also checks duplicate IDs. Evidence and
correctness still need review. Inspect API
refusals and incomplete responses before interpreting a findings report.

For the benchmark file use `cases: [{id, expected:[findingId, ...]}]` and
`runs: [{caseId, profile, report, elapsedMs?, usage?, billedUsd?}]`.
Use the same cases and repetition counts per profile, and normalize equivalent
findings to stable reference IDs after reviewing their evidence. The scorer
reports counts by profile and case as `repetitionsByCase`. Its `accepted`
count requires a matching ID, an evidence reference and an observed or inferred
status. Assess whether each reference supports the finding separately. It also
measures misses, false positives, runtime, measured usage when supplied,
and billed USD per mechanically matched candidate when a comparable actual cost is known. The historical field name is retained for compatibility. To claim cost per substantiated finding, review that the evidence supports this claim on this revision and use the number that pass that review as the denominator.
`profile` can encode the model, effort and mode. Billing and elapsed time
are supplied by the caller. The benchmark reads local results and sends no jobs.
Distinct labels that become identical after Unicode normalization, removal
of invisible formatting or whitespace folding are rejected. Inspect each
sample's `references`. Placeholder text such as `None.` supplies no evidence.

Use 1–128 ASCII letters, digits, underscores, dots or hyphens for finding
IDs, including expected IDs. Inspect `repetitionsByCase`. The `comparable`
flag requires at least two profiles covering every case with identical
repetition counts per case. Check the original inputs and grading criteria
separately before ranking profiles.

The historical `benchmark` does not verify independence. Its `comparable`
flag describes slot coverage only. Check actual attempts, conditions,
unresolved slots and costs with [paired trials](evaluation.md#paired-trials-and-costs).
For separate claim and excerpt checks use [audit review](evaluation.md#audit-claims).

Start with [three synthetic cases](audit-benchmark-cases.json), including a
clean control. Send only each case's `prompt` to the model, using the same
output schema and comparable settings. Retain the original response, record
usage and elapsed time, and add each reviewed run to `runs` before scoring.
These cases check this workflow. Use more representative cases before making
general model or pricing decisions.

## Advisory forecast and observed usage

Use a JSON boolean for `forecast.multiStep` and `forecast.minuteWindowsCoverPeak`.
The planner recognizes `standard`, `default`, `fast`, `priority`, `flex`, `ultrafast`
and `batch`. Confirm actual endpoint support separately. A bad flag or unknown
mode produces `invalid-forecast` or `unknown-mode` under `planValidation` and
leaves `fitsEstimate` unknown. Add only **additional** same-minute input
outside the estimated peak as `forecast.sameMinuteAdditionalInputTokens`.
Keep `forecast.tpmHeadroomTokens` for independent uncertainty. Context allowance
does not by itself reserve rate capacity.

```powershell
& $node $workbench estimate $estimateJsonPath
```

Supply `model`, `mode` and `forecast` with total `inputTokens` and
`outputTokens` including reasoning. Optional `cachedInputTokens` and
`cacheWriteTokens` are disjoint subsets of input. Specify `tpm`, `rpm`
and `queuedInputTokens` in the forecast when applicable. For a single
ordinary online call, input plus output is the conservative TPM floor used by
the estimate across Standard, Fast, Priority, Flex and Ultrafast. Set `multiStep:true`
for multiple model rounds and supply an estimated peak `tpm` or
`minuteWindows:[{modelInputTokens,modelOutputTokens},...]` for sampled rolling
60-second windows. A sample can rule out fit when it already exceeds capacity.
A sample that fits leaves the whole-plan decision unknown unless you also
supply an explicit `tpm` or assert `minuteWindowsCoverPeak: true` from a schedule
that covers the peak. `peakTpm.scope` records the basis. Include repeated context and tool results in
the input tally of the rounds that consume them, and reasoning in output.
If both TPM inputs are supplied, `peakTpm` reports their values, any
disagreement and the larger peak. Optional `tpmHeadroomTokens` adds headroom
to the chosen peak. If a sampled window exceeds the supplied peak estimate,
the sample becomes a lower bound unless the windows cover the peak.
This also applies to a single request. A higher observed sample can disprove
a proposed fit but cannot by itself prove it. An unknown multi-step peak stays
unknown. Use zero only for genuine zero measurements. Nonempty work cannot
claim zero required RPM or TPM. Omit unknown estimates.

For Batch, queue capacity normally covers the larger of the total input and
`queuedInputTokens`. When only one independent part is submitted, declare
`queueScope: "partition"` and give its positive `queuedInputTokens`.
Account for all other in-flight work when calculating remaining capacity.
A single indivisible call (`singleRequest: true`) cannot reserve fewer
queued tokens than its input by calling it a partition. For an aggregate
use `singleRequest: false`. A per-call limit or long-input price cannot be
deduced just by dividing the aggregate evenly.
For a closer input count, use [request-level counting](extended-workflows.md#request-level-input-token-counts)
on the prepared Responses request and its stable prefix. Check the count
receipt before using it as a forecast input. Keep output headroom separate.
Provide a current matching `pricing` object with `model`, `mode`,
`currency`, `source`, `checkedAt` and `perMillion` rates
(`input`, `cachedInput`, `cacheWrite30m`, `cacheWrite12h`, `output`).
Forecast a split with `cacheWriteTokensDetails: {ttl30mTokens,ttl12hTokens}`.
The legacy aggregate forecast can use a single `cacheWrite` rate.
Use the rates and cache semantics of the actual model and mode. Unknown or
incompatible numbers remain unknown. Optional `usage` accepts Responses
token counts including the native nested TTL breakdown. Use rates applicable
to the context size of the request. Missing rates or an unresolved write
breakdown leave the observed cost unknown. A calendar date is accepted for
rate calculations. A zoned `checkedAt` and a
`validUntil` describing the observed price window enable `pricingEvidence.fresh`.
Amounts always use the supplied rates.
If a monetary total falls outside the representable range, that field is
`null` and its name appears in `outOfRange`. Benchmark cost and integer
totals use the same convention. Missing metrics remain `null` without that flag.
The token subtotal excludes separately charged tools. Check actual billed
amounts in the appropriate organization.

Optional `capacity` accepts `tpm`/`tpmUsed`, `rpm`/`rpmUsed` and
`sharedQueueInputTokens`/`sharedQueueUsed`. Each check reports `numericalFit`
from the supplied counters and demand. It also reports `fitsEstimate` when
the capacity evidence applies to the requested scope and is current.
Supply `scope` with `organization`, `project` and optional `limitGroup`.
Match those values in `capacity`, use `project:null` on both sides for an
explicit organization-wide limit, and match `capacity.mode` to `mode`.
Check that `sourceMethod` agrees with `sourceAction`. A shared scope cannot
repair a contradictory method. Confirm the originating operation first.
Supply `capacity.model` matching `model` when no shared group is selected.
Include a `source`, the actual observation time `checkedAt`, and a
`validUntil` based on the corresponding reset or validity window. Use
timestamps with a time zone. Optional `sourceAction` and `sourceMethod`
identify the request that produced the evidence. Manual observations can omit
both. For a direct non-Batch `responses.create` or `Responses` observation use
POST. Other requests, including reads, cancellations and file operations, need
`capacity.scopeConfirmed: true` and independent evidence of the same quota.
Unknown actions, unsupported methods and Admin metrics cannot establish it. Missing, stale, future-dated, or differently scoped evidence leaves
`fitsEstimate` unknown. This comparison is advisory and uses the supplied
counters, including other active work. Queued input capacity is independent of
TPM and RPM. Account for the documented shared queue where it applies to Batch
and Background.

**A forecast is advisory.** An underestimate must never become a spend cap,
output or reasoning cap, or local timeout on the submitted task. Allow
meaningful completion headroom, including tool use and variance in reasoning.
If an independently configured provider or user limit would make completion
unlikely, surface it before submission and agree on a viable scope, route
or actual limit. Apply the user's explicit limit as instructed. Keep
foreground, Background and Batch execution independent of this calculator.

[API pricing](https://developers.openai.com/api/docs/pricing) ·
[Rate limits](https://developers.openai.com/api/docs/guides/rate-limits) ·
[Background](https://developers.openai.com/api/docs/guides/background)

### Context headroom

Pass optional `context: {windowTokens, usesTools, additionalInputTokens,
outputAllowanceTokens, headroomTokens, partitioning}` with a forecast. Use the current model
and route's documented or independently verified context window. Set
`forecast.inputTokens` to the opening request count including tools and any
already retained history. Count only expected future input, such as added tool
results and working turns, in `additionalInputTokens`.
`outputAllowanceTokens` can reserve more than the forecasted output. Include
reasoning in the planned output once. For an unrestricted deep audit, the
model's documented output ceiling is a useful allowance when completion length
is unknown.

The estimator reserves an additional 8% of the window for a single call, or
15% with `usesTools:true` or `forecast.multiStep:true`. Supply `headroomTokens`
when actual request structure or observations warrant a different margin. The
result gives the initial input target and remaining context. Set `partitioning`
to `independent-parts` when pieces can be assessed separately, or to
`single-context` when the decision requires the material together. The
default `undecided` leaves that assessment open. If the estimate exceeds the
window, the respective state is `split-or-replan`, `replan-single-context` or
`replan-required`. A fit is an estimate, since later input may differ.
The context allowance is separate from cost, TPM and queued-input counters.
It never changes the request, enables truncation or sets a generation cap.
When a terminal receipt reports `context_length_exceeded`, collect its available
output and replan the remaining work. Recount each submission and verify the
synthesis if splitting is appropriate. [Decide whether the work can be split](delegation.md#decide-whether-the-work-can-be-split) ·
[OpenAI context windows](https://developers.openai.com/api/docs/guides/conversation-state#managing-the-context-window)

<a id="optional-read-only-mcp"></a>

## Read-only MCP

Result inventory counts Unicode code points. A `contains` filter accepts up
to 128, and a permitted result name can have up to 176 before its extension
(`.json`, `.jsonl`, `.txt`, `.md`). The filesystem may impose tighter limits.

By default MCP workbench operations read local inputs. A server using the default update policy can independently check for updates. For offline diagnostics set `LEGATUS_UPDATE_MODE=manual` before starting the process. A quiet console alone does not establish offline operation.

The stdio MCP server ships with Legatus. Register it as `legatus-mcp` during standard Codex setup
using the Node executable and an absolute path to `openai-workbench-mcp.mjs` in
the installed skill. Its positional arguments accept optional absolute paths for
the checkpoint directory, result directory and PowerShell executable. An empty
directory argument leaves that tool disabled.
On Windows the server prefers `Program Files/PowerShell/7` and then checks
`PATH`. On Linux and macOS it checks `PATH` for `pwsh`. An explicit absolute
executable path takes precedence. If PowerShell is unavailable, the job tool
reports the missing dependency while the other configured tools still work.
Windows can use 8.3 paths or alternate casing for the same directory.
Legatus resolves the configured location on startup and checks the directory
identity again during pagination. Keep the private task directory separate
and free of links and junctions. For `list_results`, a Windows PowerShell
timestamp timeout (`timestamp_timeout` after 30 seconds) or an invalid
observation (`timestamp_unverified`) requires checking that helper and
starting a fresh scan. Neither establishes that the directory is empty.

For a full setup, install a supported PowerShell version and use two dedicated
directories for data you want the MCP client to read. The commands below start
in the installed skill directory.

```powershell
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$mcp = Join-Path $PWD.Path 'scripts/openai-workbench-mcp.mjs'
. ./scripts/OpenAiPlatform.ps1
$state = Get-LegatusStateRoot
$jobs = (New-LegatusStateDirectory (Join-Path $state 'mcp/checkpoints')).FullName
$results = (New-LegatusStateDirectory (Join-Path $state 'mcp/results')).FullName
codex mcp add legatus-mcp -- $node $mcp $jobs $results
```

```sh
state="${LEGATUS_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/legatus}"
if [ "$(uname -s)" = Darwin ] && [ -z "${LEGATUS_STATE_DIR:-}" ]; then
  state="$HOME/Library/Application Support/Legatus"
fi
(umask 077; mkdir -p "$state/mcp/checkpoints" "$state/mcp/results") &&
  codex mcp add legatus-mcp -- "$(command -v node)" "$PWD/scripts/openai-workbench-mcp.mjs" \
    "$state/mcp/checkpoints" "$state/mcp/results"
```

Omit both directory arguments for action discovery alone. To verify the full
registration, check `codex mcp list` and start a new Codex session to load the
server. After an update, finish or reconcile work on the old connection and
reconnect using the same registration. Compare `catalogueRevision` from a
`find_action` call with the local catalogue. In a checkout with the SDK
installed, run `node scripts/openai-agents.mjs catalog`. For an installation
using the versioned PowerShell runtime, run
`pwsh -NoProfile -File scripts/openai-agents.ps1 catalog` from the installed
skill directory. The MCP handshake reports the Legatus release in
`serverInfo.version`, matching the GitHub tag without the `v` prefix.
`find_action` reports the same version and a separate `catalogueRevision`
fingerprint for the SDK action catalogue. The catalogue comparison is local. For offline qualification, disable passive update checks for the CLI and the server processes as described above.
An older server may omit the discovery fields. Save checkpoints and results you want
the MCP tools to read in the corresponding directory.

The offline `review_funding` tool checks [sanitized panel observations](funding.md#review-a-developers-panel)
and prospective read capabilities. Panel access belongs to the host.
The server also offers `find_action` and `update_status` (cached maintenance diagnostics), `list_jobs` when a checkpoint directory is configured,
and `list_results` and `read_result` when a result directory is configured. For older jobs pass
the returned `nextCursor` to `list_jobs` while `hasMore` is true.
Use `.jsonl` for new checkpoints. Within the selected directory, the inventory
also recognizes older journals with other names when their records carry a Legatus operation.
A recognized journal may have a diagnostic and no trusted recovery action.
The optional `resourceId` filter compares `acceptedResourceId` on the
current page. A root session can have a different `next.id` for a turn.
Continue past `unverified-on-page` while `hasMore` is true. Do not infer a
remote failure from a missing local match. If the checkpoint source changes,
restart without a cursor. For `checkpoint_scan_invalid` or a scan timeout,
inspect the directory and run `openai-jobs.ps1` directly before retrying.
MCP rejects missing, repeated or out-of-directory checkpoint paths on a page,
a contradictory error or scan result, and a cursor that fails to advance.
Pass the original directory to the reader. Each interface has its own cursor
format, so start without a cursor when switching between them.

With MCP 2025-11-25 the task returned for a local checkpoint scan or
an enabled remote read includes `_meta.io.modelcontextprotocol/related-task`
with the same task ID as the creation result and `tasks/result`.
`tasks/get` can be used while a result request is waiting. The server
keeps up to 24 local tasks, two working at a time. Avoid more than 32
pending result requests. Keep the provider ID for reconnection.
[Task association rules](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks#associating-task-related-messages)

When `scan.state` is `budget-limited`, even an empty page can have a continuation.
Check the process exit, the JSON-RPC response and the tool's `isError` before
reading `jobs`. Keep the same filters and follow `nextCursor` until `hasMore`
is false. Stop and report an incomplete inventory if a cursor repeats, the source
changes, or the tool fails. A local timeout says nothing about a remote job.
In slow or emulated environments, run the direct PowerShell reader with `-Page`
and follow its own cursors. The shell's startup time is part of the MCP deadline.

A cursor belongs to the configured checkpoint directory instance. Restart
without a cursor after replacing the directory or updating an older client.
New or modified checkpoints may appear ahead of the cursor. Restart the listing to see them. Both CLI discovery
and `find_action` accept a nonblank query up to 512 Unicode code points.
For a constrained mutation, discovery can ask for clarification. An exact
action name shows its contract. Use the provider documentation to check
preservation constraints before execution. Choose dedicated
directories that hold only outputs you want the MCP client to be able to
read and whose writers you trust. Use ordinary filesystem permissions to
enforce this boundary. Result access is one regular UTF-8 file by basename up
to 32 KiB. Supported extensions are `.json`, `.jsonl`, `.txt`, and `.md`.
Unicode and spaces are supported. A refused result read can return a structured
code such as `file_not_found`, `file_too_large` with `limitBytes`, or
`invalid_utf8`. To read larger evidence in MCP, pass `offset: 0`, then pass the
returned `nextOffset` and `fileVersion` with the same basename. Each page ends at a
UTF-8 character boundary and reports `hasMore`. When a file changes, start again.
Use `list_results` to look up basenames, modification times and byte counts first.
Supply `name` for metadata on a specific basename. Optional `contains` filters
by a case-sensitive substring. `modifiedAfter` accepts a date-time with a zone
and up to nanosecond precision. Reuse the full returned `modifiedAt`.
The comparison is strict. Optionally pair it with `modifiedAfterName` to
include later filenames at the same instant. This tie-breaker does not turn a
filename scan into a chronological feed. Keep the same filters and
pass `nextAfter` as `after` to continue in filename order. For a large scan, pass
the returned `nextCursor` as `cursor` without repeating the original filters.
This also applies to scans with unreadable entries. A final null continuation
with incomplete coverage requires review. Windows checks native UTC file
times in batches, including dates outside the usual Unix range. Large
Windows pages may retain a cursor even after the directory was scanned.
Continue even if that segment has no matches. When no cursor is present
and `hasMore` is true, follow `nextAfter` even on a complete scan. A missing
or repeated continuation leaves coverage incomplete. Refresh metadata with
an exact lookup before relying on it. Each segment is sorted separately.
Cursors belong to the current MCP process and expire after two minutes of
inactivity. Restart the scan if its directory changes. `hasMore` can include
unscanned entries. This operation reports metadata without reading file contents.
Use CLI or file tools when the entire file is needed in one read. The default tools need no API key.
[Opt-in recovery](continuity.md#recover-by-id) adds a project-scoped API read
and saves terminal results on disk. Use the launchers to submit API work.

### Count a local input

Run `node scripts/openai-workbench.mjs tokens.local o200k_base README.md`.
Choose the actual encoding for your model. [Selection and limits](dependencies.md#count-local-text)
cover the OpenAI tiktoken path, the required gpt-tokenizer backup,
the independent CLI counter and the distinction from a full API request.

### Select an MCP protocol

The local `legatus-mcp` server is independent of the OpenAI Docs MCP
reference service and remote MCP servers exposed to a model. Local reads
are the default. The opt-in recovery tool can read selected remote IDs and
write a private local file. It cannot start a job. A client reading a file
or checking an ID still needs to verify that the result belongs to its task.

**Per request.** For MCP `2026-07-28` send metadata on each request,
including the first call. For instance, send the following JSON as **one
line** on stdio. The result carries `resultType: "complete"` and server
identity in `_meta`. Inspect `supportedVersions` and `capabilities`, then
call `tools/list` with the same per-request metadata. You can also start
directly with `tools/list`. No `initialize` step is needed on this route.
On this protocol `server/discover` and `tools/list` return `ttlMs: 0`
and `cacheScope: "private"`. Discover again for the current client.
Do not reuse tool rights across sessions or send a legacy `ping` here.
Read `update_status` on the connection that will do the work.
[Run both client generations](releases.md#exercise-the-packaged-interfaces)
when changing protocol behavior.

```json
{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}
```

**Legacy connections.** Use `initialize` with `protocolVersion`,
`clientInfo` and `capabilities` for `2024-11-05`, `2025-03-26`,
`2025-06-18` or `2025-11-25`. Read the selected version before sending
`notifications/initialized`. A newer requested version on this path can
select `2025-11-25`. The two oldest versions accept batches of up to 32
entries. The tool list is a single page. Unsupported per-request versions
return `-32022` with the requested and supported values. Missing required
capabilities return `-32021`. Do not rely on a client automatically falling
back to legacy initialization.

**Optional persistent Tasks.** Configure checkpoints and point
`LEGATUS_MCP_TASK_DIR` to an existing absolute private directory, separate
from both the checkpoint and result trees. Use its physical path. Use mode
0700 on Unix or an equivalent private ACL on Windows. Dedicate the directory
to one trust boundary. A client's declared name cannot authenticate it.

When advertised by `server/discover`, include
`{"extensions":{"io.modelcontextprotocol/tasks":{}}}` in the client
capabilities on each participating request. `list_jobs` can now yield
`resultType: "task"`. Poll `tasks/get` with its `taskId`, observing
`pollIntervalMs`. The terminal response includes the tool result or task
error. Check the tool's `isError` too. `tasks/cancel` applies to a local
read. The server requests no further input. Omit the extension for an
inline read. The legacy `task` parameter and `tasks/result` belong to the
older protocol.

The modern server allows two active reads per process. A task is readable
for two minutes from creation across restarts with the same directories.
Expired records are collected by the running server or on next startup.
Store accepted provider IDs independently. A cursor from a prior process
can expire before the next page. Start a new inventory if necessary.
[Connection and recovery tests](../scripts/tests/mcp-modern.test.mjs)

When capturing a direct PowerShell child as UTF-8 on Windows, set its console
encoding before running a launcher or inventory. The default follows the
child console. MCP configures its own child for UTF-8.

```powershell
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
& $jobs $jobDirectory -WithNext
```

Ask for “list local jobs” or “recover a local checkpoint” to find the offline
inventory route and its requirements. Use its suggested follow-up to choose
a remote read when you need current server state or the stored result.
Use “file metadata”, “file content” or “list files” to distinguish object
details, a download and a page of results. For remote work, name the API
resource, such as a Batch or an Agents session. For the local inventory use
“list local jobs”. A generic “list jobs” needs one of those scopes.

## Optional paired Responses WebSocket pilot

```powershell
& $api responses.pilot -Request @{ model = $model; turns = 2 } -TimeoutSeconds 120 -CheckpointPath $newPilotReceipt
```

This is a metered experiment with built-in synthetic prompts, two to five
turns per arm and a deliberate 256-output-token limit per turn for the tiny
expected response. The bound includes reasoning and applies only to the
pilot. The request takes `model`, optional `turns` and `order`. Local options
are `checkpointPath`, `projectHint` and `timeoutSeconds` (1–3600).
Choose an appropriate model. An incomplete turn is a failed trial,
and its partial evidence remains visible. By default the pilot uses `store=false`,
the standard service tier, no tools and one WebSocket. HTTP/SSE sends
full replayable context. The WebSocket uses the same connection and last
confirmed response ID with each new input. A lost connection or unknown
result stops that run. Examine the checkpoint before considering a fresh
trial. Reversing order with `order = 'websocket-first'` helps check warmup.

Both catalog and discovery mark the pilot as starting metered remote work.
Trials are synchronous. If approved, set `request.recoveryProject` to a
project ID to **enable storage on both arms** and measure a bounded read
after a WebSocket disconnect. Inspect the recovery time, expected-answer
check and separate trial status. Unknown IDs cannot be recovered this way.
The recovery check never resubmits. Check `transportComparable`
separately from `comparisonAvailable`. Inspect `reportedModel` and `modelState`
on each turn before treating the paths as equivalent. Reused response IDs and
a contradictory parent ID stop the pilot. Require a complete HTTP 200
stream without a byte range. Compare `tierState`, `storageState` and
`comparisonBasis`. Matching outputs with missing service settings can
still give a `requested-only` comparison, even if only one arm omitted
the tier. A comparison of response caches also checks explicitly reported
sampling and output limits across the runs. Conflicting settings prevent
that comparison. `pricingVerified` remains false. Compare application JSON
bytes, local latency including connection setup, matched outputs and
API-reported token counts. A turn with contradictory counts reports
`usageVerification` and contributes no token measurements.
Application bytes exclude transport framing and compression. See the
response usage and actual billing before attributing savings. The regular
Responses launcher retains its existing transport.
[Responses WebSocket guide](https://developers.openai.com/api/docs/guides/websocket-mode)

For expired Batch jobs, check artifactVerification and artifactsCollected.
The collection flag requires matching counts and successful local downloads.
An expired job still needs review. Use the local batch.plan route to compare
all original request IDs before producing a file of explicitly expired requests.
A successful HTTP request and the model's completion status have separate evidence.
In buffered Responses results, read the status, `receipt.responseCompletion`
and `receipt.responseOutputKinds` before treating HTTP success as usable output.
The kinds distinguish text, structured output, tool calls, refusal and empty
results. `tool-call` means the client still has work to consider. Approval,
failed, pending and unverified tools require inspection even alongside text.
Buffered PowerShell preserves the output kinds in new checkpoints. It keeps
images unverified for the Node image validator. Older receipts may have no
such evidence. Inspect stored output for the original ID before retrying.
Batch recovery checks input, output and error file roles, returned storage
choices and response identities. A recovered line is never a new submission.
The SDK's
`receipt.modelIdentity` compares requested and reported identifiers. A different
identifier can be a resolved alias, so compare it with the requested pin when
exact model identity matters.

### Verifying a resumable local stream

Write the Responses events and checkpoint as distinct files in the same
directory. The checkpoint records the digest and length of the synchronized
journal prefix. Inventory reports the last recorded sequence separately
from a resume cursor whose prefix it could verify. For large prefixes or
older receipts without a digest, check the original journal separately
before passing a cursor. Incomplete HTTP acknowledgements or contradictory
storage metadata leave a response or delegation attempt pending review.
A conflict between an explicit SSE event name and its JSON type stops the
stream with both values in `streamTypeConflict`. Reconcile text, refusals,
observed tool identities and citations across typed events, completed parts
and items, and the terminal output. Raw events are provider observations. Check
`responseOutputVerification` and the final `outcome` before advancing a job.
The checkpoint carries the same final verdict and preserves the observed
server outcome separately when they differ.

## Interpret uncertain results

Discovery handles exact action names, selected Czech and English phrases and
common prohibitions. For example, `files.list, nikoliv files.delete` can
suggest listing only. A recognized request to explain an operation instead
points to the catalog. Treat a suggested action as a search result. Confirm the
intent and scope separately, especially with quotations or multiple commands.
A result listing with unreadable names is incomplete. On Unix an invalid UTF-8
name is skipped to avoid aliasing a real name containing U+FFFD. On Windows,
suspicious timestamps get a bounded native check before date filtering.

Review `planningWarnings` even with a valid forecast. Decimal rates are added
before rounding the displayed cost. A method alone cannot establish the
operation that measured a limit. A numeric fit with stale pricing or unconfirmed
capacity is useful for simulation only. The benchmark checks the presence of
evidence references and mechanical agreement. Inspect the cited evidence
separately before trusting the findings.

For legacy Completions, expect one group of choices per prompt. A flat token
array represents one prompt. For two prompts and n = 2, four choices are
required. Review missing trace identifiers separately from returned content.
For a selective retry inspect `invalidRetryReasons`, check the original upload,
input bytes, terminal receipt and error file together, and resolve conflicts
before preparing a file. Submission remains a separate decision.
Older receipts may lack optional transfer metadata. An explicit unknown
transfer status or an unverified download needs reconciliation. A terminal
Batch state such as `expired` describes the job, not the download.

## Planning with model and price observations

For `estimate` supply `modelObservation` with the exact `id` and
`shutdown_date` from a model read. Add a zoned `expectedFinish` to assess
overlap. A missing date field is unknown. An explicit null means no date was
announced in that observation. A calendar date does not specify the hour of
shutdown. Recheck availability, access, credit eligibility and pricing
before moving a queued or recovered job. No model is silently substituted.
`modelLifecycle.retirementEvidence` separates the bundled date from a
public observation and its age. A failed refresh, future timestamp,
older observation predating the bundled notice or entry at least 48 hours
old cannot replace the bundled schedule. Check both dates on a conflict.
Plan against the earlier credible warning and confirm the current schedule
before starting work.

For the covered GPT-6 models and GPT-5.6 Sol, Terra and Luna, a single
request above 272,000 input tokens uses the long rate for the entire call.
Count cache hits toward the threshold. Include matching rates for cached
reads, cache writes and output. Supply `pricing.longPerMillion` alongside
`pricing.perMillion`. Missing rates for a used component leave the cost
unknown. Check [current prices](https://developers.openai.com/api/docs/pricing).
For an additional model with two schedules supply `pricing.longThresholdTokens`
and both rate cards. The threshold is fixed for the built-in families.

To total independent calls, pass one object with a `requests` array of
complete single-call plans. An incomplete price or mixed currency leaves the
total unknown. A Batch aggregate above the threshold also needs that breakdown.
For a Batch, set `forecast.singleRequest` to true only for an individual item.
For a multi-step forecast set `forecast.multiStep` and split it into calls
before relying on a long-input estimate.

With `background: true`, `background_options.completion_window` may be
`soonest` at normal rates. Eligible Standard work with explicit
`service_tier: "default"` can use `2h` or `8h` at factors of 0.7 or 0.6
on model tokens. Set `pricing.discountIncluded` to true for already discounted
rates. With `auto` or an omitted tier, a deferred estimate remains unknown.
Check the tier in the actual response. Refresh an Ultrafast price observation
for GPT-6.2 Astra or Sol if execution can cross the March 2027 change.
File, sandbox and other tool charges remain separate.

Inspect `unusedFields` and `planningWarnings`. Supported snake_case
capacity and forecast fields map to their camelCase equivalents. Conflicting
values are rejected. For observed capacity use the concrete source action
and method. An arithmetic fit does not override a spending or funding block.

For a Batch preview set `preview` to true in the plan JSON and omit
`retryPath`. Extra CLI options and misspelled plan keys are rejected.
For recovery trust only a contiguous, identified, verified journal prefix.
A recorded cursor can survive in the receipt even when it is unsafe to resume.
Restart pagination after changing the directory or filters, replacing the
directory, changing the last entry on a page, or upgrading from an earlier
cursor format. A newer arrival can appear before the cursor. Finish the
current scan and refresh the first page to see it. Unix paging requires
a stable device and inode. Windows uses the folder path and creation time.
These checks detect ordinary replacement, not a filesystem snapshot.

For a benchmark include a locator per supported finding, such as a file
and line, artifact digest or document anchor. Inspect `samples[].references`.
Scoring checks the supplied location and finding ID. It does not retrieve the
location or prove the claim. Use stable, distinct case and profile names.
