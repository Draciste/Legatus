# Legatus changelog

The [first GitHub source import](https://github.com/Draciste/Legatus/commit/7ca67c1df9d02b63a71c7c64b1eabce37c3afa1a)
was committed on 24 November 2026. That snapshot did not declare a Legatus
product version. Its `1.0.0` referred to the private SDK transport package.
The first numbered product release was [v0.1.0](https://github.com/Draciste/Legatus/releases/tag/v0.1.0)
on 29 November 2026. The documented checkpoints below cover development
before that tag.

## Release history

For available downloads, check [GitHub Releases](https://github.com/Draciste/Legatus/releases). A local build may appear here before publication.

| Version | Date (UTC) | Main changes |
| --- | --- | --- |
| [0.1.47](#changes-in-0147) | 2027-01-01 | Verify audio with shared ffmpeg.wasm and Mediabunny readers. Keep their location across updates. Upgrading from 0.1.43 or earlier? Prepare the pack first and use the new updater for custom locations. |
| [0.1.46](#changes-in-0146) | 2027-01-01 | Candidate only. Follow-up testing found that a background check could inspect the default media directory instead of the selected one. |
| [0.1.45](#changes-in-0145) | 2027-01-01 | Candidate only. Additional testing revealed a mismatch between the media directories used by tests and the CLI. |
| [0.1.44](#changes-in-0144) | 2027-01-01 | Candidate only. The portability checks failed before publication. |
| [0.1.43](#changes-in-0143) | 2026-12-29 | Preview a Responses call without a token forecast. Report incomplete counts by field in the CLI and MCP. |
| [0.1.42](#changes-in-0142) | 2026-12-29 | Add an offline backup for local token counts. Fix MCP discovery, Windows file checks and time zone handling. Verify dependencies and publish component inventories. |
| [0.1.41](#changes-in-0141) | 2026-12-28 | Expand API, MCP, media and funding checks. Fix Windows startup and result discovery. Separate local timeouts from unconfirmed API writes. |
| [0.1.40](#changes-in-0140) | 2026-12-28 | Check MCP tasks, citations and media sessions. Expand API coverage, review workflows, funding checks, portable setup and regression tests. |
| [0.1.39](#changes-in-0139) | 2026-12-28 | Check job identity, review scope and Live session changes before accepting results. Strengthen Batch and file recovery, cost and credit checks, verifier repair, rollback and offline tests. |
| [0.1.38](https://github.com/Draciste/Legatus/releases/tag/v0.1.38) | 2026-12-26 | Stop expired Live media and mismatched review sessions. Bind CI attempts, branch names, program results, time evidence and Batch inputs. Preserve partial counts and file references. Check pagination, cache context, individual request pricing and credit evidence. Improve Czech and English discovery. |
| [0.1.37](https://github.com/Draciste/Legatus/releases/tag/v0.1.37) | 2026-12-25 | Require matching Live settings before sending media, preserve caption boundaries, verify tool output, Batch and review recovery, prevent repeated review submissions, and check cost intervals, per-request pricing, funding conflicts, model notices and client versions. Add six Battleground scenarios and 30 regression tests. Qualify offline refresh with both accessor and value forms of fetch. |
| [0.1.36](https://github.com/Draciste/Legatus/tree/v0.1.36) | 2026-12-25 | Tagged candidate only. Node 22.0.0 rejected the refresh test fixture on Windows and Linux. No release assets were published. |
| [0.1.35](https://github.com/Draciste/Legatus/releases/tag/v0.1.35) | 2026-12-25 | Validate recovered outputs consistently and resume interrupted deliveries with [durable receipts and acknowledgements](https://github.com/Draciste/Legatus/blob/v0.1.35/references/continuity.md). Check Live media choices before binding tracks, recheck GitHub review scope, preserve model notices and distinguish conflicting funding evidence. Improve bilingual action discovery, precise deadlines, cost diagnostics and local subtitle export. |
| [0.1.34](https://github.com/Draciste/Legatus/releases/tag/v0.1.34) | 2026-12-25 | Recover accepted work across restarts, track turn deadlines and distinguish requested media from delivered evidence. Add [scoped GitHub reviews, remote MCP reads, signed event reconciliation, workload identity, Live video, cost and cache comparisons](https://github.com/Draciste/Legatus/blob/v0.1.34/references/continuity.md). Watch model retirements and funding capabilities, inspect project limits and verify discovery and interface contracts across platforms. |
| [0.1.33](https://github.com/Draciste/Legatus/releases/tag/v0.1.33) | 2026-12-25 | Price long requests individually, distinguish inherited tiers and daily allowances, honor Batch retry vetoes and preserve timeout evidence. Upgrade the OpenAI SDK and make image edit retention explicit. Check Live 1.2 negotiation, tool configuration, agent identity, file indexing and skill downloads. Add [GitHub review preparation, cost reconciliation, project diagnostics, event checks and migration guidance](https://github.com/Draciste/Legatus/blob/v0.1.33/references/operations.md). Support optional MCP tasks for local checkpoint reads and expand cross-platform regression coverage. |
| [0.1.32](https://github.com/Draciste/Legatus/releases/tag/v0.1.32) | 2026-12-22 | Reconcile Batch file identities, conflicting rows and completion evidence before recovery. Reject repeated MCP approval decisions in a request and respect retry delays. Add grouped audit evidence, event dependencies, receiver checks, itemized costs and grading error bounds. Include [21 worked variants](https://github.com/Draciste/Legatus/blob/v0.1.32/references/battlegrounds.md#worked-variants) and [offline examples](https://github.com/Draciste/Legatus/blob/v0.1.32/references/evaluation.md). |
| [0.1.31](https://github.com/Draciste/Legatus/releases/tag/v0.1.31) | 2026-12-22 | Add offline review of audit claims and exact Batch answers, paired trials and grader calibration. Preserve execution evidence across stream interruption and recovery. Flag cancellation races. Include [worked examples](https://github.com/Draciste/Legatus/blob/v0.1.31/references/evaluation.md), [40 review exercises](https://github.com/Draciste/Legatus/blob/v0.1.31/references/battlegrounds.md) and stronger cross-platform qualification. |
| [0.1.30](https://github.com/Draciste/Legatus/releases/tag/v0.1.30) | 2026-12-18 | Verify recovery and planning decisions, add Agents outcome checks, usage reports and experimental Realtime speech. Correct Unix job pagination when new checkpoints arrive and reject inconsistent Batch receipts. Upgrade the OpenAI SDK and strengthen cross-platform qualification. |
| [0.1.29](https://github.com/Draciste/Legatus/tree/v0.1.29) | 2026-12-18 | Source tag only. Superseded before distribution after Linux caught a job pagination regression. Verify job, stream and Batch recovery evidence. Improve command discovery, token budgets, pricing, model retirement checks and update diagnostics. Add Agents outcome evaluation reads, usage reports and experimental Realtime speech. Upgrade the OpenAI SDK and strengthen cross-platform test qualification. |
| [0.1.28](https://github.com/Draciste/Legatus/releases/tag/v0.1.28) | 2026-12-17 | Add read-only discovery and per-row Batch previews. Respect explicit prohibitions and help requests across the catalog. Check credit freshness, tool results, citations, stream events and Batch context. Improve Windows date filtering, result pagination and cross-platform regression tests. |
| [0.1.27](https://github.com/Draciste/Legatus/tree/v0.1.27) | 2026-12-17 | Source tag only. Superseded before distribution by 0.1.28 after further discovery tests. Preserve scoped actions and credit evidence. Detect conflicting tool results, citations, stream events and checkpoints. Check context and reasoning effort before preparing Batch retries. Correct Windows result dates and pagination. Expand cross-platform regression tests. |
| [0.1.26](https://github.com/Draciste/Legatus/releases/tag/v0.1.26) | 2026-12-16 | Reconcile conflicting credit and job records, verify streamed and tool results, guard Batch retries, and improve multilingual discovery, result listing and update diagnostics. |
| [0.1.25](https://github.com/Draciste/Legatus/releases/tag/v0.1.25) | 2026-12-16 | Check Batch recovery, tool results and stream evidence. Distinguish observed credit from estimates and unknown balances. Strengthen discovery, pagination and release tests. |
| [0.1.24](https://github.com/Draciste/Legatus/releases/tag/v0.1.24) | 2026-12-16 | Detect hidden line-ending changes and check release paths and bytes against the tagged Git tree. |
| [0.1.23](https://github.com/Draciste/Legatus/releases/tag/v0.1.23) | 2026-12-14 | Verify SDK capabilities and complete offline qualification before selecting a runtime. |
| [0.1.22](https://github.com/Draciste/Legatus/releases/tag/v0.1.22) | 2026-12-13 | Check local update inventory file type and size. Verify why reminder decisions are rejected and preserve previous settings. |
| [0.1.21](https://github.com/Draciste/Legatus/releases/tag/v0.1.21) | 2026-12-13 | Control update reminders per version. Verify SDK routes and release tests. Improve model, tool and Batch checks, job recovery, forecasts, discovery and installation identity. |
| [0.1.20](https://github.com/Draciste/Legatus/releases/tag/v0.1.20) | 2026-12-12 | Validate model names, response content and Batch identity across transports. Separate resource acceptance, usage and readiness. Plan context headroom, check job startup, preserve precise MCP timestamps and verify installed files before launch. Expand catalog examples, bilingual discovery and media checks. |
| [0.1.19](https://github.com/Draciste/Legatus/releases/tag/v0.1.19) | 2026-12-05 | Qualify MCP before the first managed selection, reuse a pinned offline validator for legacy releases, and recover older installations with a current updater. |
| [0.1.18](https://github.com/Draciste/Legatus/releases/tag/v0.1.18) | 2026-12-05 | Bind streamed tool identities and citations to the terminal result, distinguish usable output from provider completion, and verify Batch results against their original requests. Validate qualification calls against MCP schemas. Add exact result metadata and bounded scan continuation. Improve action discovery, capacity evidence and submillisecond time comparisons. |
| [0.1.17](https://github.com/Draciste/Legatus/releases/tag/v0.1.17) | 2026-12-04 | Reconcile SSE envelopes, completed parts and terminal output. Check Batch output separately from collection and ID matching. Preserve corrupted legacy checkpoints and bound paged scans. Add metadata-only result inventory, improve action discovery, compile MCP schemas and call the candidate catalogue before activation. Distinguish sampled TPM from whole-plan estimates and preserve Health Alert measurement scope. |
| [0.1.16](https://github.com/Draciste/Legatus/releases/tag/v0.1.16) | 2026-12-04 | Reconcile streamed output with terminal Responses, reject unsupported Workspace fields before dispatch, and recover checkpoints under legacy filenames. Improve intent discovery, add verified model lookup and paged MCP reads, distinguish incomplete Batch content, expire daily-credit evidence at UTC midnight, and separate SDK runtime observations by launcher. Require named regression cases across the release matrix. |
| [0.1.15](https://github.com/Draciste/Legatus/releases/tag/v0.1.15) | 2026-12-03 | Review funding and scan availability by service and account. Diagnose hard spend limits, workspace credits and transient capacity independently. Add Health alert reads, prepared Responses input counts, an explicit native count fallback, Agents session configuration updates and image edits by existing references. Publish updated guidance and qualify OpenAI SDK 7.69.0. [Notes](references/funding.md) |
| [0.1.14](https://github.com/Draciste/Legatus/releases/tag/v0.1.14) | 2026-12-03 | Verify complete mutation acknowledgements and durable response results. Bind job cursors and stream recovery to the observed local source, reserve artifact destinations before dispatch, and improve Batch validation, request forecasts, and update recovery. [Notes](references/workbench.md) |
| [0.1.13 candidate](https://github.com/Draciste/Legatus/tree/v0.1.13) | 2026-12-03 | The [portability run](https://github.com/Draciste/Legatus/actions/runs/47179257850) caught a Windows checkpoint test comparing path spellings. Corrected in 0.1.14. |
| [0.1.12](https://github.com/Draciste/Legatus/releases/tag/v0.1.12) | 2026-12-03 | Verify HTTP read completeness and expired Batch results before declaring collection complete. Diagnose unreadable update observations and individual dependency retries. Improve local job cursor validation, MCP entry verification, and workflow discovery. [Notes](references/workbench.md) |
| [0.1.11](https://github.com/Draciste/Legatus/releases/tag/v0.1.11) | 2026-12-03 | Page through local jobs with a stable cursor. Keep local discovery and result recovery available if maintenance is damaged. Explain ambiguous job queries, verify the MCP tool set and report effective update policy and partial dependency checks. [Notes](references/workbench.md) |
| [0.1.10](https://github.com/Draciste/Legatus/releases/tag/v0.1.10) | 2026-12-03 | Notify about new releases and dependency versions by default. Verify CLI and MCP after a managed update or rollback. Keep offline version checks, diagnostics and runtime repair available when the updater is missing, including through PowerShell. [Notes](references/updates.md) |
| [0.1.9 candidate](https://github.com/Draciste/Legatus/tree/v0.1.9) | 2026-12-03 | The [portability run](https://github.com/Draciste/Legatus/actions/runs/47053726335) caught an offline repair failure across all three operating systems. The fix ships in 0.1.10. |
| [0.1.8](https://github.com/Draciste/Legatus/releases/tag/v0.1.8) | 2026-12-02 | Update the pinned OpenAI SDK from 7.65.0 to 7.68.0. Distribute the same verified ZIP tested on Windows, macOS and Linux, with source identity, a file inventory and checksums. Include the credit, deferred-work and recovery documentation updates since 0.1.7. |
| [0.1.7](https://github.com/Draciste/Legatus/releases/tag/v0.1.7) | 2026-11-30 | Require an explicit opt-in for CLI-managed Responses retries. Anchor Linux artifact staging, publication and cleanup to a verified directory. |
| [0.1.6 candidate](https://github.com/Draciste/Legatus/tree/v0.1.6) | 2026-11-30 | Candidate for the same changes. The Linux permission test fixtures needed to follow directory-descriptor paths before release. |
| [0.1.5](https://github.com/Draciste/Legatus/releases/tag/v0.1.5) | 2026-11-30 | Validate original UTF-8 bytes and exact numbers in SSE. Reject ambiguous Batch counts and incomplete File metadata. Validate typed Decisions requests, compare transcription timing with measurable source audio, preserve well-formed Live transcripts, and separate Workspace acceptance from status and link verification. |
| [0.1.4](https://github.com/Draciste/Legatus/releases/tag/v0.1.4) | 2026-11-29 | Preserve exact token values across HTTP, SSE, WebSocket and PowerShell. Verify Admin buckets and token totals, requested vector-store attachments, Batch and File metadata, Conversations, Decisions, transcript annotations, provenance dates and conflicting storage receipts. |
| [0.1.3](https://github.com/Draciste/Legatus/releases/tag/v0.1.3) | 2026-11-29 | Preserve the effective Responses storage setting across recovery. Verify returned page limits, Admin time windows and token totals, vector-store readiness, Decisions and attachment acknowledgements, transcript timestamps, compaction output IDs, and buffered result types. |
| [0.1.2](https://github.com/Draciste/Legatus/releases/tag/v0.1.2) | 2026-11-29 | Mark vector-store creation as able to start indexing when `file_ids` is non-empty. Keep index readiness separate from request admission. |
| [0.1.1](https://github.com/Draciste/Legatus/releases/tag/v0.1.1) | 2026-11-29 | Align the product manifest, CLI, MCP, and private runtime package versions. Report the catalogue fingerprint separately and check tag consistency in CI. |
| [0.1.0](https://github.com/Draciste/Legatus/releases/tag/v0.1.0) | 2026-11-29 | First tagged source release. Includes the portable API launcher and skill, read-only MCP, the verified-effects and recovery work below, and documented ways to pass review inputs explicitly. |

## Changes in 0.1.47

This release includes [0.1.44](#changes-in-0144), [0.1.45](#changes-in-0145)
and [0.1.46](#changes-in-0146).

- Install and check the required ffmpeg.wasm and Mediabunny readers in
  the same per-user store as DevAiAye. Choose either reader directly when
  it supports the request. Native FFmpeg remains available. See
  [dependencies](references/dependencies.md) and [updates](references/updates.md).
- Preserve `DRACISTE_MEDIA_HOME`, `DRACISTE_MEDIA_SEED` and the applicable
  system directory in update workers. A scheduler needs these settings
  in its own environment. The default update mode remains notification.
- Discard stale dependency observations when the selected store, release
  or tools change. Retain independent host evidence and service retry
  limits. Report recognized media failures by reader and code.
- Keep media setup and checks usable during partial runtime repair without
  the updater. A matching verified shared pack can be reused.
- Follow the [first upgrade steps](references/updates.md#portable-media-updates)
  for installations through 0.1.43. With a custom media directory, use
  the new updater to avoid checking a different pack.

## Changes in 0.1.46

The [qualification tag](https://github.com/Draciste/Legatus/tree/v0.1.46)
was not published as a release. Its changes ship in [0.1.47](#changes-in-0147).

- Distinguish files in use, permission failures and other I/O errors from
  missing or damaged portable media dependencies. Recheck both readers
  before replacing a directory during explicit repair.

- Check the same media directory in isolated qualification tests and the
  actual CLI, including custom user directories. A missing selected pack
  must fail even if another working copy exists in the default location.
  Verify both the current runtime contract and the earlier tokenizer checks.

- Update the verifier's transitive `minimatch` dependency to 11.0.33
  for [CVE-2026-162207](https://github.com/advisories/GHSA-p9q2-3w37-w9wr)
  and refresh the verified file inventory.
- Finish each dedicated media worker after its complete reply has drained.
  Disable background V8 tasks in that child and retain bounded, phase-specific
  timeout evidence. Recheck permissions before reusing a shared pack.
- Exercise both an empty download and a staged download at the real
  deadline. Verify the write order, cleanup and safe reuse of the path.
- Stream local tokenizer inputs with backpressure so a large input and a
  slow reader leave the parent responsive. Counts remain bound to the
  original UTF-8 bytes and the selected encoding.
- [Verify a local audio file](references/continuity.md#verify-a-local-audio-file)
  with ffmpeg.wasm, Mediabunny or an available native FFmpeg. Use the
  second reader to compare evidence on the same bytes. Inspect sample
  counts when a stream and a seekable input handle padding differently.
- Install [both required portable readers](references/dependencies.md#required-portable-media-readers)
  once per user and package set. DevAiAye can reuse the same files.
  Qualification checks both decoders on a known WAV sample. Mediabunny
  decoding here covers mono 24 kHz signed 16-bit PCM WAV.
- Follow the [upgrade instructions](references/updates.md#portable-media-updates)
  when moving from 0.1.43 or earlier. The updater checks package releases
  and the FFmpeg patch level embedded in the WebAssembly build.
- Resolve a circular dependency that could interrupt a live CLI check when
  OpenAI published a changed interface specification.
- Keep the workbench quiet on Node 22.0 when reading media pins. Read
  bounded tokenizer input before reporting an unavailable dictionary so
  the caller can finish writing even when the pipe is small.

## Changes in 0.1.45

The [candidate](https://github.com/Draciste/Legatus/tree/v0.1.45) completed
the [portability checks](https://github.com/Draciste/Legatus/actions/runs/53171540921)
after retries. In an isolated Debian environment, two test subprocesses
looked for media in the account's default directory instead of the selected
home. On Windows, the same tests could pass using a different installation.
No release was published for this tag. See [0.1.47](#changes-in-0147).

## Changes in 0.1.44

The [tag](https://github.com/Draciste/Legatus/tree/v0.1.44) introduced
shared media readers. It did not pass the [portability checks](https://github.com/Draciste/Legatus/actions/runs/53151454664).
No release was published for this tag. See [0.1.47](#changes-in-0147).

## Changes in 0.1.43

- Run [work.plan](references/planning.md#try-a-local-plan) or MCP `plan_work`
  with an action, sanitized request and project scope. Inspect the input-count
  route, access conflicts, deadlines and recovery before estimating tokens.
- Leave token cost, context fit, daily coverage and capacity unverified until
  both counts are available. Keep free-only and policy blocks in place.
  An incomplete forecast identifies the field to correct.
- Exercise the [S22b comparison](references/battlegrounds.md#streams-limits-and-accounting)
  across the command line and pinned JavaScript and Python MCP clients.
  The separate `estimate` command still requires both token counts.

## Changes in 0.1.42

- Count local UTF-8 text with `tokens.local`. Legatus tries OpenAI tiktoken
  with verified cached data first. Every full installation includes
  `gpt-tokenizer` as the offline
  backup. The result identifies the engine and any fallback reason.
  Use `responses.inputtokens` for the entire supported API request.
- Restore tool discovery for MCP clients using `2026-07-28`. Identify the
  responding process, its installation and when to reconnect. Keep all four
  earlier protocol versions and the existing permission profiles.
- Distinguish broken file identity on Windows from changed output files.
  Check the selected Node, npm, runtime packages and Python tables. Repair
  damaged dependencies without treating a different process as updated.
- Track public changes to OpenAI prices, terms, model availability, API
  definitions and time zone data. Resolve scheduled local times with
  reviewed IANA rules. Account eligibility still needs independent evidence.
- Report which FFmpeg executable decoded the audio and distinguish a
  successful decode from checks on the file structure.
- Verify the installer and portable Node without the main SDK. Test real
  MCP clients in isolation. Publish CycloneDX and SPDX inventories with
  source digests and evidence for the release assets.

See the [dependency guide](references/dependencies.md) and
[public reference checks](references/public-sources.md) for setup and limits.

## Changes in 0.1.41

This is the public successor to 0.1.38. It includes the
[0.1.39 checkpoint](#changes-in-0139) and the [0.1.40 candidate](#changes-in-0140).
The 0.1.40 tag failed Windows qualification and has no published release.

- Expand the API catalog, verify citations and media output, and check model,
  project and funding evidence. Support the 2026-07-28 MCP protocol
  alongside four earlier versions.
- Resolve alternate Windows path spellings at startup. Verify directory
  identities during scans and keep task storage isolated. Report unavailable
  Windows timestamps separately from an empty result page.
- Check time budgets after local writes and before dispatch. Preserve evidence
  of uncertain effects if an API write already started.
- Cover native directory aliases, delayed timestamp collection, slow checkpoint
  writes and missing responses in the regression suite.

## Changes in 0.1.40

This release includes the [0.1.39 development checkpoint](#changes-in-0139).
There was no separate public release of 0.1.39.

- Negotiate the 2026-07-28 MCP protocol while retaining four earlier versions.
  Track supported local tasks across restarts and check cancellation, expiry
  and ownership before returning results.
- Keep citations aligned with Unicode text through streaming, Batch and
  PowerShell. Preserve response context across compaction, dialogue turns
  and multiple participants. Compare structured answers and function
  arguments with the requested schema.
- Review Live and Realtime sessions using separate evidence for audio,
  video, receipt and shutdown. Add speech translation, transcription
  controls and explicit checks for pauses and final usage.
- Extend [resource support](references/resources.md) and check scope,
  pagination, source identity and returned files. Offer 222 indexed actions
  plus 65 local helpers. Keep review and planning separate from execution.
- Check cost estimates, cache reuse, credit eligibility and rate limits
  against the selected project, tools and model. Keep unverified funding
  visible. Verify review, CI, identity and webhook evidence at its source.
- Improve CLI discovery, interface comparison, migration, rollback and
  portable setup. Expand [Battleground scenarios](references/battlegrounds.md)
  and the pinned qualification suite across Node, PowerShell and Python.

## Changes in 0.1.39

- Keep the original job identity through retrieval, MCP task results and restarts.
  Flag mismatched responses and stalled queue pages before using their contents.
- Check CI attempts, pull request scope, review session identity and spending
  limits before acting on results. Keep evidence of failed submissions and
  distinguish webhook deliveries from the events they announce.
- Validate Live session changes before sending media. Check the returned voice,
  history and per-call video evidence. Keep track ownership with the caller.
  Use `audio.verify` for an additional local decode check with FFmpeg.
- Reject invalid image and embedding inputs before dispatch. Preserve partial
  Batch counts and retry evidence. Check multipart acknowledgements, file
  identity and ZIP integrity before reporting success.
- Check individual request lengths, Costs pages and credit observations.
  Explain when the account cannot change tools dynamically. Keep measured
  cache use separate from price estimates and confirmed credit balances.
- Repair incomplete verifier installations from pinned package contents.
  Recheck the selected version during rollback. Diagnose unavailable
  PowerShell and offline token data. Improve Czech and English discovery.
- Add 28 [Battleground scenarios](references/battlegrounds.md) and 66
  top-level Node tests, with additional PowerShell and Python controls.

## Changes in 0.1.25

- Compare Batch input and output file identities, error rows and storage
  choices before preparing a retry. Preserve the original material for review.
- Check tool output, pending client work, citation changes, resumed streams,
  conversation items and ordered file listings. Preserve output kinds in
  PowerShell checkpoints and reconcile conflicting terminal observations.
- Check current API credit through OpenAI's signed-in billing website. As of
  16 December 2026 the signed-in OpenAI Developers plugin in Codex is the
  only partial AI alternative we have verified. We hope OpenAI will support
  direct reads. The offline `review_funding` MCP tool and `funding` command
  separate observations, estimates and unknowns, and flag new read contracts.
- Add a compact local catalog. Improve Czech and English action discovery,
  restricted reads and result pagination across case-insensitive volumes.
- Check quota sources, cached and predicted tokens, numeric transcripts,
  WAVE frames, update timestamps and macOS scheduler arguments.
- Strengthen release tests against inherited filters, duplicate inventory
  keys, misplaced skips, empty callbacks and missing single-submission checks.

## Changes in 0.1.24

- Report physical CRLF and mixed line endings in checkouts even when Git
  normalizes the files. Check the raw staged bytes before a build.
- Compare the portable ZIP with the tagged Git objects during packaging and
  publication. Preserve explicit binary fixtures and verify revision expansion.
- Exercise local attribute overrides and archives whose modified contents
  still agree with their own checksums.

## Changes in 0.1.23

- Check every SDK route during offline qualification and detect conflicts
  between a runtime manifest and its lock. An older or newer complete runtime
  can qualify using its own locked versions.
- Require matching doctor and qualification results for updates. Check all
  expected synthetic cases, SDK identity and transport counts. Reject incomplete
  evidence in the PowerShell installer as well.
- Show version differences for dependencies and installed optional tools.
  Exercise missing methods, incomplete checks and rollback in the test suite.

## Changes in 0.1.22

- Use the same regular-file and size checks for the external installation
  inventory as for other update metadata before comparing its digest.
- Verify rejection reasons for invalid reminder options, stale offers and
  malformed decisions. Check that rejected options leave the saved policy intact.

## Changes in 0.1.21

- Update notices now follow each product or dependency version across CLI and
  MCP sessions. Skip one offer, snooze it for a chosen interval or request a
  reminder. A newer version gets its own notice. Skipping or snoozing a product
  release also holds automatic installation of that version.

- Verify actual HTTP dispatch through the pinned SDK. Check the expected
  Node test inventory, platform exceptions, nested scenarios and assertion
  milestones in PowerShell, Python release tests and each platform job.
- Keep fine-tuned model identities across transports. Flag approval requests,
  incomplete tools, inconsistent usage, reused response IDs and uncertain
  Batch bindings before relying on output.
- Check checkpoint roles and timestamps before suggesting recovery commands.
  Clarify bilingual discovery, Unicode filters, queue partitions and sampled
  peaks. Compare benchmark profiles only over equally repeated cases.
- Check installation identity separately from version. Add a strict
  release comparison and recheck update decisions at MCP initialization.

## Changes in 0.1.20

- Estimate context headroom for later tool results, reasoning and output
  separately from opening input, cost and rate planning. Distinguish work
  that can be split from decisions that need one context.
- Check the same Background Response after submission using its recorded
  identity, provider state and reported model and reasoning effort. Plan later
  checks around delivery or a useful intervention, including separately
  submitted parts of a batch.

- Use dotted model IDs from the model list in detail requests. Reject ambiguous
  identities, contradictions in completed output and unsupported message parts.
  Keep refusals, empty output, tools, usage and acceptance distinct.
- Compare Batch parameters, detect reused response IDs and check expired input
  before publishing retry files. Check session spend and pilot continuity.
- Preserve precise result timestamps across MCP queries. Validate image size,
  distinguish WAV codecs and flag possible transcript disagreement.
- Check forecast types and quota sources. Surface conflicting funding evidence
  and distinguish context allowance from additional same-minute traffic.
- List supported inventory names offline, retire stale observations and verify
  installation files before startup probes. Add catalog examples and English
  and Czech discovery phrases. See the [result guide](references/api-workflows.md#decide-what-to-use).

## Development before 0.1.0

Dates identify documented milestones. These snapshots did not declare product
version numbers.

| Date | Milestone | Main changes |
| --- | --- | --- |
| 2026-11-19–20 | Local OpenAI API helper | Buffered OpenAI API calls, optional CLI access, and local receipts for inspecting a result after interruption. |
| 2026-11-22 | Local Legatus hardening | Bind each delegation attempt to its input and project. Keep evidence of uncertain delivery and conflicting observations, and validate destinations and returned identities. |
| 2026-11-23 | Local portability work | Qualify the Node SDK route on Windows, Linux and macOS, with PowerShell dispatch and recovery checks. |
| 2026-11-24 | [Initial source import](https://github.com/Draciste/Legatus/commit/7ca67c1df9d02b63a71c7c64b1eabce37c3afa1a) | Import the skill, locked OpenAI SDK, Node and PowerShell launchers, recovery tools, and portability tests. |
| 2026-11-24 | [Live audio limits](https://github.com/Draciste/Legatus/commit/f6252d4) and [MCP setup](https://github.com/Draciste/Legatus/commit/749cbf9) | Bound audio buffering and event intake. Include the read-only MCP route in standard Codex setup and explain the role of the companion tools. |
| 2026-11-25 | [Workflow guides and setup](https://github.com/Draciste/Legatus/compare/749cbf9...913e39b) | Document completed workflows, voice and billing observations, Daybreak access, and Responses as a remote workspace. Publish MIT terms and remove Promptfoo from integration guidance. |
| 2026-11-28 | [Compatibility and usage guidance](https://github.com/Draciste/Legatus/compare/913e39b...0e5b8f7) | Record verified Claude compatibility. Clarify independent lab use and the optional sandbox internet recommendation. |
| 2026-11-29 | [Result validation and recovery](https://github.com/Draciste/Legatus/compare/5092f53...6c556da) | Verify API result contracts and effects. Preserve response evidence through recovery, distinguish remote work from remote mutations, and identify the loaded catalogue. |
