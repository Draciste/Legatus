# Legatus / Legát

*“He who delegates and returns to the AI bearing the results.”*

**Primary** — Put the free or promotional API credits shown in your OpenAI
dashboard to work on everyday AI tasks that qualify for those credits. Where
available, Legatus can also use projects and models eligible for OpenAI's
separate daily complimentary-token program for eligible API data-sharing
participants. [Check credit and model eligibility](references/platform-billing.md)

**Checking your balance.** Use the [signed-in billing page](https://platform.openai.com/settings/organization/billing/overview)
for the current API balance. As of 28 December 2026, we found no documented
public API or CLI command for the remaining balance. The signed-in
**OpenAI Developers** panel in Codex can sometimes show a total.
It does not identify the promotional portion or grant expiry.
We hope OpenAI will add a supported direct check.

**Secondary** — Use the broader range of OpenAI tools and workflows that
Legatus brings together.

**Unexpected bonus** — Other AI agents may also be able to work directly
with OpenAI models if they can load the skill, run its dependencies, and use
an OpenAI project API key. This has been verified with Anthropic’s Claude. 😂

**Current release** — See the [version in this checkout](scripts/RELEASE.json),
the [latest tagged release](https://github.com/Draciste/Legatus/releases/latest),
the [GitHub Releases](https://github.com/Draciste/Legatus/releases), and the
[full version history and changelog](CHANGELOG.md).
The [release verification guide](references/releases.md) covers installed files, checkout revisions and updates. The documentation is still in progress.

**Verifying a download** — Extract the named release ZIP into a fresh directory.
Run `node scripts/release-status.mjs --verify-files` there to check the distributed
files. For a source checkout, see [line endings and release checks](references/releases.md#source-bytes-and-line-endings).

**OpenAI setup** — Select the API organization that holds your credits and
create a project API key. The Default project can handle standard API work.
With the active ChatGPT subscription API credit benefit, OpenAI allows eligible
requests without adding an API payment method. Other credit programs and
features can have different requirements.
[OpenAI API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) ·
[Check credit and model eligibility](references/platform-billing.md)

Choose the remaining settings to suit your workflow. For research and other
tasks that benefit from current information, I recommend enabling
internet access in the OpenAI sandbox when available. Access to relevant
sources can materially improve the result. Use a domain allowlist where the
chosen tool supports one.
[Sandbox network access](https://developers.openai.com/api/docs/guides/agents-api/environments/openai-hosted#control-network-access) ·
[Hosted Shell network access](https://developers.openai.com/api/docs/guides/tools-shell#network-access)

Legatus submits work to the OpenAI API, records its outcome, and helps local
agents recover results. You can adapt it to your workflow, even using it as an
independent AI lab without applying your usual personalization. It supports
Linux, macOS and Windows. The [skill](SKILL.md) describes how an agent should
select and use these routes.

**Legatus Capabilities:** Batch, Background jobs, Hosted terminal, Sandboxes, Managed agents, Streaming, Web and file search, Structured outputs, Image generation and editing, Live voice, Speech synthesis and transcription, Token and cost estimates, Checkpoints and recovery, MCP discovery and recovery, Cost and retention planning, Autoupdate.

**Open source.** Released under the [MIT License](LICENSE). The unobfuscated
source is available for audit at any time and easy to customize. Legatus adds
no fees, hosted intermediary, or vendor lock-in of its own. It connects
directly to the OpenAI API, where OpenAI's usage charges may apply.

**Autoupdate.** Notifications are the default. Skip one version or request a reminder without losing notices for future releases. The CLI and MCP share these choices separately for each product and dependency. Legatus can check for new stable releases and newer versions of installed dependencies in the background. Managed installations can opt into verified compatible patch updates and roll back. Dependencies follow their own installation channels. An earlier or later SDK can qualify against its own lockfile and the required operations. [Update guide](references/updates.md)

**Count text offline.** Legatus prefers OpenAI tiktoken with local data.
If the interpreter, package or dictionary cannot provide a verified count,
the required gpt-tokenizer backup takes over on the same UTF-8 bytes.
[Choose an encoding and check the result](references/dependencies.md#count-local-text).

**Plan a request.** Compare eligible processing windows, costs, project
settings, retention and recovery [before sending](references/planning.md).
Start with the action, request and project scope. Add a token forecast to
check cost, capacity and context. A preview never sends the request.
Keep a single context when splitting would change the result. For independent
branches, preview a WebSocket plan or check a schedule across a clock change.

**Verify the output.** Recover a file by session, turn and path. Compare
its size and digest, verify that a search found and cited the right file,
or test a decision against an independent answer key.
[Check the evidence](references/resources.md)

**Follow a job across restarts.** Preview a GitHub Actions diagnosis or a
pull request review against the precise run or diff. Approve a bounded
session explicitly and check its citations against GitHub again. Retrieve
stored results by API ID through the CLI or opt in to remote reads in MCP.
Use MCP Tasks to follow an individual read without blocking status requests.
A completed read can describe remote work still in progress. Existing webhook
receivers can reconcile signed deliveries with current service state. A
repeat notification can yield the first usable result. Acknowledge it after
the receiving application has processed it.
[Review and recovery guide](references/continuity.md)

**Measure what reached the other end.** The browser module sends authorized
audio and H.264 video for GPT-Live 1.2. Legatus checks selected settings,
including the model, storage, voice and delegation. Verify the received
audio and video separately. Inspect acknowledged gain, cumulative session
usage and delegated audio without inferring the final bill. Translate
[short recordings](references/media-sessions.md) or inspect an owned call.
Create [SRT or WebVTT subtitles
locally](references/continuity.md#render-local-captions) from timed transcripts.
Compare matched prompt cache trials, track retirement dates for selected
models, or reconcile paginated Agents costs for a project. Legatus prices
each side of a cache comparison separately and checks coverage of the
requested cost period even after the last page arrives.
[Examples and limits](references/continuity.md#measure-cache-and-spending)

**Remote work and execution.** Delegate code review, research, or data analysis
through Responses. When a task needs a terminal or Python, use Hosted Shell or
Code Interpreter in an OpenAI-managed container. Legatus can retrieve files
produced by those tools or by a managed Agent session.
[Remote lab](#responses-api-as-a-remote-lab) ·
[Containers and artifacts](references/extended-workflows.md#responses-containers-and-agent-artifacts)

**Deferred work at lower cost.** When a task can wait, Legatus can use
discounted Responses Background processing for eligible requests or the Batch
API for groups of independent requests. The reduced per-token rate can lower
the cost of the same workload. A standard asynchronous Background request can
also run at the ordinary rate. Check the selected completion window, model,
service tier, and shared queued input-token limit before submission. Save the
returned ID to retrieve the result after an interruption.
See the [deferred work guide](references/deferred-work.md).

**Changing public information.** Check [prices, sharing terms, service tiers,
limits, API revisions and time zones](references/public-sources.md) before
relying on a saved plan. A changed reference can affect a particular model,
route or region. Legatus separates public information from account access.

**Model changes and longer work.** Inspect announced shutdown dates and
check whether queued work could cross one. Estimate short and long requests
separately, including cache reads and eligible 2-hour or 8-hour Background
windows. [Planning and limits](references/workbench.md#planning-with-model-and-price-observations)

**Check the result of a session.** With an optional evaluator, Legatus
distinguishes the end of a turn from an evaluation verdict. Inspect the
delivered files before accepting a result. Resume an interrupted assessment
by reading the original evaluation history and detail.
[Outcomes and environments](references/agents-api.md#outcomes-and-environments)

**Plan cost and capacity.** Count input tokens from a prepared Responses
request and inspect which fields the count included. Use that result to
estimate cost and rate-limit headroom before submission. Inspect prompt-cache
diagnostics on demand. When the host can read the connected panel, the agent can
check the organization before and after reading the labelled amount.
Legatus separates observed balances, estimates and unknowns. Its offline
`review_funding` MCP tool can also flag newly advertised read capabilities
for verification. No balance check spends credits or authorizes a job.
[Funding routes and promotions](references/funding.md) ·
[Input token counts](references/extended-workflows.md#request-level-input-token-counts) ·
[Forecasts and usage](references/workbench.md#advisory-forecast-and-observed-usage) ·
[Platform billing](references/platform-billing.md)

**Manage running work.** Follow events, continue a managed Agent session across
turns, and request a best-effort session spend limit where supported. Legatus
can also submit work through the server-hosted Multi-agent route and send a
mid-turn update through a supported steering connection.
[Managed sessions](references/agents-api.md) ·
[Responses controls](references/api-workflows.md#on-demand-responses-controls)

**Recover results after an interruption.** Save job and artifact references in
local checkpoints, identify the next status or retrieval call, and collect
available results later. For a partly completed Batch, Legatus can reconcile
completed, failed, and missing entries before preparing a selective retry.
Conflicting transfer receipts block retry preparation. Legatus flags mismatched
streamed content, incomplete tool evidence and contradictory checkpoints so
you can review them before relying on the result. It checks the prior response
ID and requested reasoning effort where applicable. A progress message alone
does not count as a final answer. Preparing a retry never submits it.
[Checkpoints](references/agents-api.md#watch-continue-and-recover) ·
[Batch recovery](references/workbench.md#recover-a-partly-completed-batch)

**Check the contents of a result.** Compare an audit with a separately
prepared set of claims and source excerpts. For exact-text Responses
batches, check that each answer belongs to the right request even if rows
arrive out of order. Compare paired runs to see individual gains, regressions,
unknowns and costs. Check the recipient and required order of actions, allow
independent steps in either order and count each billed request once. See
whether leaving out a task family reverses a comparison. Sample agreements
as well as disagreements and bound the cost of grading errors when some
references are missing. All four checks run locally with files you select.
[Worked examples](references/evaluation.md) · [Review exercises](references/battlegrounds.md)

**Structured decisions and reports.** Use Decisions for typed classifications,
choices, and scores that can route later work. Use Responses structured outputs
for generated reports or records that follow a supplied JSON schema.
[Decisions and structured outputs](references/api-workflows.md#decisions-and-structured-outputs)

**Images, audio, and live voice.** Generate or edit images, synthesize speech,
transcribe multilingual recordings, and run supported GPT-Live sessions.
The experimental Realtime speech adapter takes text and writes raw PCM
without opening a microphone. Check the returned voice and output format.
Inspect local recordings and [check the decoded audio](references/continuity.md#verify-a-local-audio-file)
with native FFmpeg, [ffmpeg.wasm](https://ffmpegwasm.netlify.app/) or
[Mediabunny](https://mediabunny.dev/) for supported PCM WAV files.
Choose a provider up front or ask for an independent read of tracks
and timing. A successful parse alone cannot establish what was said.
See [migration and limitations](references/api-workflows.md#model-and-media-transitions).
[Files, tools, and media](references/api-workflows.md#files-tools-and-media) ·
[GPT-Live and recording](references/extended-workflows.md#gpt-live-and-recording)

**Plan and check a delegation.** Prepare a review of a specific pull request
or failed GitHub Actions attempt. Compare the pinned revision, accepted
agent, service tier and spending limit with the intended job. Check a
saved event trace or signed webhook against the original resource ID.
[Worked operations](references/operations.md)

**Compare client results.** Inspect a [Codex run](references/operations.md#review-a-client-trace)
down to individual commands. Check the payer and job when switching clients.
Compare [first audio and dropouts](references/media-sessions.md#optional-data-channel-and-transport-comparison)
between WebRTC transports without starting another call.

**Optional usage diagnostics.** A separate Admin credential enables twelve
read-only usage and cost reports, including search, images, audio and storage.
Reconcile recorded Agents costs across pages, including corrections and
available list prices. Check organization and project spending limits, project rate limits,
permissions, retention, default tier
and key expiry with separate read-only calls. These reports cannot establish
remaining credit.
[Admin reports](references/platform-billing.md#optional-admin-usage-and-costs)

**Defensive reviews with Daybreak.** Check organization approval, the
named project's explicit or inherited access, the model and the requested
program. Legatus separates those observations from the provider's actual
response. Codex Daybreak and Defense Factory scans use their own access
and billing paths.
[Daybreak access and receipts](references/agents-api.md#optional-daybreak)

## Legatus OpenAI capabilities

Listed in the order most useful for everyday Legatus work. Model and feature
availability depends on the selected OpenAI project and credentials.

1. [OpenAI Responses API](references/api-workflows.md) for general analysis,
   delegation, structured outputs, and tools such as web and file search.
   Legatus can stream, submit in the background, and resume supported work.
2. [OpenAI Agents API and Workspace Agents](references/agents-api.md) for managed
   sessions, multi-step work, and retrieval of turns and artifacts.
   [Workspace Agents](references/extended-workflows.md#workspace-agents) can
   trigger configured workflows with their own credential.
3. [OpenAI Batch API and deferred work](references/deferred-work.md) for independent
   requests that can wait, with job tracking and result recovery.
4. [OpenAI Decisions API](references/api-workflows.md#decisions-and-structured-outputs)
   for classification, scoring, and routing from typed answers.
5. [OpenAI Daybreak](references/agents-api.md#optional-daybreak) for defensive
   analysis through Responses or Agents, with eligible models such as
   GPT‑6 Cyber or GPT‑6.2 Cyber. Verify Red program approval and the
   additional approval for GPT‑6.2 Cyber.
6. [OpenAI Images API](references/api-workflows.md#files-tools-and-media) for
   generation and editing with GPT‑Image 2.6 Sunburst or Flare, and local
   checks on saved image files.
7. [OpenAI Audio and GPT‑Live](references/extended-workflows.md#gpt-live-and-recording)
   for speech synthesis, transcription, and voice sessions with GPT‑Live 1.2 or 1.1,
   including capture of audio and available transcripts.
8. [OpenAI API resource operations](references/api-workflows.md#files-tools-and-media)
   for files and uploads, Conversations, vector stores, embeddings, moderation,
   API skills, and containers. Separate
   [Admin reads](references/platform-billing.md#optional-admin-usage-and-costs)
   cover recorded usage and costs with authorized admin credentials.

Run `node scripts/openai-agents.mjs catalog` for supported actions
and their local input requirements. The catalog covers part of each API schema.
For example, `embeddings.create` lists `model` and `input` under `bodyRequired`.
An empty `required` list does not guarantee that an empty request is valid. For one targeted lookup, use
`node scripts/openai-workbench.mjs discover responses.retrieve`. The
[generated action index](references/action-index.md) gives each operation,
entry point, credential and possible effects, including future scheduled work.
Confirm access on the intended project.

## Included components

Every Legatus installation includes the [skill](SKILL.md) and action catalogue,
the [Node.js and Microsoft PowerShell launchers](references/api-workflows.md),
the local [delegation and recovery tools](references/delegation.md), and the
[workbench](references/workbench.md). Result validation, runtime installation
and automated tests are part of the project.

Legatus ships a [local stdio MCP server](references/workbench.md#read-only-mcp).
Register it as `legatus-mcp` in Codex. Local reads are the default.
Use dedicated checkpoint and result directories. [Opt-in recovery](references/continuity.md#recover-by-id)
retrieves selected remote IDs and can save a private local result. It cannot
submit a job. Both per-request MCP and older initialization are supported.
[See the protocol and task options](references/workbench.md#select-an-mcp-protocol).

Product and dependency updates default to notifications. Run `node scripts/openai-agents.mjs update check` for current versions. After a managed update, `node launch.mjs update verify --expect X.Y.Z` checks the CLI and MCP through the installed launcher. The [update guide](references/updates.md) covers update policies, rollback and checking which version your AI host loaded.

## Install from source

Use stable **Node.js 22+** and compatible npm. Prefer a current supported LTS.
On Windows, `doctor` checks whether Node and the filesystem agree on file
identity. See [runtime choices and repair](references/dependencies.md) if it fails.
A standard Legatus installation in OpenAI Codex
also requires both of the following companion tools.

1. Install the [official OpenAI CLI](https://developers.openai.com/api/docs/libraries/openai-cli).
   It provides a separate API route and helps isolate failures in the primary
   transport. On Linux and macOS, make `openai` available on `PATH`. For the
   Windows PowerShell helper, place the official executable at
   `%LOCALAPPDATA%\Programs\OpenAI-CLI\bin\openai.exe`. Check `openai --version`
   or run the Windows executable by its full path.
2. In Codex, install the [OpenAI Developers plugin](https://developers.openai.com/learn/developers-codex-plugin)
   to get its **OpenAI Platform** app. The app can show account information
   that helps plan and diagnose API work, including remaining API credits,
   organization context and usage. If the app is unconnected, the agent
   should offer a one-time, strong recommendation to sign in and explain why.
   Sign-in is the user's choice. API calls still work, but the agent lacks
   direct visibility into key account data for planning credit use.
   See [Platform billing and diagnostics](references/platform-billing.md).

The core HTTP and SDK paths use their own project credential and also work in
headless environments or agent hosts without the Platform app.

Install the locked [OpenAI JavaScript and TypeScript SDK](https://github.com/openai/openai-node)
together with [Ajv](https://github.com/ajv-validator/ajv),
[saxes](https://github.com/lddubeau/saxes) and
[gpt-tokenizer](https://github.com/niieani/gpt-tokenizer).
Run the following commands at the checkout root.

```text
npm ci --prefix scripts/agents-sdk --ignore-scripts --omit=optional
node scripts/setup-portable-media.mjs install
node scripts/openai-agents.mjs doctor
node scripts/openai-agents.mjs qualify
node scripts/openai-workbench.mjs tokens.local o200k_base README.md
```

**ffmpeg.wasm and Mediabunny are required.** The installer verifies and
reuses a [per-user media pack](references/dependencies.md#required-portable-media-readers)
shared with DevAiAye. The updater tracks both packages. The PowerShell
runtime installer includes this step. No global PATH changes are needed.
Upgrading from 0.1.43 or earlier? Follow the
[first upgrade steps](references/updates.md#portable-media-updates).
With a custom directory the old updater can check the wrong pack.

`qualify` checks both readers with real WAV bytes and uses a synthetic transport. No API key or billable work is needed.
Check the local Legatus version with `node scripts/openai-agents.mjs version`
or `pwsh -NoProfile -File scripts/openai-agents.ps1 version`. Both read the
release metadata without initializing the SDK. The GitHub release adds a
`v` prefix to that version.
For Codex, place this skill folder under `~/.agents/skills/legatus`
or `.agents/skills/legatus` inside a project, then
[register the bundled MCP](references/workbench.md#read-only-mcp) from that
installed copy. Invoke `$legatus`. Other agents can use the same scripts and
instructions where their client supports local tools.

## Call and recover

The Node entry reads a single UTF-8 JSON invocation from stdin and emits
JSON Lines. Provision an OpenAI project API key through `OPENAI_API_KEY` in
the process environment before a live call. Use the appropriate project
for model, feature, quota and billing access. Workspace Agents use a separate
credential. See [API operations](references/api-workflows.md) for the local
launcher and [recovery guidance](references/agents-api.md) for receipts.
For a diff or other review material, include the content or an explicit file
input in the request. See [Prepare review inputs](references/api-workflows.md#prepare-review-inputs).

Use the [read-only MCP](references/workbench.md#read-only-mcp) to find actions
and inspect configured local checkpoints or result files. Submit, poll, and
retrieve provider jobs through the CLI or another supported API route.

```sh
printf '%s\n' '{"action":"models.list"}' | node scripts/openai-agents.mjs
```

In PowerShell use `'{"action":"models.list"}' | node scripts/openai-agents.mjs`.

Check the action's `exampleRequest` where available and verify conditional
fields against the current API reference. After a call, distinguish acceptance
from usable output. For example, a completed Response can contain only a
refusal. See [how to decide what to use](references/api-workflows.md#decide-what-to-use).
The outer invocation has an `action`, optional `id`, and a `request`
object for API parameters. Omitting `request` means `{}`. Set
`timeoutSeconds` to an integer from 1 to 86400 to select the local deadline.
Default deadlines depend on the action. Local fields such as `inputFile`,
`outputFile`, `checkpointPath` and `eventFile` belong to the outer invocation.
Prefer absolute paths. The PowerShell launcher resolves relative paths against
its current filesystem directory.
Misspelled outer fields fail before dispatch. API parameters stay inside
`request`. Supply one body. The adapter field `rawRequest` carries an already
serialized JSON body and may coexist only with an absent, null or empty
`request`. For example, a Workspace idempotency key belongs in the outer
invocation and uses `-IdempotencyKey` in PowerShell.
`responses.retrieve` and `responses.multiagent.retrieve` accept `starting_after`
when `stream` is true. A new Responses request establishes its own stream
history. Use the same route that owns the stored response.

The PowerShell launchers, buffered API helper, queue and checkpoint inventory
are also available. Prefer supported PowerShell 7.6 LTS or newer. The
technical minimum is 7.4 on macOS/Linux and 7.2 on Windows.
These use the same Node API implementation for SDK calls. On macOS/Linux,
the launcher reads the scoped environment key. On Windows, the existing
Credential Manager default is kept and `-CredentialSource Environment` on the
SDK launcher selects the environment explicitly.

```text
pwsh -NoProfile -File scripts/Install-OpenAiRuntime.ps1
pwsh -NoProfile -File scripts/openai-agents.ps1 doctor
```

The versioned installer keeps qualified SDKs in user state. The direct Node
entry uses the SDK installed in the checkout. See [runtime maintenance](references/runtime-maintenance.md)
for updates, offline installation and separate state roots, and
[delegation](references/delegation.md) for queue and recovery.

## Optional tools

- [OpenAI Codex Security CLI](https://learn.chatgpt.com/docs/security/cli/reference)
  runs defensive repository reviews from a local checkout and returns
  findings and coverage for inspection. Legatus can call it through its
  native or Windows WSL route.
- [OpenAI Plugin Eval](SKILL.md#optional-integrations) is an optional static
  review tool for local Codex skills and plugins. Treat its scores as estimates.
- [OpenAI Daybreak Defense Factory](references/funding.md#daybreak-defense-factory)
  provides optional on-demand scan status, findings and allowance checks in a
  connected Codex host. Its allowance belongs to the scan service.
- [OpenAI tiktoken](SKILL.md#token-counts) is the preferred local text
  counter when Python and the matching dictionary are available. For request
  framing, use the appropriate API input-count operation.
- [FFmpeg](https://ffmpeg.org/) supplies the optional native decoding path in
  `audio.verify`. Use [audio.decoder](references/dependencies.md#reuse-a-media-installation)
  to test an existing installation and optionally its ffprobe companion.
- [OpenAI Tunnel Client](https://github.com/openai/tunnel-client) is optional
  for controlled network access. Discovering it never opens a tunnel.

## Test

For incidental live API checks the AI initiates for its own workflow, consider
[daily complimentary-token models](references/platform-billing.md#choosing-a-model-for-live-api-tests)
when they can adequately perform the check.

```text
node scripts/run-tests.mjs --qualify
pwsh -NoProfile -File scripts/tests/qualify-powershell.ps1
pwsh -NoProfile -File scripts/tests/runtime-repair.test.ps1
python .github/scripts/qualify-release.py
```

These checks use synthetic requests and local fixtures. The runtime repair
test installs the pinned SDK in temporary state and needs the package registry
or an npm cache. Python release tests require Git and Node.js. No project key
or billable OpenAI work is needed.

For hands-on checks use the [four offline examples](references/evaluation.md)
and [review exercises](references/battlegrounds.md), including
[operational checks](references/battlegrounds.md#release-challenges-for-operational-checks).
The exercises
include human judgments and optional live work outside the automated suite.

`node scripts/run-tests.mjs --list` shows the files selected by discovery.
Qualification checks them against an independent inventory, requires named
top-level cases to run and limits skips to documented platform exceptions.
Keep those cases as directly registered, nonempty tests with literal names.
Selected suites also check the scenarios they finished. The HTTP tests run
the pinned SDK against a local transport and compare actual requests with a
separate route table. A passing test name alone cannot establish that its
assertions cover the intended behavior. Try changing the behavior in an
isolated copy and check that the corresponding test fails for that reason.

The [CI matrix](.github/workflows/portability.yml) qualifies a single source
ZIP on Windows, macOS and Linux at the Node minimum and on newer releases,
including a Node 24 and npm 12 trial. It also checks native Linux and Windows
ARM64 and Intel macOS with a smaller, explicit test set. Isolated official
MCP clients exercise both protocol generations. The [release guide](references/releases.md)
covers the component inventory, evidence and publication checks.
A development run without `--qualify` can skip PowerShell cases when the
shell is absent. Treat that integration as untested. A startup error, old
version or timeout needs separate diagnosis.

## Field examples

For AI agents learning Legatus, see [worked examples](references/field-examples.md)
of remote audits, credit evidence, long-running Astra work, rate limits and
checkpoint-based recovery.

## Responses API as a remote lab

Legatus can send work to OpenAI and collect the result later. When a task
needs a terminal or a place to create files, a supported tool can also give
the model a temporary execution environment. Choose the environment by what
the task needs to do.

- **Remote model work.** A Responses request can review a supplied diff,
  analyze data already in the prompt, or write a structured report. Use
  `background` for a supported long-running request, save the Response ID,
  and retrieve its status and result with the same project credential.
  Background mode governs delivery. A terminal comes from a separate tool. The DevAiAye audit on Astra Max used this route for static
  source review split into independent parts.
- **A temporary remote lab.** Hosted Shell and Code Interpreter can work in
  OpenAI-managed containers. Use Hosted Shell for terminal-based processing
  and Code Interpreter for Python analysis. Typical tasks include comparing
  structured files, running calculations, or producing a report that needs
  to be downloaded as a file. The VM comparison is useful for thinking
  about files, processes and isolation. OpenAI manages the container and its
  lifetime. Hosted Shell runs commands non-interactively and without `sudo`.
  Check the chosen
  tool's capabilities before assuming network access or a particular runtime.
- **A remote workspace across several turns.** A supported Agents API
  session can keep the work in one conversation and use a sandbox when
  execution needs continuity. Track which turn produced each result and
  collect its artifacts through the session's own interface. Session state
  and sandbox files have separate lifecycles.

For an artifact-producing task, tell the model what files to deliver. Record
the job ID and the returned container and file references, or the session and
artifact references. Download the actual bytes while the environment still
has them and verify the format, contents and expected scope. In one Legatus
audit, the final response pointed to a report in a Responses container.
Collecting the report required a separate download. This pattern keeps
execution, delivery and verification visible as separate steps.

[Background](https://developers.openai.com/api/docs/guides/background) ·
[Hosted Shell](https://developers.openai.com/api/docs/guides/tools-shell) ·
[Code Interpreter](https://developers.openai.com/api/docs/guides/tools-code-interpreter) ·
[Agents API](https://developers.openai.com/api/docs/guides/agents-api/overview)

### Reading a partial result

[Recovery and review](references/continuity.md) distinguish a job that
finished from a result ready for use. For interrupted or expired batches,
inspect the counts and file references before retrying. Unresolved requests
may already have started. New review approvals also check branch identity
and conflicting session evidence.

## License and contributions

Legatus is released under the [MIT License](LICENSE).

Even a small voluntary contribution is appreciated. AI tokens aren't cheap. 🤷🏻
[Buy me a coffee](https://buymeacoffee.com/draciste)

## Disclaimer

Legatus is offered on an **“as is”** basis under the [MIT License](LICENSE).
Anyone using it assumes the risks of their deployment. MIT permits commercial
use, forking and redistribution. Support is voluntary.

- **Liability.** The MIT License's warranty and liability provisions apply to
  Legatus, including its use to submit jobs, work with files and invoke
  connected tools.
- **Support and maintenance.** Responses to questions, bug and security
  fixes, maintenance and future releases are at the maintainer's discretion.
  Users should plan for those services to be unavailable.
- **Production use.** Before deploying Legatus, evaluate it in your own
  environment. You are responsible for validating the selected account and
  permissions, protecting credentials and data, retaining needed backups,
  testing workflows and observing your organization's rules and applicable law.
- **Independent project.** Legatus is developed independently of OpenAI and
  the other vendors whose services or tools it works with. Product and company
  names identify compatibility and remain the property of their respective
  owners. Contact the Legatus maintainer for project-specific issues.
- **Published test results.** Tests and compatibility notes apply to the
  versions and conditions they document. Evaluate suitability for your own
  deployment before relying on those results.
- **Forks and redistribution.** You may redistribute or fork Legatus, including
  commercially, under the MIT terms. The people distributing those versions
  are responsible for their changes and any support they choose to offer.
