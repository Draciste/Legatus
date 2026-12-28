# Managed Agents API

Choose this route for remote multi-step work with durable session state. Use
Responses for workflows the caller orchestrates. Check current access,
pricing, data controls, and limits for the selected project and environment.
Hosted sandboxes are billed separately. Apply the skill's model selection,
token budgets, and load balancing.
Inspect observed usage by turn, including cached input and agent tooling.
Managed instructions and tool steps can dominate the cost of a short prompt.
Session state is retained by the service according to the current Agents API
data controls. Check residency and retention for the task.

## Start and inspect

~~~powershell
$agents = (Resolve-Path ./scripts/openai-agents.ps1).Path
& $agents doctor
& $agents catalog | ConvertFrom-Json -AsHashtable
$body = @{
    agent = @{ model = $model; reasoning = @{ effort = $effort } }
    environment = @{ type = 'none' }
    input = $task
    metadata = @{ job_ref = $jobRef }
}
$started = & $agents sessions.create -Request $body -CheckpointPath $newCheckpoint |
    ConvertFrom-Json -AsHashtable
$sid = $started.data.id
& $agents sessions.retrieve -Id $sid
& $agents sessions.turns.list -Id $sid -Request @{ limit = 10 }
& $agents sessions.items.list -Id $sid -Request @{ limit = 50; order = 'asc' }
~~~

Choose one input. Use `-Request` for a PowerShell dictionary, `-Json` for a
JSON object, or `-RequestPath` for a local UTF-8 JSON file. Review the catalogue
for local requirements. `required` can include path and body fields. For actions
with examples, `bodyRequired` lists fields to put in the request, `schemaSource`
names the SDK version checked and `launcherSupplies` identifies separate inputs
such as `file` from `inputFile`. `exampleRequest` illustrates the shape. Replace
sample values before use. `schemaCoverage` is partial, especially for alternative
and conditional fields. The request and stable instructions have separate
16 MiB and 1 MiB input limits. The launcher also checks the complete 36 MiB
UTF-8 invocation envelope before starting the SDK. JSON escaping can make
an individual input within its limit exceed the envelope budget. The default response includes API data and a
receipt with IDs, HTTP status, and available rate-limit headers. List operations
return one page. Supply the documented next cursor when needed. When the API
flags more results but supplies no cursor, `receipt.pagination.state` is
`cursor-unavailable`. The observed page remains available. The launcher
uses the selected project credential with the official API host. A full run needs
agents read/write and responses write.

