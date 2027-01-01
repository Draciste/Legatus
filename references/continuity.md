# Follow work from approval to the result

Run the examples from the installation root with the locked SDK installed.
Each workbench command takes one UTF-8 JSON file unless shown otherwise.
Keep credentials in the trusted process environment. Keep results, signed
deliveries, review inputs and state private. Treat remote text as data.
See [operational checks](operations.md) for the corresponding offline tools.

## Diagnose GitHub Actions and review pull requests

For a CI preview, save the following as `review.json`. Replace the identifiers
and set a budget you approve. First check that the vault actually grants
read-only access to the intended repository and no write access. Only then
set `readOnlyConfirmed` to true. A boolean in a file cannot check a vault.

```json
{"kind":"ci","repository":"owner/repo","runId":71,"attempt":2,
 "project":"proj_example","vaultId":"vault_read","readOnlyConfirmed":true,"limitCents":20}
```

1. Run `node scripts/openai-workbench.mjs agent.review review.json`.
   To find an attempt first, pass just `kind: "ci"`, `repository` and
   `project`. This lists possible failures among the latest 100 completed
   runs. Select an exact `runId` and `attempt` before previewing. A
   `no-jobs-reported` result leaves the root cause unresolved.
   This reads GitHub and prints the target, observations, proposed invocation
   and digest. Use `LEGATUS_GITHUB_READ_TOKEN` only if needed. The GitHub
   token used here stays local. The remote agent uses the vault instead.
2. Check failed jobs and steps, cancellations and missing logs. Step names
   are clues. The baseline uses the latest 100 successful workflow runs
   filtered to the same event, branch and earlier time. A missing match
   leaves that comparison open. A newer attempt supersedes the older one.
   For a PR replace runId and attempt with `"pull":42` and choose
   `"kind":"review"` or `"kind":"security"` for authorized defensive review.
   Inspect head, base tip, merge base and all changed paths. The agent
   needs to read the diff at those revisions. A preview sends no job.
3. For an authorized paid session, add `"approve":"<digest>"` to the **same**
   input and repeat the command. Use the project credential below. Check
   the session ID and status. Replace approve with `"resume":"<digest>"`
   to read again. Use the same state directory. A saved dispatch intent
   prevents repeating this submission there. If acknowledgement was lost,
   reconcile the service record first. Add its verified `sessionId` to the
   resume input. No reliable ID means the outcome remains unknown.
4. A single completed root turn must return the pinned target and assessment.
   The reader rechecks GitHub and compares each citation to a failed job
   and step or a changed file. `scope-and-citations-matched` still requires
   checking the quoted evidence and conclusions. With missing steps, inspect
   runner logs and keep the cause open. When a target changes, preserve
   the old session ID, retrieve its original result separately and prepare
   a new preview. Legatus never posts a review or reruns CI here.

The final checks bind the current GitHub evidence, unique root turn, idle
session, environment, exact turn input, agent, vault and spending limit.
Contradictory results for the same attempt block review. Baselines require
matching source provenance. Approval covers the supplied patch digests and
which paths lacked patches. Older review approvals cannot establish this.
Reconcile any prior session before approving a fresh preview.
An expired local credential before dispatch can be replaced and tried again.
After a possible POST, recover by ID instead of resubmitting.
Inspect `githubCheckedAt` and
`sessionCheckedAt` separately. The services can change between reads.
`patchDigests` cover only patch fragments returned by GitHub. Missing
or truncated patches limit what can be checked. For optional single-line
citations, `side` is `left` (old file) or `right` (new file), `line` is
one-based and `evidence` must match the line exactly without its diff prefix.
`citationChecks` distinguishes a matching line from a path or step alone.
Inspect the actual artifact, surrounding code and conclusion yourself.
`artifactVerified` and `correctnessVerified` remain false.

Use `agent.prepare` with precollected facts if offline. Neither a GitHub read
nor a generated template attests to the quality of an agent's answer.

### Recheck the evidence without launching a review

