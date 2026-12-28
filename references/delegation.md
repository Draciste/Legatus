# Large Responses delegations

Keep peak load in mind across the full execution, including tool output,
replayed context and later model turns.
Use current applicable rate data and [advisory estimates](workbench.md) when
you have them. Serial submission reduces overlap when shared headroom is
uncertain. Treat the actual provider capacity separately. Check the queued
input limit for applicable Background tiers and Batch.

For optional local coordination, use one pool for clients sharing a quota.
The default `openai-shared` covers callers using the default directory on
the same local account and machine. Use the same pool and directory when sharing
a limit. Use separate pools only for known separate quotas. Other hosts,
direct CLI/SDK calls and unrelated organization jobs are outside this local lock.

```powershell
$delegate = (Resolve-Path ./scripts/openai-delegate.ps1).Path
# $request is an ordinary Responses hashtable with background=$true and store=$true.
& $delegate Submit -Request $request -StableInstructionsPath $stableInstructions -WorkId 'audit-cli-v2'
& $delegate Status -WorkId 'audit-cli-v2'
```

`Submit` reports `submitted=true` only for a new accepted Response. If a
previous job still owns the slot, it checks that job and returns its status
with `submitted=false`. Review terminal output before making a new Submit
call. Each attempt has a durable submit journal and its own result path.
Use the exact JSON names `background` and `store` with boolean `true`.
Omit `stream` or use boolean `false`.
Choose a stable `-WorkId` for a logical task so a lost acknowledgement
can be recovered without sending it again. A completed or otherwise
terminal Response is returned for a repeated work ID, including after
the pool moves on. An explicitly retired uncertain work ID stays retired.
Use a fresh work ID for newly authorized remaining work.
The versioned request fingerprint uses the same stable instructions snapshot
as submission. The receipt records the fingerprint without the instructions.
Relative instruction paths resolve from the caller's PowerShell filesystem
location.
Optional `-ProjectHint` records the caller's expected identity for recovery.
Use the same effective project key when retrieving the Response.
The full terminal response is kept even when `failed` or `incomplete`.
Check `nextStep` and the output verification before using a completed
response. An empty answer or a mismatch with the submitted structured
output schema can require review after recovery. Keep the original request,
checkpoint and remote ID together. An echoed schema cannot replace the
submission evidence. For a strict request, a later read without its schema
reports `unbound` with source `unavailable`, even if the answer looks right.
A different returned schema is a conflict, including when that answer passes
the new schema. Reconcile this work ID before considering another.
`resultPath` identifies a published envelope whose Response ID and terminal
status match. New envelopes also record `resultSha256`. Older envelopes may
report `resultIntegrity=identity-only`. The summary also carries
`responseOutputVerification` and `responseUsageVerification` from the same
envelope when available, including on reopened and archived attempts.
An unverified facet calls for review of the saved result. Older or partial
receipts may lack these observations. For `local_result_pending`, use
`Status` with the same work ID to retrieve the known Response. A conflicting
destination or `local_result_invalid` needs local reconciliation first. Keep
the suspect file at `unverifiedResultPath` and save any separately retrieved
result to a fresh path. `observationPersistence=reconcile-local-state` means
the current observation could not be saved completely. Check the existing
attempt before another submission.
Inspect it for inline text, refusal, missing deliverables and available usage.
Retrieve needed cited files promptly by their actual container and file IDs.
[Container artifacts](extended-workflows.md#responses-containers-and-agent-artifacts)

After `review_shared_capacity` or an unclassified `review_rate_limit`,
inspect the provider code, scope and reset timing before
`-CapacityReviewed -ExpectedAttempt $priorAttempt`. For `review_billing`,
confirm balance, project and authorization before
`-BillingReviewed -ExpectedAttempt $priorAttempt`. Both switches apply
to a new Submit carrying the ID of the reviewed prior attempt. The pool
records each review against its attempt before checking other outstanding
reviews. Resolve each named attempt when the current and a retired attempt
both report quota observations.
Fill only remaining work and preserve the recovered output. Provider
limit, current remaining capacity, queued input, usage and actual charges
are separate. `headerAction` identifies which call supplied the latest
headers. `headerMethod` and `headerScope` preserve their context when known.
Submit headers and their method, scope and time have separate fields.
`observedAt` remains the original measurement time when known. `recoveredAt`
records when local recovery found it. A recovered timestamp may be absent.

After interruption use `Status`. A unique matching checkpoint ID lets it
retrieve the existing response. A complete negative receipt can establish
an explicit rejection or a preflight failure. A retrieval error retains the
slot and keeps its HTTP status and safe API codes in `retrievalFailure`.
Even a successful HTTP response may carry the wrong resource. The queue
then reports `resource_identity`, retains the original ID and requires
review. A new read with `Status` does not submit a replacement job.
`review_retrieval` calls for checking the effective project, access or
availability before using `Status` again on the same Response. A 404 can have
several causes. If dispatch is uncertain and no trustworthy ID can be recovered, reconcile the
attempt before `ReleaseUnconfirmed -Reconciled -ExpectedAttempt $priorAttempt`. This retires the local
attempt without creating or cancelling remote work. Confirm that the prior
submitter has stopped. A subsequently found Response ID is reported as
`late_acceptance` for reconciliation. Released attempts remain on a local
watch list even after rotation and even without a WorkId. Before another
submission, the coordinator checks just those recorded attempts for new
acceptance evidence. Use `Status` without a WorkId to collect a detected
late response once the current job is terminal. With a WorkId, `Status`
can collect that specific archived response. Older archived releases enter
the watch list when accessed. A missing current record alongside attempt
directories requires manual reconciliation (`orphaned_pool_state`). Keep the receipt and
partial files as evidence. For intentional concurrency with sufficient
headroom or another supported route, use the ordinary API workflow explicitly.

[Rate limits](https://developers.openai.com/api/docs/guides/rate-limits) ·
[Background mode](https://developers.openai.com/api/docs/guides/background)

## Decide whether the work can be split

Before splitting, identify which conclusions need evidence from multiple
parts and whether the synthesis can still verify those relationships.
Independent reviews of components can run separately when each has the
relevant shared constraints and the synthesis examines their interfaces.
For example, a judgment about whether several policies grant a particular
action needs the applicable rules, exceptions and execution evidence together.
Separate preparation or evidence collection can still help if the final
decision sees the full material it needs.

Count the planned request for each independent part and its synthesis, or
count the compact whole when evidence must stay together. Reserve context
for accumulated tool input, reasoning and final output independently of rate
and queue capacity. If the compact whole exceeds the estimate, consider an
authorized route with more usable context or remove verified redundancy
while preserving the decisive evidence. If it still cannot fit, report the
constraint and decide scope before sending. Use the same rule when resuming
after a context-limit failure. See [context headroom](workbench.md#context-headroom).

## Check startup and choose follow-up

When a launch matters, let submission finish and give the provider a short
delay consistent with the route's expected startup and queue time. Then
check the same job by WorkId or its saved Response ID. If it is still queued,
use the expected queue time or any available provider signal to choose a
later check. In the delegation summary, a Response ID
confirms acceptance, `execution.phase=accepted-queued` shows it is waiting,
and `running` shows the provider reported `in_progress`. A fast job may
already be terminal. Check the terminal status and requested deliverables.

Compare `execution.requested` with `execution.observed` for model and
reasoning effort. The latter comes from the Response. `parameterComparison`
reports exact equality, a difference, or unverified evidence. A different
model string can be a resolved snapshot or a material difference. Check
before deciding what to do. Missing fields or a failed retrieval leave the
affected check unconfirmed. `execution.observedAt` timestamps the observation
when known. If a later read fails, existing values can describe an earlier
observation. Keep the ID and checkpoint and reconcile any uncertainty on the
same job before considering another submission.

After startup, choose the next check based on what you could learn or act on.
For a self-contained job expected to run an hour, check near the expected
result time or use a completion signal if available. Minute-by-minute or
five-minute polling adds little when no decision depends on an earlier result.
For work that may need supervision, clarification or intervention, time checks
around expected input requests, milestones, dependent steps, quota resets or
deadlines. Adjust the cadence when the provider's state or the expected
duration changes. If the expected finish is missed, check the same job
and assess the available evidence before deciding how to continue.
Use supported resume or control operations where available and authorized.
If collection or supervision is handed off, leave the job identity, its last
confirmed state and the next check or action with whoever will follow through.

For work split across several submissions, keep the expected parts and their
accepted IDs together. When each part is due to start, check the available
evidence for that part, especially if later work depends on it. Track queued
or unsent parts separately. Group checks when useful and keep the follow-up
cadence proportional to the work. For a native Batch, use the
[provider's batch evidence](api-workflows.md#check-batch-startup).
