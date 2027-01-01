# Updating Legatus

## Version differences and runtime checks

Use a complete, separately staged SDK runtime with its own matching manifest, lockfile and installed packages. Run both `doctor` and `qualify` against that directory. The checks cover the required SDK methods and synthetic transport cases. A different SDK number alone does not disqualify a candidate. The catalogue's `schemaSource` identifies the examples' origin. It does not impose an SDK version. These checks do not establish remote model access or account permissions.

Use a fresh dependency check to compare installed versions with package pins
and upstream releases. Numeric comparisons report direction and the first
different component, including four-part builds. Unrecognized formats stay
unknown. Missing optional packages need no installation. A newer release
notice or a pin difference alone cannot establish compatibility. Reproducible
installations still use the release lockfile.

Check the runtime result alongside the fresh CLI and MCP results during
verification and recovery. In 0.1.42 and later, the candidate check also
compares both reports with the selected release directory, its manifest,
lock digest, installed package versions and the resolved entry points of
OpenAI, Ajv and saxes. A matching pair of reports from a different directory
fails. An already connected MCP may need a restart.

`node scripts/openai-agents.mjs update inspect` reports the local
environment, [ownership and runtime choices](dependencies.md).
Distinguish `core`, `installation`, `codex-profile` and `feature` requirements.
The tiktoken row also reports a known-answer check for each cached encoding.
Inspecting the selected executable cannot establish account access.

