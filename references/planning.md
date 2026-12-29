# Decide what to submit

Start with the [action index](action-index.md). A discovery match tells you
which code path exists. A plan checks a particular proposed input. A remote
receipt and a verified outcome answer two further questions.

Inspect `inputCounting` for applicable text readers and the projected
request-count route. This describes available methods without sending
content. Check the actual request with the indicated operation before
relying on a token budget. [Local counting](dependencies.md#count-local-text)

Check [public reference changes](public-sources.md) against the intended
completion time. Supply separate `batchPricing` and `flexPricing` if
applicable. [Flex processing](https://developers.openai.com/api/docs/guides/flex-processing/)
is winding down. A listing is only a reason to check support. The planner
can flag `support-unconfirmed` and does not apply Batch prices or switch
to the standard tier automatically. Preserve the accepted request ID
before investigating any failed or incomplete submission.

## Try a local plan

Save this as `plan.json` and run `node scripts/openai-workbench.mjs work.plan plan.json`
from the repository root. The MCP tool `plan_work` uses the same planner.
Use sanitized examples only. This local check needs no key and sends
nothing to the provider. The three required fields are `action`, `scope`
and `request`. For a real plan, identify the intended organization and project.

<!-- legatus-example work.plan.preview -->
```json
{
  "action": "responses.create",
  "scope": {"organization":"org-example","project":"proj_example"},
  "request": {"model":"gpt-6-luna","input":"What is 27 + 16?","max_output_tokens":128,"store":false}
}
```

This first pass returns `review` with `token-forecast` in `unresolved`.
Look at `inputCounting.api` for the separate counting operation. The
planner never runs it. The output cap is a ceiling. It tells you neither
the expected output nor the input size. Until you supply a forecast,
context fit, daily coverage, queue and capacity remain unverified. The
token cost estimate and subtotal are `null`. A route marked `needs-forecast`
still needs a fresh assessment. A known conflict or `freeOnly: true`
blocks the plan even without counts. The fields `remoteChange` and
`startsJob` describe the proposed operation if submitted. Check `dispatch`
to see that the planner itself sent nothing.

## Add a forecast

For one Responses request, supply both `forecast.inputTokens` (positive)
and `forecast.outputTokens` (nonnegative, including reasoning) as safe
integers. Omit the whole object if either is unknown. An empty object,
`null` or a partial count is an input error. A forecast is required for
the separate `estimate` command. Both commands are advisory.

The optional flags `singleRequest` and `multiStep` can only be `true` and
`false` respectively. The same rules apply to `single_request` and
`multi_step`, even when both spellings occur. For several calls, plan
each request separately.

Replace the contents of `plan.json` with the following example and run
the same command. The counts and context window here are illustrative.

<!-- legatus-example work.plan -->
```json
{
  "action": "responses.create",
  "scope": {"organization":"org-example","project":"proj_example"},
  "request": {"model":"gpt-6.3-astra","input":"Explain one test result.","service_tier":"default","max_output_tokens":400,"store":false},
  "forecast": {"inputTokens":1200,"outputTokens":200},
  "context": {"windowTokens":8000,"partitioning":"independent-parts"},
  "routing": {"region":"global"},
  "freeOnly": true
}
```

Expect `dispatch: false`, `state: "blocked"` and
`no-guaranteed-free-reservation`. There is no token quote in this example.
Legatus cannot reserve free credits. A large balance, a matching sharing
tier or a paid reservation cannot guarantee zero overage. Never copy
`freeOnly` into the API body or silently drop a budget constraint.
See [funding](funding.md) and [the billing evidence guide](platform-billing.md).

For `responses.create` and `responses.multiagent.create`, plan one full
request at a time. Use `options` for the invocation's local options.
For other operations the check is limited to the supported local shape,
credential and effects, plus declared extra costs. Resolve file paths,
provider access, time and service terms separately. A shape check does
not certify every field in a provider's evolving schema.

- Put the current project and organization in `scope`. Obtain a fresh
  `models.retrieve` envelope in `modelDetail` when possible. Under `settings`,
  supply the unmodified admin read envelopes `project`, `modelPermissions`,
  `hostedTools`, `retention` and `organizationRetention` when available.
  They come from `admin.projects.retrieve`, the corresponding project
  settings reads and `admin.organization.retention.retrieve`. Use the same
  project and organization. The planning check accepts at most five minutes
  of age for these reads. You can plan without an admin key. A missing
  observation remains unresolved. Visibility does not override a denial.
- Check `conflicts`, `unresolved`, `warnings`, `context` and `capacity`.
  Treat `review` as an incomplete decision. Even `estimate-only` cannot
  authorize execution. Include all available tools, including definitions
  added within the input. Check authorized server destinations separately.
- Use current `pricing` and `batchPricing` with matching model, mode,
  `perMillion` rates, currency, source, `checkedAt` and `validUntil`.
  Set `expectedFinish` to a future time with an offset. Compare the output
  forecast and output limit. A token quote can exclude other charges.
  Add one `otherCosts` row per relevant kind with `kind`, `usd`, `source`,
  `checkedAt` and `validUntil`. Kinds include `tools`, `files`, `storage`,
  `service`, `additional-rounds`, `media` and `other`. Read `costs.missing`.
  The subtotal covers declared items only.
- An optional enterprise `reservation` needs organization, optional
  project, model, source, eligibility (`eligible: true`), dated checks
  (`checkedAt` and `validUntil`), start, end and `usdPerMinute`. For peak
  headroom include `sharedUsedUsd` and `peakMinuteUsd` for the same minute.
  Idle commitments still cost money. A peak above the allowance can incur
  pay-as-you-go charges under normal limits. Actual application and the bill
  require provider evidence.
- `routing` describes the intended region, endpoint and processing options.
  Planning never changes the API host or payer. Recheck service eligibility
  and effective tier at dispatch. See [pricing and lifecycle](operations.md)
  and the [boundary tests](../scripts/tests/work-plan.test.mjs).

## Choose a time budget

Keep tightly coupled evidence in one context. A fixed reasoning effort,
background collection, deferred delivery and Persistent reasoning address
different needs. The beta Persistent option on GPT‑6.3 Astra uses a clock
tool and `reasoning.experimental.persistent.deadline` set to `24h`. Omit
fixed effort and check the supported background settings. It allows up to
24 hours on a single task. Budget again for time, tools and additional turns.
There is no automatic discount or guarantee of duration.

For eligible work compare the standard route, the two- and eight-hour
windows and [Batch](deferred-work.md). Budget for the entire allowed
window plus collection time. A Batch candidate needs independently
separable input, a compatible request and queue capacity. A candidate
means the local filters allowed comparison. Confirm availability, the
deadline and the complete cost before choosing it. No path splits or
submits your work automatically.

Save accepted IDs and settings as soon as possible. After startup, check
acceptance, the model and observed settings once. For batches check the
constituent work, including any rejection file. Then schedule checks
around likely decisions and expiry. A long independent task can wait
until its expected finish. An interactive step or short retrieval window
can need earlier attention. See [delegation](delegation.md).

## Keep the right history

`responses.continue` prepares a request after compaction. Run it like
`work.plan`, with its own JSON input.

<!-- legatus-example responses.continue -->
```json
{
  "mode":"standalone","model":"gpt-6.3-astra","completeHistory":true,
  "history":[{"role":"user","content":"Remember the label Ž."},{"type":"configuration_update","reasoning":{"effort":"high"}}],
  "next":"Which label did I give you?"
}
```

The first result is `prepare` for `responses.compact`. The standalone
body omits the inline update. Save the original plan privately. Once
the compaction is confirmed, supply its complete `output` array in that
plan. Expect `ready-for-review` and a proposed `responses.create` request.
Check the restored effort, format, tools and the new user turn after
restarting. The plan can contain private text and encrypted items.

- `explicit` uses an in-band compaction trigger. `automatic` requires
  a configured threshold and preserves the returned suffix from the
  last compaction, including valid provider configuration updates.
  Explicit and standalone paths restore effective settings themselves.
  Keep unknown items for review. Avoid resubmission when an outcome is
  uncertain. Resolve inherited history by ID before claiming completeness.
- Supply current tools when the earlier turns change them. A developer
  `additional_tools` item and a `configuration_update.tools` change have
  distinct structures. Recheck labels, server definitions and permissions.
  A valid change does not establish a cache hit.
- Match program and tool calls to actual output by call ID and turn.
  An asynchronous start, worker message or partial result cannot stand
  in for the root answer. Keep original output and full stream events.
  For strict function calls, `receipt.functionArguments` compares arguments
  with the matching tool in its namespace. Read the per-call state and
  `callerAllowed`. A retrieved schema is a provider echo. A changed tool
  set can require independent resolution before validation. Only a bounded
  subset is checked (up to 64 calls). A match never authorizes execution.
  See [dialogue tests](../scripts/tests/dialogue.test.mjs).

## Distinguish storage intent from recovery

<!-- legatus-example retention.plan -->
```json
{"action":"responses.pilot","projectId":"proj_example","request":{"recoveryProject":"proj_example"}}
```

`retention.plan` reports `intent.store: true` for this example and an
unknown project policy. Removing `recoveryProject` flips the pilot's
storage request to false. A project hint by itself does not enable it.
For ordinary Responses, omission follows the provider default. For
`responses.steer` supply the nested `request.response`. Inspect the
receipt's storage evidence and try retrieving the same ID under the
same project before relying on restart recovery.

Pass `projectSettings` and, for inheritance, `organizationId` and
`organizationSettings` to review a specific snapshot. Check its time.
Zero Data Retention forces Responses storage off. Review ordinary
background mode separately from eligible two- and eight-hour windows.
Temporary state for collection is distinct from durable storage. Save
the result within the permitted window. Input files, third-party MCP
servers and your own local copies have independent retention. Deleting
a checkpoint leaves those untouched. Private Safety Processing and
asymmetric safety keys do not replace API credentials. Review
[OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).

## Concurrent responses on one socket

Try `lanes.plan` with this file before using the metered `responses.lanes`.
The plan reports two steps, one named lane and at most 192 output tokens.

<!-- legatus-example lanes.plan -->
```json
{"waves":[
  [{"key":"root","response":{"model":"gpt-6.3-astra","input":"Name two colors.","max_output_tokens":96}}],
  [{"key":"copy","stream_id":"review","from":"root","response":{"model":"gpt-6.3-astra","input":"Repeat them in reverse.","max_output_tokens":96}}]
]}
```

Only the WebSocket protocol uses `stream_id`. Keep it out of HTTP and
Batch bodies. Use 1–256 ASCII letters, digits, dots, underscores or
hyphens. Avoid secret-like names. Each wave waits for the previous one.
Reference only the latest accepted step of a parent lane and keep it
idle through a fork. The text route takes no tools. The upper bounds
are 16 active responses, 32 names plus the default lane and a 60-minute
connection. These are ceilings, never a capacity guarantee. Legatus
also limits a plan to 128 waves and 512 steps.

With `store: false`, context can exist only on the current socket.
A queued request is insufficient. On `previous_response_not_found`
preserve every observed ID, inspect existing effects, then decide
whether full history and another charge are acceptable. Recheck tool
image compression and retrieval when switching to HTTP.
See [lane tests](../scripts/tests/response-lanes.test.mjs).

## Preview a schedule

Use `automations.preview` with a proposal. No schedule is written.

<!-- legatus-example automations.preview -->
```json
{
  "action":"automations.create","now":1774699200,
  "request":{"type":"periodic","name":"Review","timezone":"Europe/Prague","expression":"30 2 * * *",
    "target":{"type":"existing_session","session_id":"sess_example","instructions":"Review."}}
}
```

The first occurrence skips the missing local 02:30 on 29 March 2026.
The preview enumerates both instants of a repeated local time. Verify
the platform's actual scheduling policy. For edits include `before`
and the exact ID. Check `changed`, access to the target, timezone,
next occurrences and end conditions. A metadata edit may leave the
schedule unchanged. Creating, resuming or editing a plan can start
future paid work without starting a turn in the current call. A
manual invocation and an earlier in-flight turn can outlive a pause.
Verify invocation identity, attempt and outcome separately.

## Check the cost of a changed prefix

Run `cache.compare` on independently recorded pairs. Select
`configuration-update` or `additional-tools` for matched experiments.
For `observed-traffic` supply the project and actual runs. Check a
Health alert against the same time range, project, model, service tier
and aggregate token counts. A comparison diagnosis, actual cached input
and net savings after earlier writes are three separate measurements.

Keep the original comparison response ID. Use `expectedCacheBaseline`
on recovery, or `-ExpectedCacheBaseline` in PowerShell, to compare it.
A response-provided ID alone cannot establish your intended comparison.
Preserve the answer and check the distinct cache observation even if
an earlier handoff already exists. Explore [paired examples](../scripts/tests/cache-evidence.test.mjs)
and [economics](continuity.md#measure-cache-and-spending).
