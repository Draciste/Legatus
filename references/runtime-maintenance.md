# Maintain and update Legatus

Keep support for new upstream features easy to add. Maintain a small named
action catalogue on the official SDK and a thin local launcher. Keep existing
operation names and receipts usable. Separate resource contracts, local
workflows, and unrelated credentials. Changes to well-understood upstream
methods should usually mean a catalogue or adapter change rather than a new
launcher or a second dependency stack.

## Identify the installed release

[`scripts/RELEASE.json`](../scripts/RELEASE.json) carries the Legatus release
version. Use the same number in the private runtime bundle manifest and the
bundle's own lockfile metadata. The version command, local catalogue and
MCP use the release number. GitHub tags use `v<VERSION>`. The Portability
workflow tests the release bundle on the tag. A simultaneous branch push
can skip the duplicate matrix. Require the successful tag run for the exact
commit and bundle before publishing.
Dependency versions follow their own upstream releases. Readiness and
qualification output list the OpenAI SDK version separately as `sdk`.

## Update the SDK and its dependencies

The versioned installer works on Windows, Linux and macOS. Prefer a
supported PowerShell such as 7.6 LTS. The minimum versions are 7.4 on
Linux/macOS and 7.2 on Windows. Set `LEGATUS_NODE_EXECUTABLE` to a trusted
absolute executable for a particular runtime. Keep Node and npm together
on Windows or expose an installed npm through absolute PATH directories.
The installer resolves npm's JavaScript entry, checks its engine range and
uses a compatible Node to run it. An arbitrary shell shim is insufficient.
Use [the selection guide](dependencies.md) to compare the active process
with the selected runtime, connected server and installed packages.
For a Node-only setup, install the lock in the checkout as shown in the
[quick start](../README.md#install-from-source). Update that checkout and run
`npm ci` and `qualify` together when the lock changes.

On Linux the default state root is `$XDG_STATE_HOME/legatus` or
`~/.local/state/legatus`. On macOS it is
`~/Library/Application Support/Legatus`. Windows retains the previous
per-user installation and delegation paths. Set `LEGATUS_STATE_DIR` to an
absolute private directory when you need separate state. This overrides the
PowerShell runtime and default queue roots. The direct Node transport uses its checkout-local SDK by default.
The [text counter](dependencies.md#count-local-text) can also locate a
matching versioned backup when there is no direct package.

Use `scripts/agents-sdk/package-lock.json` for a standard installation.
Keep the runtime directory under your account's write control. The launcher
checks the selected manifests and the resolution of the SDK, SVG/XML parser,
schema validator and tokenizer. Check `update inspect` for file mismatches.
A newer release can be announced in the background. Use
[manual mode](updates.md) for a fully offline session.
To recover from a damaged or modified
dependency tree, stage a clean installation from trusted manifests and qualify it
before selection. Running the installer again with the same lock stages a clean
replacement if the installed runtime fails qualification. The previous damaged
directory remains available under the reported `retainedInvalidRuntime` path.

1. Review the official changelog and the affected SDK method signatures.
   Prepare a separate candidate `package.json` with exact versions and resolve a
   fresh lock using npm's official registry. Keep the trusted previous pair.
   Reproduce the [file inventories](releases.md#reproduce-the-release-inputs)
   in the candidate checkout. A tokenizer or verification library update
   also requires matching evidence for the changed bytes.
2. Stage and qualify the candidate. The installer uses integrity metadata
   from the lock, skips package lifecycle scripts, checks the catalogue and
   installs into a versioned directory.
3. Check the relevant old and new actions with synthetic responses. Use a
   bounded live test when access is available and local checks cannot prove
   compatibility. Activate only after the applicable checks pass.

```powershell
$scripts = (Resolve-Path ./scripts).Path
$install = Join-Path $scripts 'Install-OpenAiRuntime.ps1'
$api = Join-Path $scripts 'openai-agents.ps1'
& $install -ManifestDirectory $candidate
& $api doctor -RuntimeManifestDirectory $candidate
& $api qualify -RuntimeManifestDirectory $candidate
& $install -ManifestDirectory $candidate -Activate
```

For a fresh install from the active manifests, run `& $install`. To stage
with a pre-populated npm cache, use `-Offline -CacheDirectory <absolute path>`.
For rollback, pass the previous installed runtime directory as
`-ManifestDirectory` and activate it against a compatible skill version.
Keep a known working lock with its qualified modules until the replacement
passes. The installer runs an offline qualification before selection.
`qualify` also runs it on demand with the selected SDK and an in-memory
transport. It covers Unicode JSON, binary multipart, fragmented SSE,
partial EOF, an accepted request with lost acknowledgement and a blocked
preflight. These checks qualify local behavior. Check live access or provider
behavior separately when relevant.
The installer expects ten named checks, including Daybreak session
serialization, SVG acceptance/rejection through the actual output path,
a timed-out accepted request and recovery in fresh processes. These
use a synthetic transport. A second recovery must reuse the first result.
Each local qualification command has a 45-second deadline and a 64 KiB report budget. The npm install stage
has a ten-minute local deadline and can be retained for inspection.

## Update the required media readers

For a source installation run `node scripts/setup-portable-media.mjs install`
after the SDK update and `node scripts/setup-portable-media.mjs check`
before switching. The PowerShell runtime installer prepares both readers.
Use its `-Offline` switch with an existing verified pack or a matching
`DRACISTE_MEDIA_SEED`. [Media maintenance](dependencies.md#required-portable-media-readers)

## Update companion tools

- **OpenAI CLI.** Keep this standard fallback and diagnostic client installed.
  Check the official release and local `--version`. Compare
  changed command shapes, structured input/output, retry and authentication
  behavior on the routes we use. Qualify the candidate before promoting it
  to the established executable path. Use offline native discovery for commands
  the skill does not wrap. For example, run
  `openai explore "count tokens offline"`, then
  `openai tokenizer count --file PATH --encoding o200k_base --number` for
  a plain UTF-8 file up to 1 MiB. Choose an explicit supported encoding.
  Use `tokens.local` for whole-text counts up to 32 MiB with cached
  tiktoken or the verified backup. Use InputTokens over HTTP or SDK for
  framed requests. When
  qualifying a native update, check the [explicit request-file fallback](extended-workflows.md#request-level-input-token-counts)
  with structured Unicode input and compare its count with HTTP for the same body.
  [OpenAI CLI guide](https://developers.openai.com/api/docs/libraries/openai-cli)
- **OpenAI Platform in Codex.** Keep OpenAI Developers installed on supported
  Codex surfaces. When the user has connected the app, check relevant panel
  capabilities and organization scope if an update affects planning or
  diagnostics. [Platform billing and diagnostics](platform-billing.md)
- **Node and PowerShell.** Check the SDK's Node requirement, native WebSocket
  behavior and platform architecture. Recheck the launcher under the chosen
  PowerShell. Use a fresh process for changed compiled credential/transport
  types. Use the candidate runtime for meaningful checks before replacing
  the system selection.
- **Codex Security and optional Plugin Eval.** Treat their auth,
  SDKs, browsers, native runtimes and optional connectors as versioned
  associations. Follow their own update mechanisms and qualify the actual
  invocation path.
- **Tokenizers and encoding assets.** Keep the tokenizer version, cached
  encoding files and model mapping aligned. Qualify the offline known-answer
  probe and use the server input-count operation when full request framing
  matters.
- **Time and terms.** Check [the public references](public-sources.md)
  before relying on an old price, sharing rule or scheduled local hour.
- **API features, models and service limits.** Use current documented values
  or cached verified evidence. Check endpoint access, effective project
  limits and pricing when changes matter. Prefer capability detection and
  explicit feature support over replacing stable paths with guessed defaults.

Use the usual proportionate cadence. Check before material work when changes
or stale evidence could affect it. Preserve compatibility and recovery state
through a staged update. Add concise references for new upstream capabilities
as they become useful.
[API changelog](https://developers.openai.com/api/docs/changelog) ·
[OpenAI CLI releases](https://github.com/openai/openai-cli/releases) ·
[OpenAI Node SDK](https://github.com/openai/openai-node/releases)

### Shared lock diagnostics

On Unix, run cooperating PowerShell processes under the same user and
with the same stable private runtime directory. If WSLg supplies an
incompatible directory, provision a separate user-owned directory with mode
`0700` and set `XDG_RUNTIME_DIR` for the participating processes before
starting `pwsh`. Leave desktop socket permissions alone. The installer
checks lock creation before downloading. Resolve a lock failure before
retrying and preserve the active runtime until a new one qualifies.
