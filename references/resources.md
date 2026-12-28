# Verify the resource behind an answer

Use [the action index](action-index.md) to find the operation and required
credential. Save the original successful Legatus envelope with `data` and
`receipt`, including the project and parent identifiers. Supply the actual
envelope when a checker needs it. If the service withholds a required
identity, keep that question open. A matching name is insufficient.

For the local checks below, save the input to a private JSON file and run
`node scripts/openai-workbench.mjs ACTION FILE`. They do not retrieve missing
records or change settings. The linked test files include constructed
examples with both kinds of outcome.

## Project and organization controls

For a project catalogue, run `models.list` with a request such as
`{"order":"asc","limit":100,"max_pages":10}`. Use `receipt.pagination`.
If the page cap is reached, preserve the cursor and the evidence already
read. Starting at `after` lists a suffix. Missing pagination metadata
leaves coverage open. Verify capability and access with the exact ID
via `models.retrieve` and the intended operation. A missing model in a
partial list proves neither withdrawal nor lack of access. Keep each
rate counter in its own unit and period. The former `source` field is
optional.
For a project admin, start with `admin.projects.retrieve` and the specific
reads you are entitled to use. For example, save `admin.projects.tier.retrieve`
under the same key in `observed` in this `controls.compare` example.

<!-- legatus-example controls.compare -->
```json
{"organization":"org-test","project":"proj_case",
 "expected":{"admin.projects.tier.retrieve":{"default":"standard"}},"observed":{}}
```

An empty set of observations leaves the field unknown. A matching current
read can establish agreement on that field. A different value gives
`drift`. Check each finding before attributing an effect to a setting.
A stale read, missing project binding, access error or unrecognized shape
cannot establish drift. The check uses five-minute evidence. Choose just
the relevant fields from the [control list](../scripts/openai-scope-review.mjs).
It covers project status, Cyber program selection, model lists, hosted
tools, retention, tier, key expiry, spend, watermark and organization
key policy. Compare exported settings without applying infrastructure
changes. Report effective inherited values separately.

- Inspect authorized `admin.audit.list` pages within the requested time
  and resource bounds. Keep filters and cursors together. Missing events
  in an incomplete or filtered listing do not prove absence.
- Compare `admin.organization.spendalerts.list` and
  `admin.projects.spendalerts.list` within their own scopes. A spend
  alert is distinct from an enforced limit. Enforcement can lag. Also
  check service health rules, current capacity and any key-level denial.
