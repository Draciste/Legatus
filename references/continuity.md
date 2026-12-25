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

Use `agent.prepare` with precollected facts if offline. Neither a GitHub read
nor a generated template attests to the quality of an agent's answer.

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
project, resource and turn in this store. Re-reading checks the bytes.
Unsupported hard links, conflicting evidence, oversize pages and incomplete
pagination require inspection. Use dedicated export for large results.
There is no automatic resubmission. Use persistent private storage with
access limited to the intended account.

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
events still trigger a fresh API read. Use the current state and the
handoff's `first` flag. Keep downstream effects idempotent. No listener is
installed. Normal polling works independently.

## Choose a project credential

Use the usual `OPENAI_API_KEY` for direct Node project calls or configure
[workload identity federation](https://developers.openai.com/api/docs/guides/workload-identity-federation)
on a supported deployment. In a dedicated job, set `LEGATUS_WIF_PROVIDER`
to the identity provider ID, `LEGATUS_WIF_ACCOUNT` to the service account
ID, `LEGATUS_WIF_PROJECT` to the bound project and `LEGATUS_WIF_TOKEN_FILE`
to an absolute private regular file containing the short-lived token.
Set `LEGATUS_WIF_TYPE` to `id` (default) or `jwt` as configured.
Rotate that file atomically through the issuer before expiration.
The SDK requests the current token on exchange. OpenAI validates trust and
mapping. Incomplete configuration or expiry stops that route without
falling back to a personal key. Use supported SDK HTTP calls. WebSocket
pilot, steering, live audio and Realtime speech require their usual
authentication. Admin and Workspace credentials stay separate.

## Send and verify Live video

Import the browser module in a secure context supporting WebRTC, H.264 and
AbortSignal timeouts. Supply tracks the user has authorized and a trusted
server callback. Never put a long-lived API key in the browser.

```js
import {connectLiveVideo} from './scripts/openai-live-video.mjs'
const call = await connectLiveVideo({audioTrack, videoTrack, exchange})
try {
  await runAuthorizedSession(call.events, call.sample, call.setVideoEnabled)
} finally {
  call.close()
}
```

The host implements `exchange(request, signal)` using `live.create` on its
server. Validate the session options and return the response data containing
`session` and `transport` to the same browser. An HTTP answer can contain
only the session ID and SDP. The helper registers listeners before the offer,
mutes the cloned tracks until the matching data-channel `session.started`
confirms the ID and model, and returns that confirmation in `call.confirmed`.
The host's `runAuthorizedSession` handles subsequent events, samples video
repeatedly and closes the remote session as described in
[GPT-Live](extended-workflows.md#gpt-live-and-recording). Local cleanup
stops cloned tracks. The host still owns its originals. A growing frame
counter establishes outbound traffic. For a test with an independent
receiver, use `compareVideoMarkers(expected, received, sessionId)` with
ordered arrays of `{sessionId,marker,atMs}` and unique known markers.
A match covers those samples alone. Keep receipt unverified when only
sender stats or negotiated directions are available.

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

## Measure cache and spending

* Run `node scripts/openai-workbench.mjs cache.compare pairs.json` on
  recorded `runs`, an even array of `{request,response}` pairs (control
  first), and `expected`, an independently fixed answer. Repeat the same
  control and change only one tool configuration update. Match model,
  tier and history. If the organization rejects updates, keep that result
  and use `mode: "static-tools"` only for a separate experiment that
  adds initial tools. Supply optional `prices` with `model`,
  `currency: "USD"`, `input`, `cached`, `output`, `write30m` and `write12h`
  per million tokens for the applicable pricing tier. Delta means changed
  minus control. Cache warmth can vary. Preserve missing prices as unknown.
* With `OPENAI_ADMIN_KEY`, run
  `node scripts/openai-workbench.mjs costs.collect period.json`. Provide
  `organization`, `projectId`, `startTime` and exclusive `endTime` in Unix
  seconds for up to 366 days. Check header identity, pages, date coverage,
  signed adjustments and currency. Concurrent tasks can affect the same
  period. Never attribute project totals to one job without separate evidence.
  Read `admin.spend.retrieve` for the organization. For the project use
  `admin.projects.spend.retrieve` or `admin.projects.rates.list` with its
  ID. No spending threshold establishes remaining credit.

## Watch services and access

* Run `node scripts/openai-workbench.mjs recipes.watch models.json` with
  `{"recipes":[{"id":"summary","model":"gpt-6.2-sol"}]}` to replace the
  watchlist. An empty array clears it. The updater checks published
  retirement dates on refresh. Inspect `modelWatch` in update status.
  Missing or last-known dates have limited evidentiary value. Defer one
  exact notice with `{"defer":{"model":"MODEL","date":"YYYY-MM-DD","until":MILLISECONDS}}`
  using a future Unix timestamp. Changed dates and reached deadlines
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
  Missing or contradictory facts leave access uncertain. A positive
  report neither dispatches work nor assigns Defense Factory credits.