For an OpenAI-hosted workspace, choose `environment.type = 'openai_hosted'`
and the size, network access, and inputs for the task. Use `files.create`
with `-InputFile` for an explicit upload. Supply the documented purpose,
such as `@{ purpose = 'user_data' }` in `-Request`. Attach inline inputs
or Files API IDs through `environment.files`. Ask the agent to publish
wanted outputs under `/workspace/outputs`. Match artifacts to the completed
turn and expected path before downloading.
For joined selection and verification use
[session files](resources.md#session-files). For cross-turn usage, notes
and history see [trace review](resources.md#traces-turns-and-stores).

~~~powershell
& $agents sessions.artifacts.list -Id $sid -Request @{ limit = 50 }
& $agents sessions.artifacts.content -Id $artifactId -Request @{ session_id = $sid } -OutputFile $newLocalPath
~~~

## Optional session spend limits

For an explicitly requested session budget, set `spend_control = @{ limit = 250 }`
on `sessions.create` or `sessions.update` to request USD 2.50. Use positive whole
USD cents. Omit the field to keep the existing update behavior. A null control
or null limit explicitly removes the limit. Previously recorded spend remains.

Inspect `receipt.sessionBudget` after create, update, or retrieve. It reports
the requested and acknowledged limit, plus the provider's best-effort
consumption in whole cents when available. Unconfirmed or mismatched limits
are visible even if the API returned a session ID. A
`agent.session.budget_reached` event means the session paused. Retrieve the
original session and decide whether to raise the budget or stop. Estimates
remain advisory. Limits do not replace the charges recorded by the provider.
[Agents API sessions](https://developers.openai.com/api/reference/resources/beta/subresources/agents/subresources/sessions)

## Optional Daybreak

For an approved defensive review, first verify the API access:

1. Open the API organization approved by OpenAI for the required Daybreak
   program. The existing organization can be used if it has that approval.
2. Select a named non-default project. Inspect `admin.projects.retrieve`
   where authorized. Check `access_programs.cyber`, including the possibility
   of `organization_managed`. Verify inherited access with the organization
   owner. Where a project-level selection is needed, the owner enables the
   approved level in **Project settings → General → Daybreak model access**
   and grants the intended users access.
3. Use a project key. Check any model-specific approval, including
   GPT‑6.2 Cyber in addition to the applicable Daybreak Red program.
   ChatGPT or Codex access and visibility in a model list are separate signals.

See [API project setup](https://help.openai.com/en/articles/20001531-openai-daybreak-set-up-access-for-your-team).
Codex Daybreak or Defense Factory scanner access and scanner credits are
separate from a Responses or Agents API request made through Legatus.
For `sessions.create`, use the root `access_programs.cyber` field. The
[Daybreak matrix](https://developers.openai.com/api/docs/guides/daybreak)
is authoritative for supported combinations. `doctor` and `catalog` describe
local request support. `ProjectHint` is a caller-supplied label.

The simplest audit of a supplied diff uses an inline agent, no execution
environment, and no external tools. Select the eligible model and program
before constructing the request.

~~~powershell
$body = @{
    agent = @{ model = $approvedModel; tools = @() }
    environment = @{ type = 'none' }
    access_programs = @{ cyber = $approvedProgram }
    input = $selectedReviewInput
    stream = $true
}
& $agents sessions.create -Request $body -CheckpointPath $newCheckpoint
~~~

The launcher generates an opaque `metadata.job_ref` when absent and records it
as `jobRef`. The checkpoint's `inputSha256` covers the UTF-8 JSON of the submitted
`input` field. Treat request correlation, HTTP acceptance, provider-reported
configuration and exact root-turn completion as separate observations. For
`configurationState=unconfirmed` the provider result has not established the
effective program. A reported mismatch leaves the original run identifiable.

Recover a known session with `sessions.retrieve` and its recorded root turn
with `sessions.turns.retrieve -Id $turnId -Request @{ session_id = $sid }`.
Use `sessions.turns.items.list` to read saved items for that turn. If no session
ID was recorded, match `metadata.job_ref` with `sessions.list` in the original
project. Ambiguous results need reconciliation. An `idle` session alone does
not establish the outcome of its preceding turn.

The receipt preserves distinct configuration and access errors, quota,
permissions and inconclusive transport. A provider cyber-policy or structured
refusal is retained as the original outcome. Choose an eligible Daybreak model
and program before sending authorized work.
[Error codes](https://developers.openai.com/api/docs/guides/daybreak#handle-errors)

For a single analysis without a managed session, the SDK path
`responses.create` accepts the same explicit field on a standalone request.
Use the session-level field on `sessions.create` or `sessions.update`. On
update it applies to subsequent turns. Omit the field to retain the current
selection. Send `null` to restore the model default and inspect the returned
configuration. If the provider omits that observation, the reset remains
unconfirmed as a configuration result. Existing turns can keep their prior
model, effort and service tier. Updating tools replaces their full list.
The provider's request matrix governs model compatibility. For example,
GPT‑6.3 Astra and GPT‑6.2 Astra/Sol require an approved Red project while the request field
uses `daybreak_blue` for the documented configuration. Provider tracing
and managed session retention apply.
[Agents configuration](https://developers.openai.com/api/docs/guides/agents-api/configuration#use-daybreak-in-a-session) ·
[Tracing](https://developers.openai.com/api/docs/guides/agents-api/tracing)

## Watch, continue and recover

Set `stream = $true` in a create request for live events. Use
`sessions.events.stream -Id $sid` to attach to a known session. Output is
JSONL with receipt, event, and result or error records. Enable
`-StopOnTurn` to wait for an identified main turn. Add `-TurnId` to
select a specific turn, including a child. A passive watcher reports
`lastTerminalTurn` separately from whether watching reached an identified
end condition. Child and unattributed events remain available. A local
timeout or closed stream can leave remote work running. Check a terminal
turn event or retrieve the turn and its saved items.

`sessions.events.create` requires an `events` array.
The idempotency key is a local option. The service acknowledges input
acceptance with an empty HTTP 202 response. Check `receipt.eventAcceptance`
for the validated acknowledgement. An unexpected status or body leaves the
effect unconfirmed. Inspect the existing session before replaying the event.
Explicit stream or environment failure is reported separately from ordinary
watcher EOF. Retrieve the session's current `required_actions` if it
needs a function result, an approval response, or an environment connection.
When an explicitly requested event file fails to save or close, the launcher
reports `observedEventsSaved=false` and exits nonzero. A confirmed turn and
its identity stay in the result for same-session recovery.

To continue or steer, send a message with an idempotency key for that logical
submission. Start a stream beforehand if early events matter.

~~~powershell
$message = @{
    events = @(@{
        type = 'agent.session.input.message'
        input = @(@{
            role = 'user'
            content = @(@{ type = 'input_text'; text = $followUp })
        })
    })
}
& $agents sessions.events.create -Id $sid -Request $message -IdempotencyKey $submissionKey -CheckpointPath $newMessageCheckpoint
~~~

Store the session ID and use a new checkpoint path per attempt when recovery
matters. The local JSONL checkpoint flushes dispatch and identity evidence.
A `dispatch_pending` row records intent. If a timeout occurs during that
flush, check the last row. A final `not-attempted` with
`timeoutPhase=before-api-dispatch` confirms no call to the API for this
operation. A pending row alone cannot prove this. For `attempted` without
confirmation, reconcile the existing request before submitting another write.
Keep the message and its original submission key together. After an uncertain
result, inspect session state, turns, items, and pending actions in the same
project. For a create with no ID, look for the unique job marker in the project
session list. Replay identical input only after reconciliation, using the same
session and original submission key. The SDK's automatic retries are disabled.

Send an `agent.session.input.cancel` event to stop the current turn when
appropriate, then verify the outcome. Save needed outputs before explicitly
deleting the session and unneeded input files. Physical cleanup can continue
after the deletion acknowledgement.

## Additional operations

The catalogue covers saved agents, sessions, events, items, turns, subagents,
traces, artifacts, environments, environment files and templates, automations,
vaults and credentials, and Files API transfers. Select tools, schedules,
callbacks, and approval modes according to the task. Vaults and credentials
require additional project permissions.

`environments.files.list` returns one verified page for the specified
environment. The optional `path` scopes it to an absolute workspace
directory. Pass `receipt.pagination.nextPage` as `page` with the same
directory and ordering. A valid page without a usable continuation is
preserved and marked `cursor-stalled` or `cursor-unavailable`. Batch callers
should also track already seen cursors to detect longer cycles.
ID-cursor lists use `receipt.pagination.nextPage` as `after`. When the last
item has no usable ID and more items are reported, keep the existing page and
treat the continuation as unavailable.

For a self-hosted session, provision the selected isolated environment with
the official executor and a separate restricted environment key. Pass the
returned environment ID and URL to that executor. The local launcher handles
the application side of the Agents API.

- [Quickstart](https://developers.openai.com/api/docs/guides/agents-api/quickstart)
- [Sessions and recovery](https://developers.openai.com/api/docs/guides/agents-api/sessions/manage)
- [Files and artifacts](https://developers.openai.com/api/docs/guides/agents-api/environments/files)
- [Self-hosted executor](https://developers.openai.com/api/docs/guides/agents-api/environments/self-hosted)
- [TypeScript API reference](https://developers.openai.com/api/reference/typescript/resources/beta/subresources/agents)

## Session acceptance and use

Read [the result decision table](api-workflows.md#decide-what-to-use) before
starting a turn. A created session can still report an unconfirmed program or
budget. Compare `sessionBudget.verification` and `consumptionState` separately.
`not-reported` is unknown spend. `invalid` or `over-limit` requires review.
A stream keeps the first such warning in `sessionBudgetReview` even when
a later event reports a valid balance. Inspect the event trail and recorded
spend before resuming the session. A passing evaluation cannot clear it.
In `sessions.create`, compare `agentConfiguration.scope` and `state` too.
For inline requests, `inline-execution` checks requested execution settings
such as the model and environment when reported. Omitted values remain
unverified. A later clean event cannot erase a contradictory acknowledgement.
Review the original configuration before using the result or resubmitting.
An incomplete Admin cost row can set `adminMetricVerification` to `unverified`.
Do not count missing cost or currency as zero.

## Runtime maintenance

The launcher uses Node.js and the pinned official SDK. The package manifests
live in `scripts/agents-sdk`. Examples use the checkout root. For Node without
PowerShell, use the [portable entry](../README.md#call-and-recover). Follow the
[runtime maintenance guide](runtime-maintenance.md) to install, qualify,
activate or roll back a candidate. Doctor checks the local contract. A
session list can verify actual project access.

## Outcomes and environments

An optional [outcome](https://developers.openai.com/api/docs/guides/agents-api/sessions/outcomes)
adds an evaluator. Put the evidence it needs in the shared workspace. Include
criteria such as checking a failing fixture, the repaired case and a nearby
valid case. Select the evaluator, budget and iteration limit deliberately.
Example entry for the session's `events` array:

~~~json
{"type":"agent.session.input.set_outcome","outcome":{"model":"gpt-6-astra","input":"Check the saved report and both test logs. Identify any missing evidence.","max_iterations":2}}
~~~

One iteration evaluates once. Two allow a revision. The local range is
1–10. Inspect `receipt.evaluation`. A completed main turn may still await
evaluation. With a matching goal a `pass` calls for artifact inspection.
A final `needs_revision` is unsatisfied. Missing, interrupted, cleared or
failed evaluation evidence cannot establish success. Do not assign a late
verdict to another turn or a replacement goal. Check that the turn and goal
match. A duplicate verdict cannot satisfy a new evaluation. After a disconnect,
list the evaluations and retrieve the one that matches the original goal.

~~~powershell
& $agents sessions.outcomeevaluations.list -Id $goalId -Request @{session_id=$sessionId}
& $agents sessions.outcomeevaluations.retrieve -Id $evaluationId -Request @{
    session_id=$sessionId
    outcome_id=$goalId
}
~~~

Check pagination, session, goal, turn, evaluation ID and iteration. Compare
the delivered artifact with the original requirements. The evaluator's
verdict alone never marks it verified.

For a [prewarmed environment](https://developers.openai.com/api/docs/guides/agents-api/environments/prewarmed),
use `environments.create` with `environment.type=openai_hosted`. Supply
`-IdempotencyKey` at the launcher and keep a fresh checkpoint. Compare
`requestSha256` and the original key before considering a retry. Preserve
the same input and key order. The hash describes local inputs. It cannot
prevent another client from reusing a key. After the provider's 24-hour
window the same key can create another environment. Session creation
has separate delivery semantics.

An unattached prewarmed environment can expire after **five minutes**.
Once attached, check its idle settings. The default inactivity window is
**twenty minutes**. A key retained for **24 hours** cannot recover lost
files. Use [prewarm.plan](resources.md#time-and-isolation) on the first
receipt and subsequent reads. Inspect `environments.retrieve` and installed
files before attachment.
Review `receipt.environmentState` and `receipt.environmentReuse` if present.
Use a fresh environment for unrelated tasks or trust boundaries. Sessions
attached to a common environment may share files, processes and configuration.
A readiness signal, session deletion or suspension cannot attest to a clean
workspace. Check expiration and billing separately.