- `admin.identity.providers.list` and `admin.identity.rules.list` support
  inspection before workload identity exchange. See
  [credential selection](continuity.md#choose-a-project-credential).
  Use scoped project access for `safety.alerts.retrieve` and
  `safety.cases.retrieve`. Handle event details privately. Neither
  route resolves a case.

## Session files

A successful page read says little about which file is correct. If you
know the parent session, environment, finished turn and exact remote
path, use the joined read. Choose a **new** local output path. Never
construct it from a provider path. This example contacts the API when
you supply real variables and credentials.

```powershell
$agents = (Resolve-Path ./scripts/openai-agents.ps1).Path
& $agents sessions.artifacts.recover -Id $sid -OutputFile $newLocalPath -Request @{
    environment_id = $environmentId
    turn_id = $turnId
    path = '/workspace/outputs/review.txt'
    expected_bytes = $knownLength
    expected_sha256 = $knownSha256
}
```

Use `subagent_id` for a child turn. Omit unknown length and checksum
fields. A supplied digest is 64 lowercase hexadecimal digits. The
read checks the completed turn, scans up to `max_pages` (default 50,
maximum 1,000), requires one matching row, rechecks its detail and
compares the byte length before publishing. See
`receipt.artifactSelection`. An incomplete list, duplicate, stale detail
or checksum mismatch cannot select a substitute. When the expected
digest is missing, the local digest records what arrived. Content
identity remains unverified even at the correct length.

For a known artifact ID, `sessions.artifacts.content` also accepts
`expected_bytes` and `expected_sha256` alongside `session_id`. It does
not do the joined selection. After interruption inspect any file already
present, the checkpoint and the producing turn before fetching again.
The read never restarts that turn. See [recovery tests](../scripts/tests/session-evidence.test.mjs).

## Traces, turns and stores

Use `session.audit` with raw `sessions.traces.list` data pages, plus the
actual turn records. For example, a valid empty page must leave
`observedTokens` null and `reviewRequired` true.

<!-- legatus-example session.audit -->
```json
{"session_id":"sess_case","pages":[{"object":"list","first_id":null,"last_id":null,"has_more":false,"data":[]}],"turns":[]}
```

The review counts unique trace and span identities, identifies agent,
generation and tool spans where known, and reports empty, conflicting
and unclassified observations. Supply subagent turns separately because
parent usage can exclude them. Repeated reads must not double-count
tokens. The last page cannot prove that the provider has published all
spans. Verify the goal from the actual output and reconcile costs
separately. Checkpoints, exported traces and published files can have
different lifetimes.

For `stores.review` use `kind` of `memory` or `history`, `projectId`,
`storeId`, `sessionId`, `turnId` and `callId`. Match the session's tool
binding to the original search call and result in complete `items` pages.

- For memory, inspect `memorystores.notes.list` and the note detail.
  Pass the session and source envelopes. In `expected` set `noteId`,
  `revision` and the one-based `line`. Check both the path and the text
  at that line, including line endings.
- For history, use `historystores.sessions.list` and read the earlier
  session. Supply that session as `source`, its item pages as
  `sourceItems`, and its `sessionId` and `itemId` in `expected`.
  Verify the snippet against the original item.

A successful lookup can establish a recorded match without establishing
the truth of the note or how the model used it. See [store and environment checks](../scripts/tests/resource-reviews.test.mjs).

## Time and isolation

Use `prewarm.plan` with the first `environments.create` envelope in `first`,
`projectId` and, as available, `proposedRequest`, `recovery`, `latest`,
`session` and `sessionId`. Preserve the original idempotency key and
request. Resolve a conflict or an unconfirmed first attempt before
retrying. The five-minute attachment window, twenty-minute default idle
period after attachment and 24-hour key lifetime answer different
questions. A remembered key cannot restore expired files. Verify setup,
installed files and the attachment before relying on them. Check for
shared state after suspension. [Agents API](agents-api.md) also explains
how to find the resulting turn.

For a container, inspect its own last activity and expiry settings
before estimating a deadline. Record missing or stale observations and
download needed outputs early. Preserve the file's parent, ID and digest
on copy. Creation, attachment, indexing, availability and billing need
separate evidence.

## Prove retrieval and version selection

1. Save the batch ID, full expected `fileIds`, `storeId` and `projectId`.
   Use `vectorstores.batches.retrieve` and all `vectorstores.batches.files`
   pages. A completed batch can still report failures or missing siblings.
2. In `index.review` supply the batch envelope in `batch`, its page
   envelopes in `inventory`, an `excludedFileId` and a `control` object.
   Include `fileId`, unique `marker`, `query`, `responseId` and
   `answerText`. Use an authorized synthetic corpus with a known excluded
   file. Check the indexed text, the actual search result and a matching
   answer with a citation to the right file. Supply their envelopes under
   `content`, `search` and `response`. The checker requires complete
   result pages for that query and control. A positive control cannot
   verify an entire corpus.
3. For `skills.review` keep a trusted `expectedSha256` for the specific
   version. Compare `skill` and `detail` with the pinned and current
   download receipts in `pinned` and `current`, using `projectId`,
   `skillId` and `version`. A changed default can legitimately resolve to
   different bytes. For a reproducible run pin the version, verify the
   actual ZIP and inspect the selected version again if the default moved.
   Never install or execute code as part of this comparison.

## Compare a result with an independent key

Use `result.review` with the original `action`, `input`, returned
`envelope`, `clientRequestId`, a known `projectId` and ordered `criteria`.
Preserve the result binding in the receipt. Define the key before reading
the candidate. A refused answer cannot meet a positive or negative
predicate through a missing value.

- Decisions use the original question name and type. For a predicate
  supply a Boolean `expected` and probability `threshold`. For a choice
  supply `expected` and `minConfidence`. For a score use `min`, `max`
  and `minConfidence`.
- Moderation uses `flagged` and optional Boolean `categories` or
  `scoreLimits` with a lower and upper bound per category.
- Provenance uses the original `sourceSha256` and `mediaType`. Check each
  requested signal's `type` and `outcome`. A C2PA check also needs
  `validationState` and can require a particular `issuer`. Missing signals
  cannot establish authenticity or authorship.

The verdict compares a response with your supplied key. It reports failed
indexes and makes no claim that the key itself is correct. See
[acceptance tests](../scripts/tests/acceptance.test.mjs) and
[local evaluation](evaluation.md).