The [public references](public-sources.md) and
[model watchlist and funding discovery](continuity.md#watch-services-and-access)
share the dependency refresh. Only public reference URLs are fetched for
these checks. Recipe identifiers and account data stay local. Keep region,
endpoint and project tier current when editing watched recipes. A deferral
for a specific issue follows the recipe context, risk code and date.
An older entry with missing context requires a fresh watch submission.

The default is **notify**. Normal CLI and MCP use can check for new stable releases and installed dependencies in the background. A notification never installs software. No GitHub account, GitHub CLI, system service or administrator access is required.

```text
node scripts/openai-agents.mjs update status
node scripts/openai-agents.mjs update check --fresh
node scripts/openai-agents.mjs update plan
```

`status` reads the last observation offline. `check --only product` and `check --only dependencies` select a scope. Results are JSON and include the installed version, source of an observation, available version, timestamp and errors. A failed refresh retains the last successful observation. Use `--fresh` to bypass normal expiry. Rate-limit backoff still applies. Routine checks normally run at most once per day for the product and once a week for dependencies, per installation. The CLI writes notices to stderr and keeps stdout for results. MCP supplies cached notices at initialize, fresh notices through protocol logging and a read-only `update_status` tool.

For each pinned SDK package, `installed` describes the direct Node installation.
`powerShell` records the SDK found by the same selector as the PowerShell launcher
when available. `localObservedAt` belongs to the actual dependency observation.
Use the corresponding `doctor` to prove that a launcher can load its selected SDK.

An MCP process can wait between launch and initialization. It checks the
current policy and offer decisions again at handoff. If a notice is missing,
check manual mode, the active installation, offer version, snooze expiry
and whether another client already announced it. See also
[checking the running installation](releases.md#inspect-an-installation).

## Respond to one offer

In the default `notify` mode, pass the user the product or component name,
installed version, offered version and installation route. Keep working if
no choice is made. Use the normal installation owner for an approved update.
For a managed copy, review the plan before running
`node launch.mjs update apply --version X.Y.Z`. Explicit installation still
checks pins and release integrity.

Read `update status` first. Use the exact `version` from an entry in
`notifications`. For a dependency also copy its exact `name`, including
any package scope, and quote names with spaces. Keep these values as separate
arguments. Replace the placeholders below before running the commands.

```text
node scripts/openai-agents.mjs update skip --version X.Y.Z
node scripts/openai-agents.mjs update snooze --version X.Y.Z --hours 24
node scripts/openai-agents.mjs update remind --version X.Y.Z
node scripts/openai-agents.mjs update skip --dependency "COMPONENT" --version OFFERED_VERSION
```

For a managed installation, replace `node scripts/openai-agents.mjs` with
`node launch.mjs` in the managed home. Use the CLI for decisions.
The MCP status tool is read-only.

- `skip` suppresses just this offer. The next detected version is eligible
  immediately, even when the previous offer was skipped.
- `snooze` delays this offer for 1 to 8760 whole hours. `until` is an absolute
  timestamp in Unix milliseconds. A running MCP monitor can remind on expiry.
  Otherwise the reminder waits for a normal invocation. There is no timer service.
- `remind` clears the decision and re-arms a notice for that version. It does
  not fetch, install or roll back software. All three commands accept
  `--dependency`. A changed offer cannot silently retarget a skip or snooze.
- A product skip or snooze also holds automatic application of that exact
  version, including a pinned target. Check `automaticHold` in the plan.
  A dependency decision only affects notices. Use `update configure --mode manual`
  only for a request to stop all passive checks and notifications.

The CLI and MCP share per-installation receipts across restarts. A change to
one component does not re-announce the others. Status still lists available
offers as `ready`, `announced`, `skipped` or `snoozed`. An announcement
records handoff to a client, not confirmation that a person read it. On
migration from the old combined notices, an offer may be announced once again.
If `notificationDiagnostic` reports invalid decisions, automatic application
pauses. Inspect and back up `notifications.json` in the maintenance directory
before repairing it. Removing it resets all explicit notification choices.

## Select an update policy

```text
node scripts/openai-agents.mjs update configure --mode manual
node scripts/openai-agents.mjs update configure --mode notify
```

`manual` leaves checks to explicit commands. An offline run can set `LEGATUS_UPDATE_MODE=manual`. CI and Node test processes skip passive checks. `LEGATUS_UPDATE_DIR` selects an absolute maintenance-state parent for unmanaged copies. Configuration follows the individual installation.

The CLI actions `version`, `doctor` and `qualify` run without loading the updater, including through PowerShell and during runtime repair. They work with a disconnected network when their own local runtime requirements are met.

## Managed installation

From a trusted checkout or named release that includes the updater, run `node scripts/openai-agents.mjs update install --to ABSOLUTE_NEW_DIRECTORY`. Its parent must exist. Use `--version X.Y.Z` for a specific supported release. The installer places the official stable release beside the source copy. A Git checkout, local fork, package-manager installation or lab pin retains its original owner. No checkout is reset, no browser configuration is edited, and no global package is installed.

Use the stable entry points in that directory. Pass separate arguments for paths containing spaces.

```text
node launch.mjs locate
node launch.mjs cli version
node launch.mjs update verify --expect X.Y.Z
node launch.mjs mcp
node launch.mjs update plan
node launch.mjs update apply
node launch.mjs update configure --mode auto
node launch.mjs update configure --pin X.Y.Z
node launch.mjs update rollback
```

Point the AI host at the stable `SKILL.md` and the MCP command `node /absolute/path/to/launch.mjs mcp`. `locate` reports the current full skill, CLI and MCP paths. Keep any existing MCP arguments after `mcp`. A skill-manager copy has its own update channel. Register the stable launcher or keep using that manager for the copy.

`auto` is opt-in. It checks release identity, compatibility, the current source inventory, the candidate CLI and an MCP handshake before changing the active version. Within 0.x it follows patch releases in the same minor series. Later major series stay separate. A pin limits the selected version. Rollback rechecks a retained release and pauses automatic reactivation until `configure --unpin` or an explicit successful forward switch. Running clients keep their release. To recover work through a previously qualified version, use `node launch.mjs --release X.Y.Z cli …` or `mcp …`.

For a guarded rollback, read `active` and `selectionId` from `update status`.
Pass both to `node launch.mjs update rollback --expect X.Y.Z --selection ID`.
The check runs while holding the installation lock. If the selection changed,
review the new status. An unguarded rollback swaps the active and previous
versions, so repeating it can reverse the first switch. Inspect `from`, `to`,
`direction` and the new `selectionId` after a successful switch.

For an update plan, `seriesEligible` considers versions only. Use
`automaticAllowed` and `automaticBlock` for the actual policy decision.
A rollback hold, pin or notification mode can keep an eligible release inactive.

Checkpoints and supplied result paths stay with their owner. Candidate qualification uses the local SDK fixture and an MCP handshake. It does not submit an OpenAI task. During a first installation, the candidate can identify its running version while returning `clientObservation.selection: "no-active-release"`. The installer verifies the selected CLI and MCP again through the stable launcher. Existing PowerShell-selected SDKs retain their runtime installer and settings.

## Trust, recovery and tools

The update client fetches the named ZIP and manifest over HTTPS and verifies GitHub’s immutable release attestation, signer, signed timestamp, repository ID, tag object, commit and asset digests. Extraction checks every listed file and rejects duplicate, missing, oversized or nonportable entries. The old selection stays available after an interrupted download, failed candidate test or incompatible state contract. A private npm lock selects the verifier libraries. On older Node.js the apply operation can install a pinned verifier-only Node in user storage. Set `LEGATUS_VERIFIER_NODE` to an absolute compatible local Node if desired, for example on a musl system. The application keeps its original Node. The bundled GitHub TUF bootstrap root comes from [GitHub CLI](https://github.com/cli/cli/blob/529111a21612ff1e29dc45e567a157df24e0e243/pkg/cmd/attestation/verification/embed/tuf-repo.github.com/root.json). [GitHub release verification](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

Before reusing a private verifier, Legatus checks locked package files and
the required exports or runtime. A marker alone cannot validate a cache.
Explicit preparation can rebuild a damaged cache under the install lock.
Maintainers regenerate the file inventory with `scripts/verifier-inventory.py`
from the exact locked npm archives and review the resulting changes.

### If installation, a restart or reconnection looks incomplete

1. Run `node launch.mjs update verify --expect X.Y.Z` from the managed directory. This offline check launches a fresh CLI and opens a fresh MCP connection through that launcher. It checks both product identities and versions and waits for MCP to answer tool discovery. It validates the status and discovery probe arguments against the schemas advertised by that connection before sending the probes. The CLI and MCP results are independent. An unexpected version, failed connection, incompatible tool schema, incomplete tool list or a selection change during the check produces an unsuccessful exit. Omit `--expect` to test the version selected on disk. If the launcher itself cannot start, run `node scripts/openai-agents.mjs update verify --to ABSOLUTE_MANAGED_HOME --expect X.Y.Z` from a working checkout.

   Check `files.state` too. For a managed installation, verification compares
   tracked bytes with the installation receipt before launching either client.
   For an extracted release it checks the local release inventory when present.
   A mismatch yields `inventory-unverified` and `entries: not-started`. A source
   checkout without a release inventory can only prove startup. From the
   selected release root also run `node scripts/release-status.mjs --verify-files --online`
   to compare with published release evidence. Neither startup nor an inventory
   of named files certifies arbitrary extra files.

2. Read `update status` for `lastInstallation`. A pending switch records the intended version before changing the selector. A failed attempt reports the phase, available OS evidence, selected version if readable, and recovery result. On a failed post-switch check the installer tries to restore the previous selection and retests both entry points. With a first install it clears the failed selection. If restoration is blocked, the result records the version still selected. A prepared directory alone is insufficient evidence of activation. After an interrupted check, `verify` provides a fresh observation and preserves the historical receipt.
3. Check the client you actually use. Run its configured CLI with `version` and ask the connected MCP server for `update_status`. Compare `clientObservation.version`, `root` and `pid` with the intended installation. Older servers can supply their version at MCP initialization. If the host still starts a hard-coded release or an independent copy, point its command back at the stable launcher and reconnect that client. The installer observes the clients it starts. Another application's restart or a live connection needs evidence from that application.

If an older launcher cannot apply an update (including releases 0.1.17 and
0.1.18 with incompatible discovery probes), first inspect the active selection
and pending operation. Use a current trusted checkout or
release to run `node scripts/openai-agents.mjs update apply --to ABSOLUTE_MANAGED_HOME`.
Add `--version X.Y.Z` to choose a specific release. This uses the named
installation's pins, lock, inventory, qualification and recovery checks. A home
without an active release still needs `update install`.

A legacy release may have no schema validator in its SDK. The bootstrap uses
the validator in the pinned private verifier cache. Offline verification reports
`MCP_VALIDATOR_UNAVAILABLE` when it has neither that cache nor an installed
validator from the running updater. Explicit installation or apply can prepare
the missing verifier separately from the active SDK.

A read-only attribute on an installer file being replaced stops that write. Existing release files that only need reading may stay read-only. Filesystem errors include the operation and paths where the OS supplies them. On Windows, a failed replacement can trigger a read-only diagnostic using the system Windows PowerShell. It asks for the access needed to rename the existing file and immediately closes the handle. `replacementAccess` can confirm a sharing violation, a denial, or that access became available since the failure. If the check is unavailable the original error is retained. Check the named file, its parent and open handles before retrying. Installation uses the current user's rights and leaves unrelated processes running. [Windows file access and sharing](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew)

Each installation admits one maintenance writer. If work was forcibly terminated, inspect the PID and host in `update.lock`. Once the owner has exited, remove that exact stale lock. Use `verify` before retrying a failed or interrupted switch, including a failure releasing the writer lock. When access prevents saving a receipt, the current command's output is the available evidence.

Dependency checks compare installed npm packages with their release pins and public registry versions. Native tools and host plugins follow their original installation channel. An absent optional tool is left alone. Some hosts do not expose presence, versions or the selected profile to a standalone CLI. To supply host observations use `update configure --inventory ABSOLUTE_JSON_PATH`, then `update check --only dependencies --fresh`. Use `--inventory none` to stop reading the file. The snapshot takes `observedAt` in ISO 8601 and a `components` array of `{ "name": "...", "present": true, "installed": "1.2.3", "latest": "1.2.4" }`. Use an exact name from `inventoryNames` in offline `update status`, even when
`dependencies` is empty. For example, use `OpenAI Plugin Eval`. Unknown names
are rejected. Include a time zone and use a real calendar date. Observations
over five minutes ahead are invalid. At seven days they become historical
(`host.freshness` is `stale`) and cannot trigger a new version notice.
Removing or switching the inventory invalidates its cached observations.
Distinguish unknown host presence from absence in a particular interpreter.

You can supply `agentAvailable` separately when you know what the current
agent can actually invoke. Use a boolean and omit it when unknown. For
example, a host can have a plugin installed while the current agent has no
tool for it. A remote tool can also be available through a different host.
The following illustrative observation has an expiration date.

```json
{
  "observedAt": "2026-12-29T10:00:00Z",
  "components": [
    {"name":"OpenAI Developers / OpenAI Platform","present":true,"agentAvailable":false},
    {"name":"Daybreak Defense Factory","present":false,"agentAvailable":true}
  ]
}
```

`update inspect` reads the selected inventory. `update status` reads the
previously checked snapshot. Use `host.agentSignal` together with `freshness`
for the reported availability. An expired or missing signal is `unknown`.
Record a new snapshot when changing profiles. Do not copy tokens or account
details into the inventory. Neither signal demonstrates permission to use a
particular service or to spend money.

Set `LEGATUS_UPDATE_PYTHON` to the absolute interpreter used for optional tiktoken. Other Python environments or WSL installations can differ. The OpenAI Developers/Platform, optional Daybreak Defense Factory and optional Plugin Eval entries reflect information the Codex host provides. Logging into a plugin or querying an OpenAI account is unnecessary for these checks.

To check while the agent is closed, `update schedule` prints a daily current-user Task Scheduler action on Windows, a LaunchAgent on macOS, or systemd user unit templates on Linux. Register them only if desired. All invoke `update tick` and honor the selected policy.

The `mediaEnvironment` field lists the names of media settings in the
invoking process. Values are private. Configure the same settings for the
scheduler account and verify them there. A scheduled job may have a different
environment from your interactive shell. The templates do not install a job.

The background worker and its setup and check processes preserve
`DRACISTE_MEDIA_HOME`, `DRACISTE_MEDIA_SEED` and `XDG_DATA_HOME`.
The ZIP supplies the media pack only. A complete product update may still
need network access. Before the first upgrade of a managed installation
from 0.1.43 or earlier, see [Portable media updates](#portable-media-updates).
A legacy updater can check the wrong directory even in the foreground.

Changing media stores, replacing the pack or selecting a different lock
invalidates cached local claims. The inventory also checks changes to
the optional FFmpeg pair or selected Python interpreter.
File metadata can invalidate a result. It cannot prove integrity or decoding.
A recorded version is a past observation. Run `update check --fresh` for
the current inventory and `node scripts/setup-portable-media.mjs check`
for both sample decodes. Existing rate limits still apply.

The offline status shows the configured mode, the effective mode and why passive
checks are enabled or suppressed in this process. A partial dependency observation
identifies the affected rows and schedules another check after one hour. Healthy
sources keep their normal cache lifetime. Rate-limited sources respect their retry
window. Verification checks the required MCP tool names and rejects duplicates.

Status reports the product retry separately from dependenciesRetryAt. Each
failed cached source has its own retry time under dependenciesSources. Missing
or invalid version data retains the last valid observation when available.
An unreadable JSON observation cache is reported separately from installation
state. Use update check --fresh to rebuild recoverable observations.
MCP qualification validates the object-shaped input schema of each tool.

## Check a quiet updater

`passiveChecksEnabled` describes policy. `passiveRefreshEligible` means that at
the observation time a refresh was due, allowed and unblocked. It does not
confirm a worker started. `available: current` compares the last recorded release.
Check `lastSuccess`, `releaseAgeMs` (null when unknown or in the future),
`releaseError` and `passiveCheckBlock` before trusting its freshness.

An unreadable lock still blocks a writer. `maintenanceOwner` reports a local
PID observation only. A matching PID may have been reused and a missing PID
does not authorize automatic cleanup. Confirm the host, actual writer, pending
switches and last installation receipt. If interrupted, retain the exact
unchanged lock as a backup once no writer is active. Verify a pending switch
first. Then run `update check --only product --fresh` and check the new
successful timestamp and lock release. Never clear a lock based on age alone.

## Portable media updates

From 0.1.47 the release pins `@ffmpeg/core` and `mediabunny`. The dependency
check also tracks `ffmpeg.wasm engine` for newer FFmpeg patch tags on the
embedded branch. Use [the verified setup](dependencies.md#required-portable-media-readers)
to install the product's pins. The installer reuses a matching pack.

**First upgrade from 0.1.43 or earlier.** The 0.1.43 updater does not
install the new readers. Its checks can also lose `DRACISTE_MEDIA_HOME`
and `XDG_DATA_HOME`. If the default location has a working pack it can
approve an empty custom location. If only the custom pack is present it
can reject a working installation.

For a managed installation use the updater from a verified **new** release.
Keep the same user account and media settings for the commands, scheduler
and agent host. Check the current selection and any pending operation first.
From the extracted new release, replace `ABSOLUTE_MANAGED_HOME` with the
existing managed directory and choose the matching version. For example,

```sh
node scripts/setup-portable-media.mjs install
node scripts/openai-agents.mjs update apply --to "ABSOLUTE_MANAGED_HOME" --version 0.1.47
```

Run `node launch.mjs update verify --expect 0.1.47` in the managed directory
with the same settings. Reconnect MCP and check the client's version.
For a default store you can also prepare the pack as above and apply from
the old launcher. With a custom store use the new updater even if a pack
already exists. For a checkout or a manually copied skill use its usual
installation method. If a probe fails, inspect the cause and the active
selection before retrying.

## Offer and environment diagnostics

A cached offer with a missing, expired or implausibly future timestamp can
appear as `needs-refresh`. Check the relevant source again. A skipped version
remains skipped and a snooze still expires at its stated time. Rechecking an
offer does not install it. Product and dependency checks have separate clocks.

For tiktoken, compare the Python environment identified by the update inventory
with the private OpenAI-Tiktoken environment checked by Windows Doctor.
The inventory reads distribution metadata. Windows Doctor's private
`tokenizerO200kBase` check uses a cached example. With `-CheckReadiness`
the separate `tokenizerLocal` check exercises the automatic selection
used by `tokens.local`, including the backup. A package version alone cannot
prove a working dictionary in the chosen environment.

A Node or Python update notice compares stable releases within the installed
Node major or CPython minor line. Confirm the OS, architecture, distributor
and package availability before upgrading. For npm compare the active
runtime with its engine requirement. For Codex Security from npm check
`@openai/codex-security`. Action tags describe a separate integration. For FFmpeg check the
distributor and recheck the selected binary after an upgrade. Only the
component owner should replace a system installation.