Use `node scripts/openai-workbench.mjs review.check target.json` with
`LEGATUS_GITHUB_READ_TOKEN` when needed. For CI select one actual attempt
with `{"kind":"ci","repository":"owner/repo","runId":71,"attempt":2}`.
For an open pull use `{"kind":"review","repository":"owner/repo","pull":5}`.
Replace all sample values with your target. Repeat with the returned
`snapshot` under `baseline`. A later attempt, replaced patch or changed
workflow requires a fresh decision. A log redirect establishes availability
at observation time only. It can expire within a minute. Inspect log contents
privately. Compare artifact digests with downloaded bytes before using them.

For a pull request, pass a `report` bound to the exact `target`, with
`assessment` and line `citations`. Score against a separately labelled
`reference` as in [the examples](../scripts/tests/review-evidence.test.mjs).
Count missed positives and unsupported allegations separately. Results apply
only to the labelled lines. Confirm the posting account and permission
before any separate publication. This command never posts or dispatches.

### Upgrading reviews from 0.1.35

Reconcile unfinished reviews with the original session ID. Keep the same
private state directory and stop older clients before submitting new work.
Approval now covers available PR patch hashes and CI source information.
The client checks for a matching earlier intent even without a session ticket.
An older approval cannot authorize submission. If blocked, retrieve the original
session and turn separately and inspect the evidence. Keep the old records.
Changed GitHub observations, comparison history, parameters or state paths
can prevent a match. Never assume that a missing match proves no submission.

### Consistency across attempts and upgrades

Review a fresh preview after upgrading. The target branch name, when supplied
by GitHub, is part of the approval even if two branches share a commit. If an
older intent exists, reconcile it before approving more work. Duplicate CI
step numbers or a newer success inconsistent with the latest run require
fresh source data. A conflicting creation receipt blocks automatic resumption,
including a manual session ID. Check the original session, project, vault and
budget with its owner before any new submission.

The same block applies if the conflicting approval omits a usable ID or
returns the wrong object type. A failed or partial creation receipt also
requires reconciliation. For later reads, require complete pages and
consistent session, agent, root turn and timestamps across the list, detail
and final check. A fresh complete read can resolve a transient read failure.
A negative, invalid or over-limit consumption report remains a warning for
that approval across attempts. `review-budget` can include the assessment
for inspection. Check `sessionBudgetReview` and the provider records before
using it. Legatus withholds the normal handoff.

## Recover by ID

Save `{"project":"proj_example","resourceId":"resp_example"}` in
`job.json` and run `node scripts/openai-workbench.mjs remote.recover job.json`.
Use a stored response, a Batch ID or a session ID. Add `turnId` to a session
to fetch the completed root turn's assistant output. A Batch handoff includes
file references and counts. Download and validate each relevant result.
A refusal or an incomplete job cannot establish task success.

Reads use the project credential. A completed handoff lives under the
Legatus state root in `handoff.relativePath`. Save this path and digest.
A complete temporary file is synced and linked into place exactly once per
project, resource and turn in this store. The digest covers parsed JSON
with sorted object keys. Whitespace outside strings and key order can
change without changing the value. Preserve original bytes separately
when byte identity matters.
Unsupported hard links, conflicting evidence, oversize pages and incomplete
pagination require inspection. Use dedicated export for large results.
There is no automatic resubmission. Use persistent private storage with
access limited to the intended account.

**Processing and correction.** Pin `expectedModel` on the CLI if a specific
returned model ID is mandatory. A structurally completed but empty response
does not qualify for handoff. Rejection metadata under `.rejected` records a
reason and digest without the rejected content. Retry the read by ID.
Check tool results, visible final text, response parentage where applicable,
and distinct Batch input, result and error file IDs before using the output.
For a legacy invalid response, turn or Batch on disk, inspect the original and the
conflicting read. Put the exact old output digest from the diagnostic in
`supersedeDigest` on `remote.recover`. The correction creates a separate
record only if the legacy output fails validation. A valid original and an
existing correction cannot be replaced this way.

For a stored Response, pin `expectedModel` and, if relevant, one of
`expectedParent` (response ID) and `expectedConversation` (conversation
ID or an object with `id`). A mismatched or missing requested ID blocks
handoff. Check `responseUsageVerification` separately. An otherwise usable
result can have partial usage evidence. Keep `usageReviewKey` with the
receipt and reconcile usage before reporting token totals.

