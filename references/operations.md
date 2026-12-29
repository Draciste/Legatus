# Operational checks

Run the following local commands from the Legatus root. For each, save
the example immediately below the command as the named UTF-8 JSON file.
They use fictional data. Keep real receipts, event bodies and credentials
outside the repository. Review current [API documentation](https://developers.openai.com/api/reference/overview)
before dispatch. The examples below make no API calls.

For online paths see [approval, result recovery and measurement](continuity.md).
Keep the offline checks below available even without a webhook receiver or vault.

## Prepare a GitHub diagnosis

`node scripts/openai-workbench.mjs agent.prepare run.json`

```json
{"kind":"ci","repository":"owner/repo","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","workflow":23,"runId":567,"attempt":2,"completed":true,"vaultId":"vault_fixture","readOnlyConfirmed":true,"limitCents":25}
```

Check the underlying GitHub repository and permission scope yourself.
Confirm a read-only vault and obtain a fresh observation of the repository,
head SHA, workflow ID, run ID, attempt and completion flag. Pass those
six fields as `observed`. Missing evidence leaves the draft unverified.
A changed target suppresses the proposed invocation. Inspect the draft,
refresh the target and confirm the limit in USD cents before using
`sessions.create`. Use a separate project key for the Agents API.
Availability of hosted templates depends on the account.

For `review` or `security` replace the four CI fields with the pull
request number `pull`, full commit IDs `baseTip` and `mergeBase`, and
the positive `changedFiles` count. Compare the observed PR scope to those
fields, repository and head. Check the actual diff and the returned evidence
on the same revision. The templates are `openai-ci-v1`,
`openai-code-review-v1` and `openai-security-v1`. Legatus submits nothing
during preparation and changes no repository permission. Check
`receipt.agentConfiguration`, `receipt.sessionBudget`, the root turn,
and any missing vault or environment evidence after launch.

## Verify an interval in the fallback CLI

For the OpenAI CLI use 1.66.1 or later when combining JSON and individual
nested overrides. In 1.66.0 replacing only an upper bound could drop the
lower bound. Supply the complete interval together on that version.
Check the serialized query, including zero, before drawing conclusions
from a filtered report.

## Review a trace

`node scripts/openai-workbench.mjs events.review events.json`

```json
{"events":[{"type":"item.completed","item":{"id":"a","type":"command_execution","status":"failed","exit_code":1}},{"type":"item.completed","item":{"id":"b","type":"web_search"}}]}
```

Use one Codex trace at a time. Expect one failed command and a search.
Repeated identical item completions count once. Review pending items,
unknown events and conflicting completions against the original transcript.
A task can still succeed after a failed command. Check the saved result.
This companion leaves the optional Plugin Eval installation untouched.

## Resolve a project discrepancy

Start with the exact key scope, requested model, request ID, HTTP status,
reported tier and error code. Use `models.retrieve` with that project key.
For an authorized administrator, the following read-only checks take a
separate `OPENAI_ADMIN_KEY` in the process environment. Never pass it in
a request JSON file. Use the exact project ID as `-Id`.

| Question | Action |
| --- | --- |
| Which models are allowed or denied? | `admin.projects.modelpermissions.retrieve` |
| Which hosted tools are enabled? | `admin.projects.hostedtoolpermissions.retrieve` |
| What tier does the project inherit? | `admin.projects.tier.retrieve` |
| Which text watermark settings are configured? | `admin.projects.watermark.retrieve` or `admin.watermark.retrieve` (organization, omit ID) |
| What retention policy applies? | `admin.projects.retention.retrieve` |
| Which expiry limit applies to keys? | `admin.projects.keyexpiry.retrieve` |
| Which alerts are configured? | `admin.projects.health.rules.list` or `admin.health.rules.list` (organization, omit ID) |

A denied Admin read leaves the original failure unresolved. Settings
cannot prove a watermark on an output, successful access, individual key validity,
service health, credit availability or authorization to change policy.
Compare `receipt.serviceTier` on SDK Responses with the plan. For buffered
PowerShell use `-IncludeReceipt` and inspect `tierVerification`.
After a timeout check `receipt.httpErrorObservation` and `timeoutPhase`
for status or request IDs observed before an incomplete body. Recover by
accepted ID and reconcile writes before considering another request.

## Reconcile recorded costs

Use `admin.usage.costs` with Unix seconds `start_time` inclusive and
`end_time` exclusive, `bucket_width: "1d"`, `api_source: "agents_api"`,
one ID in `project_ids` and the four `group_by` fields below. Follow
`next_page` via `page`. Preserve the full SDK envelopes and attach
`organization` to each after checking the organization of the Admin key.
The annotation is caller evidence. A contradictory response header fails
the check. The compact fixture demonstrates one full day.

`node scripts/openai-workbench.mjs costs.review costs.json`

```json
{
  "organization":"org_fixture","projectId":"proj_fixture",
  "startTime":1797552000,"endTime":1797638400,
  "pages":[{
    "organization":"org_fixture",
    "receipt":{"action":"admin.usage.costs","httpStatus":200,"credentialRoute":"openai-admin-api-key",
      "usageQuery":{"startTime":1797552000,"endTime":1797638400,"bucketWidth":"1d",
        "apiSource":"agents_api","projectIds":["proj_fixture"],"filters":{},"page":null,
        "groupedBy":["model_family","api_source","completion_window","project_id"]}},
    "data":{"object":"page","has_more":false,"next_page":null,"data":[
      {"object":"bucket","start_time":1797552000,"end_time":1797638400,"results":[
        {"object":"organization.costs.result","project_id":"proj_fixture","api_source":"agents_api",
          "completion_window":"8h","model_family":"gpt-6",
          "amount":{"currency":"usd","value":0.3},"list_amount":{"currency":"usd","value":0.5}}
      ]}
    ]}
  }]
}
```

Expect 0.30 billed, 0.50 list and a 0.20 difference. Adjustments can be
negative. Missing groups, incomplete periods and missing currencies can
invalidate a total. A missing list amount leaves the difference unknown.
Compare list prices only for supported buckets from 17 December 2026.
The difference can include adjustments. A cost report cannot establish
remaining credit or the exact cost of a specific session.

## Check migrations

`node scripts/openai-workbench.mjs recipes.review recipes.json`

```json
{"asOf":"2026-12-28T12:00:00Z","recipes":[{"id":"speech","model":"tts-1-hd-1106"},{"id":"regional","model":"gpt-5.4","region":"EU","projectTier":"fast"}]}
```

Review both the uncertain voice snapshot and the inherited EU Fast tier.
Include an exact model ID and optional `endpoint`, `region`,
`service_tier`, `projectTier` and `scope` (active, example, historical
user or migration-test). Give each recipe a distinct ID. Recheck when
a date, deployment region, project default or endpoint changes, even if an
earlier product update was skipped. This check is independent of the product
update notification state. Use `/v1/audio/translations` to assess the endpoint transition.
Guide and public schedule checked on 28 December 2026. Price calculations
use the effective dates and scope of each price card. A check date alone
does not extend a promotion. List-price reporting is a separate capability.
A date boundary is a planning signal. Verify time, availability, access
and the actual replacement route against [deprecations](https://developers.openai.com/api/docs/deprecations)
and [pricing](https://developers.openai.com/api/docs/pricing). No match
leaves availability open. Keep original user choices until confirmed.

The bundled dates are the 25 December table, rechecked on 28 December.
Consider both the scheduled end and the time when a queued job could finish.
These dates refer to 2027 unless stated otherwise.

| When | Rehearse before switching |
|---|---|
| 31 Dec 2026 | Refresh promotional terms for the affected Law, Healthcare and Rosalind offers. Their minimum guaranteed period ending need not mean a higher price. For 6.3 Astra for Law recheck 31 March. |
| 6 Jan | For listed TTS models try `realtime.speech` with `gpt-realtime-2.1-mini`. Verify WebSocket, voice, words and PCM. The dates of `tts-1-1106` and `tts-1-hd-1106` remain unconfirmed. |
| 11 Jan | Reassess EU Fast and Priority on GPT-5.2, 5.4 and 5.4 mini, including inherited tiers. Preserve residency and ask before changing service. |
| 14 Jan | Try `gpt-6-luna` for the listed 4o and 4.1 variants. Check structured results, tools and long inputs. |
| 20 Jan | Try `gpt-audio-1.5` or Realtime 2.1/mini for affected audio and Realtime routes. For `gpt-4o-mini-transcribe-2025-03-20` test `gpt-transcribe` directly. The suggested December 2025 bridge ends in February. |
| 1 and 10 Feb | Recheck program access before migrating 5.5 Cyber preview. Compare image 2.6 Sunburst and Flare against image 2 for parameters, output and cost. |
| 26 Feb | For Whisper and affected 4o transcriptions compare `gpt-transcribe` and `gpt-live-transcribe`. For `/v1/audio/translations` test [Realtime translation](media-sessions.md) separately, including languages, speaker labels, timestamps and file format. |
| 1 Mar, 08:00 UTC | Refresh affected GPT-6.2 Ultrafast quotes at the 3× to 6× boundary, including jobs spanning it. |
| 1 Apr | Test 6.2 Sol for GPT-5.1 and 5.3 Codex, and 6 Luna for 5.4 nano. Compare output and budget. |
| 1 Jun | Try Realtime 2.1 and Live 1.1 on affected older routes. Use Live 1.2 for video. |

Before dispatch, check model details and project access. Compare
`models.list` pages against [route and model checks](resources.md).
Check SDK, CLI and MCP independently. See the [release checks](releases.md#maintainer-release-procedure).

## Track completion and delivery

`node scripts/openai-workbench.mjs webhook.review delivery.json`

```json
{"test":{"status_code":204}}
```

A 2xx delivery still leaves processing unverified. For signed delivery
use a separate input with the exact raw UTF-8 body as `payload`, an object
`headers` with only `webhook-id`, `webhook-signature`, `webhook-timestamp`,
the original `expectedId` and an array `seen` of known delivery and event
IDs. Provide `OPENAI_WEBHOOK_SECRET` locally. The SDK checks the signature
and freshness before event parsing. For this offline check the caller owns durable deduplication
and ordering. Use [webhook.reconcile](continuity.md#recover-by-id) to record verified events and check remote state. Retrieve the current resource before acting on an event.
This command opens no listener and sends no acknowledgements.

Choose the [negotiated MCP protocol](workbench.md#select-an-mcp-protocol).
For `2026-07-28`, an optional persistent `list_jobs` task needs a separate
private task directory and advertised extension. Its terminal `tasks/get`
includes the result. For `2025-11-25`, an optional `list_jobs` task uses
`tasks/get` and `tasks/result`. Legacy handles are connection-local for up to
120 seconds with a total capacity of 24 tasks.
Normal reads remain available. On restart use the original `resp_`,
`batch_` or `sess_` ID as `resourceId` and follow each page cursor with the
same filter. The filter selects a checkpoint's next recovery ID. An empty
page leaves the job unverified. A completed scan cannot certify remote work.
Use the appropriate retrieve call to verify its state.
The optional [recover_remote](continuity.md#recover-by-id) tool also supports Tasks.

## Check indexed files and skill versions

For `vectorstores.batches.retrieve` supply the file batch ID and
`request.vector_store_id`. Check total, completed and failed counts. Use
`vectorstores.batches.files` with `filter: "failed"` when needed. Inspect
each failed file and paginate before relying on search coverage.

For `skills.versions.content.retrieve` supply a numeric version string
as ID, `request.skill_id`, a new output file and optionally a trusted
lowercase hex digest in `request.expected_sha256`. Legatus strips the
digest before dispatch and compares bytes before publication. It checks
ZIP signatures and directory boundaries, leaving archive entries untouched.
Review provenance and contents independently before installing a skill.

## Check a client before relying on it

For each local check run `node scripts/openai-workbench.mjs ACTION FILE`
on a private JSON file. Use the same binary and account as the planned job.

- `cli.probe` accepts `{"mode":"isolated","includeCodex":true}`. Inspect
  command-specific help and offline diagnostics separately. Root help can
  be a fallback for an unknown command. An exit code of zero can include
  warnings or a missing credential. `profile` lets the selected CLI inspect
  local settings. Neither mode establishes live access.
- `cli.tokens` with `{"text":"Dobrý den."}` counts UTF-8 plain text locally.
  Set `encoding` to `o200k_base` (default), `cl100k_base`, `p50k_base`
  or `r50k_base`. The 1 MiB cap applies to the UTF-8 bytes of `text`.
  `cli.tokens` uses the official OpenAI CLI. An executable supplied by a
  Python package can have the same name and different commands.
  For up to 32 MiB use [tokens.local](dependencies.md#count-local-text)
  with one of its three supported encodings.
  Compare input bytes, encoding and count. Measure full requests with their
  model and tools separately. For `inventory.review` supply the version 1
  `report`, its real `exitCode` and independently expected `projects` and
  `families` lists. Partial project discovery or an incomplete family keeps
  coverage open even when the export produced useful rows.
- OpenAI CLI 1.66.1 exposes both `--request-file` and `--dry-run` on
  `responses create`, `responses input-tokens count` and
  `chat completions create`. Check each exact installed command.
  `schema check` runs locally. Budget for model use with `schema generate`.
  Keep a complete receipt for recovery. A short `ask` answer is insufficient.
- For `openai speak` set model, input, voice and WAV or PCM explicitly.
  Interactive history can retain content. Check languages and keywords
  for `transcribe`. For `translate` check FFmpeg, input file and target
  language (default English). Verify timestamps separately. Calling another
  client for comparison can incur another charge.
- For `codex exec --json` distinguish item events from turn completion,
  errors and interruptions. Verify files at their destinations. Workspace
  analytics and a scoped token answer different questions from API billing.
  Use the narrowest account and operation that can establish the fact.

## Check the connection and the actual tool call

[Legatus-MCP](workbench.md#select-an-mcp-protocol) serves the local workbench
over stdio. OpenAI Docs MCP serves reference material. A model calling a
remote MCP service can disclose arguments to that service. Check the actual
server, connector or tunnel and requested tool, and authorize only the
intended data and operation. A connected tunnel alone establishes no result.

Use `mcp.review` with `expected` and sanitized `evidence` as in
[the recorded call examples](../scripts/tests/mcp-review.test.mjs).
Compare surface (Responses, Realtime, Live or Agents), project, exact scope,
turn if applicable, allowlist, arguments, approval and returned result. Keep
connection IDs with tunnel evidence. A declined request has no implied call.
Check any external effect separately at its destination.

Keep OpenAI, Amazon Bedrock (including Managed Agents) and Google Cloud
separate. Explicitly select provider, account, endpoint, region and payer.
Revalidate model features there. A failed key check cannot authorize a switch.
Private Link is an optional network deployment choice. For WARP tests see
[media sessions](media-sessions.md). ChatKit with a separate server needs to
bind the same authorized job on first load and resume. A retained trace has
no implied score after hosted evaluation retirement. Compare responses to the
same input with independent criteria in [local evaluation](evaluation.md).

## Review a client trace

Use `node scripts/openai-workbench.mjs codex.review trace.json` on a private
file. Keep the original [Codex exec events](https://learn.chatgpt.com/docs/non-interactive-mode)
in order as an array, or pass JSONL as a string in `events`. Set `exitCode`
to the observed exit code or `null` after a lost connection. Use a distinct
local `runId` for each attempt, including a resume. Keep message content,
arguments and command output out of shared reports.

<!-- legatus-example codex.review -->
```json
{
  "threadId": "thread1", "runId": "try1", "exitCode": 0,
  "events": [
    {"type":"thread.started","thread_id":"thread1"},
    {"type":"turn.started"},
    {"type":"item.completed","item":{"id":"item_1","type":"command_execution","exit_code":1,"status":"failed"}},
    {"type":"turn.completed","usage":{"input_tokens":42,"cached_input_tokens":0,"output_tokens":5}}
  ]
}
```

The turn completed, but item 1 failed. Expect `review`. An item without a
terminal record remains open. A reported file change needs a separate read
at its destination. In `files` supply one object per path with `threadId`,
`runId`, `itemId`, `path`, `kind` and `readAfter: true`. For `add` or
`update` provide independent `expectedSha256` and observed `sha256` in
lowercase hex. For `delete` supply `complete: true` and `absent: true` only
after checking the right directory. An inaccessible path is inconclusive.
The reviewer never opens a path from an event. URI moves and unknown item
types need a separate check. Judge the final goal independently.

### Account and conversation checks

Use `provider.review` before selecting a separate deployment. For instance,
the local check below detects a change in payer. This neither authenticates
the evidence nor authorizes a request. Use aliases for accounts and payers
and the exact lowercase DNS host without a URL, path or credentials.

<!-- legatus-example provider.review -->
```json
{
  "expected":{"provider":"aws-bedrock","endpoint":"us.example.org","account":"work","payer":"team-a","region":"us-east-1","model":"test","capability":"response","billing":"aws","network":"public"},
  "observed":{"provider":"aws-bedrock","endpoint":"us.example.org","account":"work","payer":"team-b","region":"us-east-1","model":"test","capability":"response","billing":"aws","network":"public","checkedAt":"2026-12-28T13:00:00Z","validUntil":"2026-12-28T14:00:00Z","supported":true}
}
```

Compare `openai`, `aws-bedrock`, `aws-bedrock-agents` or `google-cloud`,
and `public` or `private-link`. Fresh support evidence must be for the
chosen account and operation. A different or stale observation gives no
permission to move data, substitute credentials or carry over free credits.

For a separate ChatKit server, check `chatkit.review` on sanitized mappings
from that server. In this example the opened conversation matches, but the
resumed one belongs to another job. Expect `review`. An optional `trace`
adds `traceId` to the same fields. An attached trace is not a grade.

<!-- legatus-example chatkit.review -->
```json
{
  "expected":{"account":"a","project":"p","user":"u","jobId":"job1","threadId":"t"},
  "opened":{"account":"a","project":"p","user":"u","jobId":"job1","threadId":"t"},
  "resumed":{"account":"a","project":"p","user":"u","jobId":"job2","threadId":"t"}
}
```