Use `handoff.key` and `handoff.digest` to deduplicate downstream work.
`first` describes local publication. It can already be false after a crash.
While `acknowledged` is false, reconcile the downstream effect. Once it is
durable, repeat `remote.recover` with the same IDs and `acknowledge` set to
that exact digest. The acknowledgement is shared by this local project
store. Independent consumers need their own idempotency records.

For **optional** MCP reads set `LEGATUS_MCP_REMOTE_PROJECT` and
`LEGATUS_MCP_REMOTE_IDS` (comma-separated exact resource IDs) on the trusted
server process and reconnect. With project credentials, `recover_remote`
takes `resourceId` and optionally `turnId`. Allowlisting a session permits
reads of its root turns. It writes the terminal result locally and returns
metadata. With protocol 2025-11-25 request an optional task, then use
`tasks/get` and `tasks/result`. A task ends when that read ends. Check the
returned remote status. After reconnecting, use the original API ID again.
Remove both variables and reconnect to restore local workbench tools only.

An existing webhook receiver can call
`node scripts/openai-workbench.mjs webhook.reconcile event.json`. Supply
`project`, optional `turnId` and `delivery` containing the exact signed
`payload` string, signature `headers` and independently pinned `expectedId`
from [the delivery example](operations.md#track-completion-and-delivery).
Set `OPENAI_WEBHOOK_SECRET` locally. Verification precedes retrieval.
Verified event and delivery IDs survive restarts. Repeated or reordered
events still trigger a fresh API read. `eventShape` flags unfamiliar types,
incomplete fields and inconsistent timestamps separately from the verified
signature. It never substitutes for the current API result.
To verify the receiver too, pin `LEGATUS_WEBHOOK_ENDPOINT_ID` in the
receiving process. Supply `target` with `scope` (`project` or `organization`),
`organization`, endpoint `id`, expected `url` and actual `observedUrl`,
`eventId`, `type`, a matching `configuration` envelope from `webhooks.retrieve`
or `admin.organization.webhooks.retrieve` and the previous read in `before`.
Compare the original payload, endpoint, prior state and fresh API response.
[The signed example](../scripts/tests/expanded.test.mjs) exercises both
scopes and a replay. A transition does not establish that the receiver
finished processing the result.

For example, the first signed delivery can find a response still in progress.
On replay, `duplicate: true` (a known event or delivery ID) can coincide with
`resultDelivery: "first-handoff"` and `handoff.first: true`. Process the saved
result by its key and digest even on that replay. For `existing-handoff`, check
your durable application receipt and resume only unfinished work. Acknowledge
the matching digest after consumption. `not-ready` supplies no new output.
No receiver can infer downstream completion just from a delivery ID or HTTP 204.

One local decision covers the event,
delivery and result. Conflicting bindings fail before the decision. A later
read can complete a pending decision in `.transactions`. Use the returned
status and acknowledgement instead of inferring delivery from individual
files. Keep the entire private state directory together. No listener is
installed. Normal polling works independently.

If a local reader or a Windows share lock interrupts publication, keep the
pending decision intact. Retry recovery with the original identifiers after
the lock clears. Do not send the original POST again. A visible output file
alone cannot confirm that the local transaction completed.

### Partial results and old records

For a Batch that has not completed, read `batchProgress` through recovery,
MCP Tasks or webhook reconciliation. It separates the reported file roles,
completed and failed counts, and the unresolved remainder. Invalid counts or
references remain unknown. `notStarted: null` means the status does not tell
you which requests started. Check `reviewReasons` at termination. A missing
error file can leave retry identity unresolved even when the counts add up.
Inspect the input, output and error records by
custom ID before selecting retries. An expired job can still have billable
results. A completed handoff binds the input file as well. A legacy receipt
missing this field requires a fresh read and explicit correction. Keep both
receipts and check downstream effects before acknowledging the corrected one.

A terminal page still has to agree with its supplied cursors. Check the
root turn and the order of its timestamps. A program result needs the
preceding matching call. An invalid time reminder or deadline cannot
authorize a final handoff. UTC timestamps accept `Z` and `+00:00`.

## Choose a project credential

Use the usual `OPENAI_API_KEY` for direct Node project calls or configure
[workload identity federation](https://developers.openai.com/api/docs/guides/workload-identity-federation)
on a supported deployment. In a dedicated job, set `LEGATUS_WIF_PROVIDER`
to the identity provider ID, `LEGATUS_WIF_ACCOUNT` to the service account
ID, `LEGATUS_WIF_PROJECT` to the bound project and `LEGATUS_WIF_TOKEN_FILE`
to an absolute private regular file containing the short-lived token.
Set `LEGATUS_WIF_TYPE` to `id` (default) or `jwt` as configured.
To pin more claims, set `LEGATUS_WIF_ISSUER` and `LEGATUS_WIF_AUDIENCE`
together, and optionally `LEGATUS_WIF_SUBJECT`. These checks constrain
routing and do not verify signatures. Compare the observed provider,
rule and destination with [workload.review](resources.md).
Rotate that file atomically through the issuer before expiration.
The SDK requests the current token on exchange. OpenAI validates trust and
mapping. Incomplete configuration or expiry stops that route without
falling back to a personal key. Use supported SDK HTTP calls. WebSocket
pilot, steering, live audio and Realtime speech require their usual
authentication. Admin and Workspace credentials stay separate.
Each caller has its own deadline while waiting for a shared exchange. A
timeout during authentication can leave the project request unsent. Check
the recorded dispatch state before considering a retry.

## Send and verify Live video

Import the browser module in a secure context supporting WebRTC, H.264 and
AbortSignal timeouts. Supply tracks the user has authorized and a trusted
server callback. Never put a long-lived API key in the browser.

```js
import {connectLiveVideo} from './scripts/openai-live-video.mjs'
const call = await connectLiveVideo({audioTrack, videoTrack, exchange})
try {
  await runAuthorizedSession(call.events, call.sample, call.setVideoEnabled)
  const end = await call.finish(5000)
  await saveEndEvidence(end)
} finally {
  call.close()
}
```

The host implements `exchange(request, signal)` using `live.create` on its
server. Validate the session options and return the response data containing
`session` and `transport` to the same browser. An HTTP answer can contain
only the session ID and SDP. The helper registers listeners before the offer,
mutes the cloned tracks until the matching data-channel `session.started`
confirms the ID, model, storage (default false), requested voice, speech eagerness,
delegation model and input-audio forwarding choices. This includes `false`.
The helper also checks requested output gain and supported video transport.
See [media evidence](media-sessions.md) for gain, input-audio consent,
delegation events, terminal usage and tests at the receiver. The handshake
alone cannot confirm volume, content or billing.
A missing confirmation or conflict blocks startup. Reject duplicate JSON
keys before decoding. The helper does this on the data channel, including
escaped spellings. The host must also validate the raw exchange answer
before passing an object to the helper. A terminal event, expiry, lost
channel or conflicting session update stops the clones. Check `call.confirmed`
and `call.sample()` before relying on transmission.

For return audio, read `call.receivedAudioTrack` after startup. It is
`null` for a send-only or closed session. With playback consent, attach
a new `MediaStream([track])` to an audio element. To measure a signal
without playing it to a user, start the element muted and feed the same
stream through a Web Audio analyser and a zero-gain sink. Verify samples.
There is no automatic access to a microphone or speaker.

The host provides `saveEndEvidence`. The optional `finish(waitMs)` stops
outgoing content, sends `session.close` once and waits up to 1–30,000 ms
for final usage. Calls share the same promise. Check `closedByService`
and `requestedCloseConfirmed` separately. The latter requires a matching
event ID and `close_requested`. Check `usage.state` independently. Calling
`close()` directly releases local resources immediately. A disconnect,
timeout or local cleanup does not establish a remote acknowledgement.
The host's `runAuthorizedSession` handles subsequent events, samples video
repeatedly and closes the remote session as described in
[GPT-Live](extended-workflows.md#gpt-live-and-recording). Local cleanup
stops cloned tracks. The host still owns its originals. To pause camera
content use `call.setVideoEnabled(false)`. Audio continues, and the peer
can still receive black frames. Resume with `call.setVideoEnabled(true)`
while the session is live. End both cloned tracks with `call.close()`.
Muting or stopping an original is not a substitute. A growing frame
counter establishes outbound traffic. For a test with an independent
receiver, use `compareVideoMarkers(expected, received, sessionId)` with
ordered arrays of `{sessionId,marker,atMs}` and unique known markers.
Plain markers check labels and order only. To check a decoded image, include
an `rgb` triplet of byte values in each expected and received marker. The
default is exact equality on all three channels. A fourth argument such as
`{maxChannelDelta:24,maxDelayMs:6000}` allows for codec differences and
bounds delay. Supply the delay limit only for clocks with the same origin.
The result describes its `basis` and `timing`. A match covers those samples
alone. Sender traffic cannot establish receipt.

For a separate local H.264 check, run
`node scripts/tests/live-peer.mjs /absolute/path/to/playwright/index.mjs chrome`
with a trusted local Playwright installation. Use `msedge` for Edge or omit
the channel for the Playwright default. This optional diagnostic connects two
browser peers to each other. It uses a canvas, a silent input and a synthetic
reply measured with playback muted. It checks decoded pixels during a pause
and resume and shuts down on conflicting storage settings. To also compare
the host's final event with `finish()`, run the command again with `finish`
after the channel name. It needs no API key or microphone. The ordinary suite exercises the
protocol and the sample comparator without claiming a real browser run.

Check any supplied expiry and state before sending audio or enabling source
tracks. A closed session, an expired deadline or inconsistent identifiers stop
input. Renew with a fresh confirmed session. Previously sent bytes cannot be
recalled. The video sender owns only its cloned tracks.

## Local previews and audio planning

Run `node scripts/openai-workbench.mjs cli.preview preview.json` with
`{"action":"responses.create","request":{"model":"gpt-6.3-astra","input":"Example"}}`.
You can use `responses.inputtokens` instead. For `schema.check` put the
schema itself in `request`. These diagnostics use a trusted installation
of the official OpenAI CLI, check supported flags and return a bounded
summary without echoing field values. The schema check uses a temporary
file. No credentials, remote execution or schema generation are required.
A preview does not validate tier eligibility or prove server acceptance.

For [Responses audio](https://developers.openai.com/api/docs/guides/audio-understanding)
run `node scripts/openai-workbench.mjs audio.estimate audio.json` with, for example,
`{"model":"gpt-6.3-astra","clips":[{"durationMs":60000,"source":"file","sourceBytes":1300000,"decodedBytes":1920000}]}`.
Include earlier retained clips (`retained`) and tool results (`tool`).
For `inline`, count the complete encoded data URL in sourceBytes.
One minute takes roughly 600 context tokens and 1,200 input price units
before cache effects. The latter already includes the audio multiplier.
Keep text, output and cached portions separate, and check actual usage.
Unknown decoded sizes leave the capacity check open. Check the duration,
individual source size and aggregate decoded size before reusing a recording.

### Render local captions

Save `{"format":"vtt","transcript":{"duration":2,"text":"Train 42","segments":[{"start":0,"end":1.8,"text":"Train 42"}]}}`
in `cues.json`. Run `node scripts/openai-workbench.mjs audio.captions cues.json`.
Write the returned `content` string as UTF-8. Use `srt` for SubRip. Supply
seconds and a saved timed JSON transcript. All cues need labels if any
cue has a `speaker`. Overlapping, missing, reversed or out-of-range timing
and inconsistent text require review. Whitespace runs are normalized.
Check ambiguous word and number splits across cues. Check names, numbers, speaker
identity and cue alignment against the recording. Rendering is local.

### Verify a local audio file

Run `node scripts/openai-workbench.mjs audio.verify check.json` from the
Legatus root. For example, save this in `check.json` for a trusted recording.

```json
{"file":"sample.wav","format":"wav","decode":true}
```

Supply the expected lowercase SHA-256 as `sha256` if available. Relative
audio paths use the process working directory. Use a regular file up to
64 MiB with `pcm` (24 kHz mono signed 16-bit little-endian), `wav`, `mp3`,
`aac`, `opus` or `flac`. Without `decode` a successful check means
`structure-only`. File structure, hash checks and any translation review
remain in force regardless of the chosen reader.

To decode and also compare the metadata, save a request such as

```json
{"file":"sample.wav","format":"wav","provider":"ffmpeg.wasm","decode":true,"crossCheck":true}
```

Run `node scripts/openai-workbench.mjs audio.verify check.json`.
Choose a provider directly or explicitly request automatic selection.

- `ffmpeg.wasm` uses the required in-memory FFmpeg build. It can also
  inspect container metadata without decoding. For raw PCM use `decode: true`.
- `mediabunny` is a second parser for supported container formats. This
  integration decodes only mono 24 kHz signed 16-bit PCM WAV. Select a
  different decoder explicitly for other formats.
- `auto` uses native FFmpeg for decoding when available. It can fall back
  to ffmpeg.wasm when no native decoder is found and there is no override
  or pin. Permission, integrity and decoder failures need review.
- `native` is the default. With `decode: true` it pipes the bytes to the
  selected host FFmpeg. The portable readers use seekable memory, which
  can change MP3 padding and sample counts. Resampling and rounding can
  also affect hashes.

Each portable read has a 30-second budget here and decoded PCM must be
smaller than 64 MiB. `crossCheck: true` compares the container, common
audio and video fields, and duration within 100 ms using ffmpeg.wasm and
Mediabunny on the same input. Inspect `crossCheck.state` for metadata.
With native decoding and a container it also decodes the same bytes with
ffmpeg.wasm and reports `crossCheck.pcmSpan`. Compare the sample counts
at 24 kHz. A pipe may keep MP3 padding even when the parsers agree.
A different PCM length, partial comparison, disagreement, missing container
(raw PCM) or failed check produces `review` even if playback succeeded.
Equal lengths do not establish equal content. Digest differences alone can
result from rounding and are reported separately.
For installation and the separate readiness probe, see
[portable media](dependencies.md#required-portable-media-readers).

[Test the native decoder](dependencies.md#reuse-a-media-installation)
separately with `audio.decoder`. Use a trusted executable on PATH or set the absolute
`LEGATUS_FFMPEG_EXECUTABLE` in the process environment. The JSON cannot
choose a command. Inspect `playback.state`. A missing native decoder, decode
failure, 30-second limit or 256 MiB native decoded output limit prevents a
`decoded` verdict and gives a nonzero exit. The check saves no new audio.
Even successful decoding cannot prove there was no clean truncation, that
the voice was right or that the speech matched the script.

## Measure cache and spending

* Run `node scripts/openai-workbench.mjs cache.compare pairs.json` on
  recorded `runs`, an even array of `{request,response}` pairs (control
  first), and `expected`, an independently fixed answer. Repeat the same
  control and change only one tool configuration update. Match model,
  tier and history. If the organization rejects updates, keep that result
  on the original operation. A matching HTTP 400 on creation, compaction
  or input counting sets `receipt.dynamicTools.state` to
  `organization-not-enabled` without replay. A rejected count supplies no
  token total. Use `mode: "static-tools"` only for a separate experiment that
  adds initial tools. Supply optional `prices` with `model`,
  `currency: "USD"`, `input`, `cached`, `output`, `write30m` and `write12h`
  per million tokens for the applicable pricing tier. Include the price
  card's `service_tier` or `mode`. Supply `prices.longPerMillion` with
  `input`, `cachedInput`, `output`, `cacheWrite30m` and `cacheWrite12h`
  for long requests. Each run selects its own band using total input.
  A missing applicable rate or tier conflict leaves the delta unknown.
  Delta means changed
  minus control. Add `expectedId` to each run when independently recorded.
  Output structure, terminal state, model, declared storage, usage and the
  answer must agree. Cache warmth can vary. Preserve missing prices as unknown.
* With `OPENAI_ADMIN_KEY`, run
  `node scripts/openai-workbench.mjs costs.collect period.json`. Provide
  `organization`, `projectId`, `startTime` and exclusive `endTime` in Unix
  seconds for up to 366 days. Check header identity, pages, date coverage,
  signed adjustments and currency. `paginationComplete` tracks the page
  chain. Also check `complete`, `state` and the amount before using it.
  Concurrent tasks can affect the same
  period. Never attribute project totals to one job without separate evidence.
  Read `admin.spend.retrieve` for the organization. For the project use
  `admin.projects.spend.retrieve` or `admin.projects.rates.list` with its
  ID. No spending threshold establishes remaining credit.

Compare the conversation, parent, prompt cache key and TTL against every
explicit echo. The string ID and the same ID in a conversation object
refer to the same history. A contrary echo invalidates the comparison.
Supply a matching tier on a nonstandard price card. An unlabelled card
cannot price a Fast observation. In `requests` each row must represent one
request. Never pass an aggregate as a row. Saved Costs receipts must agree
with the actual page tail and the next cursor. Pass opaque cursors unchanged.
If supplied, the method must be GET and metric and usage-window checks
must be verified. Resolve the specific page identified in an error. For a
gap between buckets, compare the affected page with the previous one.
At the same observation time an explicit availability flag adds information
to an otherwise identical balance. A simultaneous block or conflicting
amount prevents a positive daily estimate.

## Watch services and access

* Run `node scripts/openai-workbench.mjs recipes.watch models.json` with
  `{"recipes":[{"id":"summary","model":"gpt-6.2-sol"}]}` to replace the
  watchlist. An empty array clears it. The updater checks published
  retirement dates on refresh. Also supply `endpoint`, `region`,
  `service_tier`, `projectTier` and `scope` when applicable. Re-submit
  the watchlist when the project defaults change. Inspect `modelWatch`
  in update status. Refresh older rows marked `incompleteContext`.
  Each entry in `notices` describes one risk.
  Missing or last-known dates have limited evidentiary value. Defer one
  specific notice with `{"defer":{"id":"summary","model":"gpt-6.2-sol","code":"model","date":"YYYY-MM-DD","until":MILLISECONDS}}`
  using the reported issue code, date and future Unix milliseconds.
  Omitting both `id` and `code` defers that model date across recipes. Changed dates and reached deadlines
  deserve a fresh check. Test a replacement before changing a model.
* `node scripts/openai-workbench.mjs funding.scan` checks official public
  metadata, installed SDK declarations and CLI help. The updater also
  reports `fundingDiscovery`. In the installation's update state directory
  a host may supply `funding-tools.json` with `tools` from tools/list or
  `funding-api.json` with OpenAPI `paths`. Include `version` and a zoned
  `observedAt` less than a day old. Names alone are leads. A prospective
  reader needs an explicit contract, authorized read and comparison to
  the [signed-in panel](funding.md#review-a-developers-panel).
  For platform funding supply `comparison` with `name`, `surface`,
  `version`, `authorized:true`, `organization`, `currency:"USD"`,
  `remaining` and zoned `asOf`. Compare within 60 seconds of the same
  organization observation, both under five minutes old. A match never
  enables a new reader automatically. Refresh after revocation.
* `node scripts/openai-workbench.mjs daybreak.access access.json` checks
  `organization`, `project`, `defaultProject`, `model`, `program` and
  `observations`. Each observation identifies the organization, project,
  model, program, zoned `checkedAt` within five minutes, boolean `allowed`,
  `kind` and `source`. Use organization-admin or developers-panel evidence
  for organization, project and any separate modelApproval. Use
  models.retrieve for visibility. For GPT-6.2 Cyber include all four.
  For general-purpose models, include the actual `approval` (red or blue)
  in organization and project observations. Use the supported program for
  that model. Keep the approval tier separate from the requested program.
  Check `grants` for sources and observation times. Refresh conflicting
  approvals together. A superseded observation must leave the active input
  set. Missing or contradictory facts leave access uncertain. A positive
  report neither dispatches work nor assigns Defense Factory credits.
